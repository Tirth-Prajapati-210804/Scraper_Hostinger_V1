from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.daily_cheapest import DailyCheapestPrice
from app.models.route_group import RouteGroup
from app.models.scrape_log import ScrapeLog
from app.schemas.route_group import (
    DateStatusSummary,
    MultiCityLeg,
    PerOriginProgress,
    RouteGroupCreate,
    RouteGroupProgress,
    RouteGroupUpdate,
    ScrapeHealth,
    _validate_multi_city_legs,
)
from app.utils.route_segments import iter_group_segments, segment_compares_alternatives

_NON_ERROR_STATUSES = {"success", "no_results"}
_ERROR_PRIORITY = (
    "quota_exhausted",
    "auth_error",
    "rate_limited",
    "parse_error",
    "provider_error",
    "stopped",
)

_ROUTE_IDENTITY_FIELDS = (
    "destinations",
    "origins",
    "nights",
    "trip_type",
    "special_sheets",
    "multi_city_legs",
    "market",
    "currency",
    "same_airline_only",
    "max_stops",
    "max_leg_duration_minutes",
    "max_layover_minutes",
)
_WINDOW_FIELDS = ("days_ahead", "start_date", "end_date")


def _normalize_identity_value(field: str, value):
    if field in {"destinations", "origins"}:
        return tuple(str(item).strip().upper() for item in (value or []))
    if field == "special_sheets":
        normalized: list[tuple[str, tuple[str, ...]]] = []
        for sheet in value or []:
            if hasattr(sheet, "model_dump"):
                sheet = sheet.model_dump()
            origin = str((sheet or {}).get("origin") or "").strip().upper()
            destinations = tuple(
                str(item).strip().upper()
                for item in ((sheet or {}).get("destinations") or [])
            )
            normalized.append((origin, destinations))
        return tuple(normalized)
    if field == "multi_city_legs":
        if not value:
            return ()
        legs: list[tuple[str, str, int]] = []
        for leg in value:
            if hasattr(leg, "model_dump"):
                leg = leg.model_dump()
            legs.append(
                (
                    str((leg or {}).get("origin") or "").strip().upper(),
                    str((leg or {}).get("destination") or "").strip().upper(),
                    int((leg or {}).get("nights_before") or 0),
                )
            )
        return tuple(legs)
    return value


def _segment_saves_single_winner(segment: object) -> bool:
    # Shared predicate: any multi-city segment with airport alternatives saves
    # ONE winner row per date, so progress must expect 1 (not the variant count).
    return segment_compares_alternatives(segment)


async def _prune_outside_window(session: AsyncSession, group: RouteGroup) -> None:
    """Keep collected prices/logs when extending a window; drop only dates outside the new range."""
    dates = _group_dates(group)
    if not dates:
        return
    from sqlalchemy import delete as sa_delete, or_

    from app.models.all_flight_result import AllFlightResult

    win_start, win_end = dates[0], dates[-1]
    for model in (DailyCheapestPrice, AllFlightResult, ScrapeLog):
        await session.execute(
            sa_delete(model).where(
                model.route_group_id == group.id,
                or_(model.depart_date < win_start, model.depart_date > win_end),
            )
        )


async def _clear_group_collection_data(session: AsyncSession, group_id: uuid.UUID) -> None:
    from sqlalchemy import delete as sa_delete

    from app.models.all_flight_result import AllFlightResult

    await session.execute(
        sa_delete(DailyCheapestPrice).where(DailyCheapestPrice.route_group_id == group_id)
    )
    await session.execute(
        sa_delete(AllFlightResult).where(AllFlightResult.route_group_id == group_id)
    )
    await session.execute(
        sa_delete(ScrapeLog).where(ScrapeLog.route_group_id == group_id)
    )


async def list_all(
    session: AsyncSession,
    active_only: bool = True,
    requesting_user_id: uuid.UUID | None = None,
    is_admin: bool = True,
) -> list[RouteGroup]:
    q = select(RouteGroup)
    if active_only:
        q = q.where(RouteGroup.is_active.is_(True))
    if not is_admin and requesting_user_id is not None:
        q = q.where(RouteGroup.user_id == requesting_user_id)
    result = await session.execute(q.order_by(RouteGroup.name))
    return list(result.scalars().all())


async def get_by_id(
    session: AsyncSession,
    group_id: uuid.UUID,
    requesting_user_id: uuid.UUID | None = None,
    is_admin: bool = True,
) -> RouteGroup | None:
    q = select(RouteGroup).where(RouteGroup.id == group_id)
    if not is_admin and requesting_user_id is not None:
        q = q.where(RouteGroup.user_id == requesting_user_id)
    result = await session.execute(q)
    return result.scalar_one_or_none()


async def create(
    session: AsyncSession,
    data: RouteGroupCreate,
    owner_id: uuid.UUID | None = None,
) -> RouteGroup:
    group = RouteGroup(
        name=data.name,
        destination_label=data.destination_label,
        destinations=data.destinations,
        origins=data.origins,
        nights=data.nights,
        days_ahead=data.days_ahead,
        trip_type=data.trip_type,
        sheet_name_map=data.sheet_name_map or {o: o for o in data.origins},
        special_sheets=[s.model_dump() if hasattr(s, "model_dump") else s for s in (data.special_sheets or [])],
        multi_city_legs=(
            [
                leg.model_dump() if hasattr(leg, "model_dump") else leg
                for leg in data.multi_city_legs
            ]
            if data.multi_city_legs
            else None
        ),
        market=data.market,
        currency=data.currency,
        max_stops=data.max_stops,
        # Per-group toggle (client-requested): ON = only same-carrier itineraries
        # qualify; OFF = cheapest itinerary regardless of carrier mix.
        same_airline_only=bool(data.same_airline_only),
        max_leg_duration_minutes=data.max_leg_duration_minutes,
        max_layover_minutes=data.max_layover_minutes,
        start_date=data.start_date,
        end_date=data.end_date,
        user_id=owner_id,
    )
    session.add(group)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A route group with this name already exists.",
        ) from exc
    await session.refresh(group)
    return group


async def update(
    session: AsyncSession,
    group_id: uuid.UUID,
    data: RouteGroupUpdate,
    requesting_user_id: uuid.UUID | None = None,
    is_admin: bool = True,
) -> RouteGroup | None:
    group = await get_by_id(session, group_id, requesting_user_id=requesting_user_id, is_admin=is_admin)
    if not group:
        return None

    payload = data.model_dump(exclude_unset=True)
    route_identity_changed = False
    window_changed = False

    for field, value in payload.items():
        if field in {"special_sheets", "multi_city_legs"} and value is not None:
            value = [s if isinstance(s, dict) else s.model_dump() for s in value]
        if field in _ROUTE_IDENTITY_FIELDS:
            previous = _normalize_identity_value(field, getattr(group, field))
            incoming = _normalize_identity_value(field, value)
            if previous != incoming:
                route_identity_changed = True
        elif field in _WINDOW_FIELDS and getattr(group, field) != value:
            window_changed = True
        setattr(group, field, value)

    # Cross-field validation on the merged group state so partial PUTs cannot save invalid combos.
    if group.start_date and group.end_date and group.end_date < group.start_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="end_date must be on or after start_date",
        )
    if group.trip_type != "multi_city" and group.multi_city_legs:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="multi_city_legs is only valid for multi_city groups",
        )
    if group.trip_type == "multi_city" and group.multi_city_legs:
        try:
            validated_legs = [
                leg if isinstance(leg, MultiCityLeg) else MultiCityLeg(**leg)
                for leg in group.multi_city_legs
            ]
            _validate_multi_city_legs(
                validated_legs,
                destination_count=len(group.destinations or []),
            )
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            ) from exc

    if route_identity_changed:
        await _clear_group_collection_data(session, group_id)
    elif window_changed:
        await _prune_outside_window(session, group)

    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A route group with this name already exists.",
        ) from exc
    await session.refresh(group)
    return group


async def delete(
    session: AsyncSession,
    group_id: uuid.UUID,
    requesting_user_id: uuid.UUID | None = None,
    is_admin: bool = True,
) -> bool:
    # Verify access first
    group = await get_by_id(session, group_id, requesting_user_id=requesting_user_id, is_admin=is_admin)
    if not group:
        return False

    from sqlalchemy import delete as sa_delete

    # 1. Explicitly delete related flight data (redundant if CASCADE is set, but safer)
    await _clear_group_collection_data(session, group_id)

    # 2. Delete the group itself using a direct statement
    await session.execute(sa_delete(RouteGroup).where(RouteGroup.id == group_id))
    
    await session.commit()
    return True


async def get_progress(session: AsyncSession, group_id: uuid.UUID) -> RouteGroupProgress | None:
    # get_progress is called after access has already been verified by the router
    group = await get_by_id(session, group_id)
    if not group:
        return None

    dates = _group_dates(group)
    segments = iter_group_segments(group)
    total_dates = sum(
        (1 if _segment_saves_single_winner(segment) else len(segment.destinations)) * len(dates)
        for segment in segments
    )

    # Only rows whose destination the group would collect TODAY count toward
    # progress. Multi-destination round-trip groups now collect ONE combined key
    # ("ORY,CDG") -- their kept legacy per-airport rows ("ORY", "CDG") must not
    # inflate coverage (668 legacy rows vs a 334 total would read as 200%).
    expected_destinations = sorted(
        {destination for segment in segments for destination in segment.destinations}
    )
    expected_origins = sorted({segment.origin for segment in segments})

    def _scoped(*extra_filters):
        conditions = [DailyCheapestPrice.route_group_id == group_id]
        if expected_origins:
            conditions.append(DailyCheapestPrice.origin.in_(expected_origins))
        if expected_destinations:
            conditions.append(DailyCheapestPrice.destination.in_(expected_destinations))
        if dates:
            conditions.append(DailyCheapestPrice.depart_date.between(dates[0], dates[-1]))
        else:
            conditions.append(DailyCheapestPrice.id.is_(None))
        return (*conditions, *extra_filters)

    # Last scraped
    last_result = await session.execute(
        select(func.max(DailyCheapestPrice.scraped_at)).where(
            DailyCheapestPrice.route_group_id == group_id
        )
    )
    last_scraped_at = last_result.scalar_one()

    # Per-origin breakdown
    per_origin: dict[str, PerOriginProgress] = {}
    expected_by_origin: dict[str, int] = {}
    for segment in segments:
        expected_by_origin[segment.origin] = expected_by_origin.get(segment.origin, 0) + (
            (1 if _segment_saves_single_winner(segment) else len(segment.destinations)) * len(dates)
        )

    if any(_segment_saves_single_winner(segment) for segment in segments):
        row_result = await session.execute(
            select(
                DailyCheapestPrice.origin,
                DailyCheapestPrice.destination,
                DailyCheapestPrice.depart_date,
            ).where(*_scoped())
        )
        rows = row_result.fetchall()
        segment_by_origin = {segment.origin: segment for segment in segments}
        collected_keys: set[tuple] = set()
        per_origin_keys: dict[str, set[tuple]] = {}
        scraped_date_values: set[date] = set()

        for origin, destination, depart_date in rows:
            segment = segment_by_origin.get(origin)
            if segment is None or destination not in segment.destinations:
                continue
            if _segment_saves_single_winner(segment):
                key = (origin, depart_date)
            else:
                key = (origin, destination, depart_date)
            collected_keys.add(key)
            per_origin_keys.setdefault(origin, set()).add(key)
            scraped_date_values.add(depart_date)

        dates_with_data = len(collected_keys)
        for origin, expected in expected_by_origin.items():
            per_origin[origin] = PerOriginProgress(
                total=expected,
                collected=min(len(per_origin_keys.get(origin, set())), expected),
            )
        scraped_dates = [d.isoformat() for d in sorted(scraped_date_values)]
    else:
        # Total collected
        count_result = await session.execute(select(func.count()).where(*_scoped()))
        dates_with_data = count_result.scalar_one() or 0

        for origin, expected in expected_by_origin.items():
            collected_result = await session.execute(
                select(func.count()).where(*_scoped(DailyCheapestPrice.origin == origin))
            )
            collected = collected_result.scalar_one() or 0
            per_origin[origin] = PerOriginProgress(
                total=expected,
                collected=min(collected, expected),
            )

        dates_result = await session.execute(
            select(DailyCheapestPrice.depart_date)
            .where(*_scoped())
            .distinct()
            .order_by(DailyCheapestPrice.depart_date)
        )
        scraped_dates = [d.isoformat() for (d,) in dates_result.fetchall()]

    if total_dates > 0:
        dates_with_data = min(dates_with_data, total_dates)
    coverage = min(100.0, (dates_with_data / total_dates * 100.0)) if total_dates > 0 else 0.0

    credits_result = await session.execute(
        select(func.coalesce(func.sum(ScrapeLog.credits_used), 0.0)).where(
            ScrapeLog.route_group_id == group_id
        )
    )
    credits_used = round(float(credits_result.scalar_one() or 0.0), 2)

    date_statuses = await _compute_date_statuses(session, group_id, set(scraped_dates))

    health = await _compute_scrape_health(session, group_id, has_any_data=dates_with_data > 0)

    return RouteGroupProgress(
        route_group_id=group_id,
        name=group.name,
        total_dates=total_dates,
        dates_with_data=dates_with_data,
        coverage_percent=round(coverage, 2),
        credits_used=credits_used,
        last_scraped_at=last_scraped_at,
        effective_end_date=dates[-1] if dates else None,
        per_origin=per_origin,
        scraped_dates=scraped_dates,
        date_statuses=date_statuses,
        health=health,
    )


def _classify_attempt(status: str, result_reason: str | None) -> str | None:
    """Map one scrape_log outcome to a date-level bucket (or None to ignore).

    "no_fare": Kayak rendered flights but none passed the group's filters.
    "empty":   Kayak itself had no flights for the date.
    "error":   the render/extract failed (extract_failed/market_mismatch end up
               here too — the page never produced a trustworthy read).
    """
    if status == "success":
        return None
    if status == "no_results":
        if result_reason == "filtered_out":
            return "no_fare"
        if result_reason == "page_empty":
            return "empty"
        return "error"
    return "error"


async def _compute_date_statuses(
    session: AsyncSession,
    group_id: uuid.UUID,
    scraped_dates: set[str],
) -> dict[str, DateStatusSummary]:
    """Aggregate scrape_logs into a per-date 'why is this date blank' summary.

    Only attempted-but-uncollected dates are returned; the most informative
    bucket wins (no_fare > empty > error), and attempts counts every log row
    for the date so the UI can show how often it was tried.
    """
    rows = (
        await session.execute(
            select(
                ScrapeLog.depart_date,
                ScrapeLog.status,
                ScrapeLog.result_reason,
                func.count(),
            )
            .where(ScrapeLog.route_group_id == group_id)
            .group_by(ScrapeLog.depart_date, ScrapeLog.status, ScrapeLog.result_reason)
        )
    ).all()

    precedence = {"no_fare": 0, "empty": 1, "error": 2}
    buckets: dict[str, str] = {}
    attempts: dict[str, int] = {}
    for depart_date, log_status, result_reason, count in rows:
        iso = depart_date.isoformat()
        if iso in scraped_dates:
            continue
        attempts[iso] = attempts.get(iso, 0) + int(count)
        bucket = _classify_attempt(str(log_status), result_reason)
        if bucket is None:
            continue
        current = buckets.get(iso)
        if current is None or precedence[bucket] < precedence[current]:
            buckets[iso] = bucket

    return {
        iso: DateStatusSummary(status=bucket, attempts=attempts.get(iso, 0))
        for iso, bucket in buckets.items()
    }


def _horizon_days_cap() -> int:
    try:
        settings = get_settings()
        raw = getattr(settings, "scrape_max_days_ahead", 0)
    except Exception:
        return 0
    if isinstance(raw, bool) or not isinstance(raw, (int, str)):
        return 0
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return 0


def _group_dates(group: RouteGroup) -> list[date]:
    today = date.today()

    configured_start = group.start_date or today
    start = max(configured_start, today)
    date_count = max(1, min(group.days_ahead, 730))
    end = group.end_date or (start + timedelta(days=date_count - 1))
    horizon_days = _horizon_days_cap()
    if horizon_days > 0:
        horizon_end = today + timedelta(days=horizon_days)
        if end > horizon_end:
            end = horizon_end
    if end < start:
        return []
    total_days = min((end - start).days + 1, 730)

    return [start + timedelta(days=i) for i in range(total_days)]


async def _compute_scrape_health(
    session: AsyncSession,
    group_id: uuid.UUID,
    has_any_data: bool,
) -> ScrapeHealth:
    """Summarise the last hour of scrape activity into a single health object."""
    now = datetime.now(timezone.utc)
    window_start = now - timedelta(hours=1)

    last_attempt = (
        await session.execute(
            select(ScrapeLog.created_at, ScrapeLog.status, ScrapeLog.error_message)
            .where(ScrapeLog.route_group_id == group_id)
            .order_by(ScrapeLog.created_at.desc())
            .limit(1)
        )
    ).first()

    if last_attempt is None and not has_any_data:
        return ScrapeHealth(status="never_scraped")

    last_success_at = (
        await session.execute(
            select(func.max(ScrapeLog.created_at)).where(
                ScrapeLog.route_group_id == group_id,
                ScrapeLog.status.in_(list(_NON_ERROR_STATUSES)),
            )
        )
    ).scalar_one()

    counts_rows = (
        await session.execute(
            select(ScrapeLog.status, func.count())
            .where(
                ScrapeLog.route_group_id == group_id,
                ScrapeLog.created_at >= window_start,
            )
            .group_by(ScrapeLog.status)
        )
    ).all()
    counts = {status: count for status, count in counts_rows}
    successes = sum(c for s, c in counts.items() if s in _NON_ERROR_STATUSES)
    errors = sum(c for s, c in counts.items() if s not in _NON_ERROR_STATUSES)

    if last_attempt is None:
        return ScrapeHealth(
            status="ok",
            last_success_at=last_success_at,
            successes_last_hour=successes,
            errors_last_hour=errors,
        )

    last_attempt_at, last_status, last_error_message = last_attempt

    # Prefer the worst recent error class when errors dominate or nothing succeeded; otherwise "ok".
    recent_error_status = next(
        (s for s in _ERROR_PRIORITY if counts.get(s, 0) > 0),
        None,
    )
    if recent_error_status and (successes == 0 or errors >= successes):
        status = recent_error_status
    elif last_status not in _NON_ERROR_STATUSES and successes == 0:
        status = last_status if last_status in _ERROR_PRIORITY else "provider_error"
    else:
        status = "ok"

    return ScrapeHealth(
        status=status,
        last_attempt_at=last_attempt_at,
        last_success_at=last_success_at,
        last_error_message=last_error_message if status != "ok" else None,
        successes_last_hour=successes,
        errors_last_hour=errors,
    )
