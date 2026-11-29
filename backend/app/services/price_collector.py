from __future__ import annotations

import asyncio
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, timedelta
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.logging import get_logger
from app.core.redaction import redact_text
from app.models.all_flight_result import AllFlightResult
from app.models.scrape_log import ScrapeLog
from app.providers.base import (
    FlightProvider,
    ProviderAuthError,
    ProviderQuotaExhaustedError,
    ProviderRateLimitedError,
    ProviderResult,
    ProviderSearchDiagnostics,
    ProviderSearchOutcome,
)
from app.utils.airline_codes import normalize_airline
from app.utils.route_segments import iter_chain_variants, split_alternative_codes

log = get_logger(__name__)
_GENERIC_MULTI_AIRLINE_LABELS = {
    "multiple airlines",
    "multiple airline",
    "mixed airlines",
    "various airlines",
}


def _derive_return_date(depart_date: date, nights: int) -> date:
    """
    Return after the configured number of nights at destination.
    Depart Apr 1 + 12 nights = Apr 13.
    """
    return depart_date + timedelta(days=max(1, nights))


def _build_multi_city_legs(
    *,
    origin: str,
    destination: str,
    depart_date: date,
    extra_legs: list | None,
    nights: int | None,
    return_origin: str | None,
) -> list[dict[str, object]]:
    """The full 2-4 leg chain for one date.

    Leg 1 is always origin->destination on depart_date. Each extra leg departs
    nights_before days after the previous flight (client-validated example:
    LON-KEF 01 Jul + 2 nights -> KEF-YYZ 03 Jul; +2 nights Toronto +3 nights
    New York = 5 -> NYC-LON 08 Jul). An empty extra-leg destination means
    "back to the group origin". Without extra_legs this uses the same nights
    offset as round trips.
    """
    legs: list[dict[str, object]] = [
        {"departure_id": origin, "arrival_id": destination, "outbound_date": depart_date},
    ]
    if extra_legs:
        current = depart_date
        for extra in extra_legs:
            current = current + timedelta(days=max(1, int(extra.nights_before)))
            legs.append(
                {
                    "departure_id": extra.origin,
                    "arrival_id": extra.destination or origin,
                    "outbound_date": current,
                }
            )
        return legs

    legs.append(
        {
            "departure_id": return_origin,
            "arrival_id": origin,
            "outbound_date": _derive_return_date(depart_date, nights or 1),
        }
    )
    return legs


def _classify_exception(exc: BaseException) -> str:
    if isinstance(exc, ProviderQuotaExhaustedError):
        return "quota_exhausted"
    if isinstance(exc, ProviderAuthError):
        return "auth_error"
    if isinstance(exc, ProviderRateLimitedError):
        return "rate_limited"
    message = str(exc).lower()
    if "invalid json" in message or "parse" in message:
        return "parse_error"
    return "provider_error"


def _friendly_error(exc: BaseException, status: str) -> str:
    """Short, plain-English error for the UI/logs.

    Provider responses (esp. ScrapingBee's 500 body) are long and leak internal
    advice like "try premium_proxy ... 75 credits". We never want that in the
    dashboard, so map the raw text to a brief, user-meaningful reason. Falls back
    to a trimmed redacted message for anything unrecognised.
    """
    raw = str(exc)
    lowered = raw.lower()
    if status == "quota_exhausted":
        return "Provider credits exhausted - top up to resume collection."
    if status == "auth_error":
        return "Provider API key rejected - check the configured key."
    if status == "rate_limited":
        return "Provider rate limit hit - will retry shortly."
    if status == "parse_error":
        return "Could not read the rendered page - will retry."
    # provider_error: common Scrape.do / ScrapingBee / KAYAK transient errors.
    if any(
        token in lowered
        for token in (
            "rotation_failed",
            '"statuscode":502',
            '"errorcode":90',
            "bad gateway",
            "http 502",
            "http 503",
            "http 504",
            "connecterror",
            "network error",
        )
    ):
        return "Temporary proxy connection issue - will retry automatically."
    if "did not complete" in lowered or "first-phase" in lowered or "second-phase" in lowered:
        return "KAYAK took too long to finish loading flights - will retry."
    if "security-check" in lowered or "security check" in lowered or "real kayak user" in lowered:
        return "KAYAK asked for a security check - will retry on the next run."
    if "timed out" in lowered or "timeout" in lowered:
        return "KAYAK took too long to respond - will retry."
    if "error with your request" in lowered or "you will not be charged" in lowered:
        return "KAYAK page did not render in time - will retry."
    if "did not expose extractable" in lowered or "no result" in lowered:
        return "KAYAK returned no readable fares for this date."
    # Unknown: keep short plain messages readable, and never leak raw JSON blobs.
    cleaned = redact_text(raw).strip()
    if cleaned.startswith("{") or cleaned.startswith("["):
        return "Temporary flight lookup issue - will retry automatically."
    return (cleaned[:140] + "...") if len(cleaned) > 140 else (cleaned or "Scrape failed - will retry.")


@dataclass
class CollectionResult:
    origin: str
    destination: str
    depart_date: date
    cheapest: ProviderResult | None
    return_date: date | None = None
    stop_label: str | None = None
    credits_used: float = 0.0
    provider_results: dict[str, list[ProviderResult]] = field(default_factory=dict)
    errors: dict[str, str] = field(default_factory=dict)
    provider_diagnostics: dict[str, ProviderSearchDiagnostics] = field(default_factory=dict)


class PriceCollector:
    """
    Goal B v2:
    - smart date priority
    - lower quota waste
    - faster useful coverage
    """

    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        providers: list[FlightProvider],
        on_provider_success: Callable[[str], None] | None = None,
        on_provider_failure: Callable[[str, BaseException], None] | None = None,
        on_item_started: Callable[[str, str, date, bool], None] | None = None,
        on_item_progress: Callable[[str, str, str, date, bool], None] | None = None,
        on_credits_used: Callable[[float], None] | None = None,
    ) -> None:
        self.session_factory = session_factory
        self.providers = providers
        self.on_provider_success = on_provider_success
        self.on_provider_failure = on_provider_failure
        self.on_item_started = on_item_started
        self.on_item_progress = on_item_progress
        self.on_credits_used = on_credits_used

    # --------------------------------------------------
    # DATE PRIORITY
    # --------------------------------------------------

    def _score_date(self, d: date) -> tuple[int, int]:
        today = date.today()
        days_out = (d - today).days

        weekend_bonus = 0 if d.weekday() in (4, 5, 6) else 20
        near_bonus = min(max(days_out, 0), 365)

        return (near_bonus + weekend_bonus, days_out)

    def _prioritize_dates(self, dates: list[date]) -> list[date]:
        return sorted(set(dates), key=self._score_date)

    def _provider_search_kwargs(
        self,
        provider: FlightProvider,
        *,
        market: str | None,
        same_airline_only: bool = True,
        max_leg_duration_minutes: int | None = None,
        max_layover_minutes: int | None = None,
    ) -> dict[str, object]:
        kwargs: dict[str, object] = {}
        if getattr(provider, "name", "") in {"scrapingbee", "scrapedo"}:
            if market:
                kwargs["market"] = market
            # Per-group toggle: ON = only same-carrier itineraries qualify
            # (airlines=-MULT,flylocal + the Python carrier filter);
            # OFF = cheapest itinerary regardless of carrier mix.
            kwargs["same_airline_only"] = bool(same_airline_only)
            # Carried into KAYAK legdur=/layoverdur= so KAYAK filters server-side.
            if max_leg_duration_minutes:
                kwargs["max_leg_duration_minutes"] = max_leg_duration_minutes
            if max_layover_minutes:
                kwargs["max_layover_minutes"] = max_layover_minutes
        return kwargs

    def _normalize_stop_mode(self, max_stops: int | None) -> int | None:
        if max_stops is None:
            return None
        return max_stops

    def _allowed_leg_stop_limit(self, stop_count: int | None) -> int | None:
        if stop_count is None:
            return None
        if stop_count <= 0:
            return 0
        if stop_count == 1:
            return 1
        return 2

    def _stop_label_for_count(self, stops: int) -> str:
        if stops <= 0:
            return "Direct"
        if stops == 1:
            return "1 Stop"
        return f"{stops} Stops"

    def _tokenize_airline_value(self, value: object) -> list[str]:
        if not isinstance(value, str):
            return []
        cleaned = value.strip()
        if not cleaned:
            return []
        if cleaned.casefold() in _GENERIC_MULTI_AIRLINE_LABELS:
            return ["__multiple__"]
        parts = [
            part.strip()
            for part in re.split(r"\s*[/,;|]\s*", cleaned)
            if part and part.strip()
        ]
        if not parts:
            parts = [cleaned]
        return parts

    def _result_airline_names(self, result: ProviderResult) -> list[str]:
        raw_data = result.raw_data if isinstance(result.raw_data, dict) else {}
        raw_values: list[object] = []

        airline_names = raw_data.get("airline_names")
        if isinstance(airline_names, list):
            raw_values.extend(airline_names)

        legs = raw_data.get("legs")
        if isinstance(legs, list):
            for leg in legs:
                if isinstance(leg, dict):
                    raw_values.append(leg.get("airline"))

        raw_values.append(raw_data.get("outbound_airline"))
        raw_values.append(raw_data.get("return_airline"))

        if isinstance(result.airline, str):
            raw_values.append(result.airline)

        names: list[str] = []
        for raw_value in raw_values:
            for token in self._tokenize_airline_value(raw_value):
                if token == "__multiple__":
                    names.append(token)
                    continue
                normalized = normalize_airline(token).strip()
                if normalized and normalized != "-":
                    names.append(normalized)
        return names

    def _same_airline_results_only(self, results: list[ProviderResult]) -> list[ProviderResult]:
        filtered: list[ProviderResult] = []
        for result in results:
            airline_names = self._result_airline_names(result)
            if "__multiple__" in airline_names:
                continue
            airline_keys = {name.casefold() for name in airline_names}
            if len(airline_keys) != 1:
                continue
            result.airline = airline_names[0]
            filtered.append(result)
        return filtered

    def _result_leg_stops(self, result: ProviderResult, trip_type: str) -> list[int]:
        raw_data = result.raw_data if isinstance(result.raw_data, dict) else {}
        leg_stops = raw_data.get("leg_stops")
        if isinstance(leg_stops, list):
            normalized = [
                int(value)
                for value in leg_stops
                if isinstance(value, (int, float))
            ]
            if normalized:
                return normalized
        return [result.stops]

    def _result_stop_label(self, result: ProviderResult, trip_type: str) -> str:
        raw_data = result.raw_data if isinstance(result.raw_data, dict) else {}
        raw_label = raw_data.get("stop_result_label")
        if isinstance(raw_label, str) and raw_label.strip():
            return raw_label.strip()

        labels = [
            self._stop_label_for_count(stops)
            for stops in self._result_leg_stops(result, trip_type)
        ]
        return " / ".join(labels) if labels else self._stop_label_for_count(result.stops)

    def _result_leg_durations(self, result: ProviderResult, trip_type: str) -> list[int]:
        raw_data = result.raw_data if isinstance(result.raw_data, dict) else {}
        raw_durations = raw_data.get("leg_durations")
        if isinstance(raw_durations, list):
            durations = [
                int(value)
                for value in raw_durations
                if isinstance(value, (int, float)) and int(value) > 0
            ]
            if durations:
                return durations

        raw_legs = raw_data.get("legs")
        if isinstance(raw_legs, list):
            durations = []
            for leg in raw_legs:
                if not isinstance(leg, dict):
                    continue
                duration = leg.get("duration_minutes")
                if isinstance(duration, (int, float)) and int(duration) > 0:
                    durations.append(int(duration))
            if durations:
                return durations

        if trip_type == "round_trip" and result.duration_minutes and result.duration_minutes > 0:
            return [int(result.duration_minutes)]

        return []

    def _duration_results_only(
        self,
        results: list[ProviderResult],
        max_leg_duration_minutes: int | None,
        trip_type: str,
    ) -> list[ProviderResult]:
        if not max_leg_duration_minutes:
            return results

        filtered: list[ProviderResult] = []
        for result in results:
            leg_durations = self._result_leg_durations(result, trip_type)
            if leg_durations and all(duration <= max_leg_duration_minutes for duration in leg_durations):
                filtered.append(result)
        return filtered

    def _exact_stop_results_only(
        self,
        results: list[ProviderResult],
        stop_count: int | None,
        trip_type: str,
    ) -> list[ProviderResult]:
        limit = self._allowed_leg_stop_limit(stop_count)
        if limit is None:
            return results

        filtered: list[ProviderResult] = []
        for result in results:
            leg_stops = self._result_leg_stops(result, trip_type)
            if leg_stops and all(stops <= limit for stops in leg_stops):
                filtered.append(result)
        return filtered

    def _result_sort_key(self, result: ProviderResult) -> tuple[float, int, int]:
        duration_rank = result.duration_minutes if result.duration_minutes and result.duration_minutes > 0 else 10**9
        stops_rank = result.stops if result.stops >= 0 else 10**9
        return (result.price, duration_rank, stops_rank)

    def _detected_currency_label(self, results: list[ProviderResult]) -> str | None:
        currencies = sorted(
            {
                str(result.currency).strip().upper()
                for result in results
                if str(result.currency).strip()
            }
        )
        if not currencies:
            return None
        if len(currencies) == 1:
            return currencies[0]
        return ",".join(currencies)

    async def _search_with_diagnostics(
        self,
        provider: FlightProvider,
        *,
        trip_type: str,
        origin: str,
        destination: str,
        depart_date: date,
        currency: str,
        requested_stop_mode: int | None,
        market: str | None,
        nights: int | None,
        return_origin: str | None,
        return_date: date | None,
        same_airline_only: bool,
        extra_legs: list | None = None,
        max_leg_duration_minutes: int | None = None,
        max_layover_minutes: int | None = None,
    ) -> ProviderSearchOutcome:
        if trip_type == "multi_city":
            method = getattr(provider, "search_multi_city_diagnostic", None)
            legs = _build_multi_city_legs(
                origin=origin,
                destination=destination,
                depart_date=depart_date,
                extra_legs=extra_legs,
                nights=nights,
                return_origin=return_origin,
            )
            if callable(method):
                return await method(
                    legs=legs,
                    currency=currency,
                    max_stops=requested_stop_mode,
                    **self._provider_search_kwargs(
                        provider,
                        market=market,
                        same_airline_only=same_airline_only,
                        max_leg_duration_minutes=max_leg_duration_minutes,
                        max_layover_minutes=max_layover_minutes,
                    ),
                )
            results = await provider.search_multi_city(
                legs=legs,
                currency=currency,
                max_stops=requested_stop_mode,
                **self._provider_search_kwargs(
                    provider,
                    market=market,
                    same_airline_only=same_airline_only,
                ),
            )
        else:
            method = getattr(provider, "search_round_trip_diagnostic", None)
            if callable(method):
                return await method(
                    origin=origin,
                    destination=destination,
                    depart_date=depart_date,
                    return_date=return_date,
                    currency=currency,
                    max_stops=requested_stop_mode,
                    **self._provider_search_kwargs(
                        provider,
                        market=market,
                        same_airline_only=same_airline_only,
                        max_leg_duration_minutes=max_leg_duration_minutes,
                        max_layover_minutes=max_layover_minutes,
                    ),
                )
            results = await provider.search_round_trip(
                origin=origin,
                destination=destination,
                depart_date=depart_date,
                return_date=return_date,
                currency=currency,
                max_stops=requested_stop_mode,
                **self._provider_search_kwargs(
                    provider,
                    market=market,
                    same_airline_only=same_airline_only,
                    max_leg_duration_minutes=max_leg_duration_minutes,
                    max_layover_minutes=max_layover_minutes,
                ),
            )

        diagnostics = ProviderSearchDiagnostics(
            raw_offers_found=len(results),
            eligible_offers_found=len(results),
            requested_market=market,
            requested_currency=currency,
            detected_currencies=(
                [currency_label]
                if (currency_label := self._detected_currency_label(results)) is not None
                else []
            ),
        )
        return ProviderSearchOutcome(results=results, diagnostics=diagnostics)

    # --------------------------------------------------
    # SINGLE SEARCH
    # --------------------------------------------------

    async def collect_single_date(
        self,
        origin: str,
        destination: str,
        depart_date: date,
        route_group_id: UUID | None,
        market: str | None = None,
        currency: str = "USD",
        max_stops: int | None = None,
        trip_type: str = "round_trip",
        nights: int | None = None,
        return_origin: str | None = None,
        same_airline_only: bool = True,
        extra_legs: list | None = None,
        max_leg_duration_minutes: int | None = None,
        max_layover_minutes: int | None = None,
        persist_cheapest: bool = True,
        search_origin: str | None = None,
    ) -> CollectionResult:

        all_results: list[ProviderResult] = []
        provider_results: dict[str, list[ProviderResult]] = {}
        provider_diagnostics: dict[str, ProviderSearchDiagnostics] = {}
        errors: dict[str, str] = {}
        return_date: date | None = None
        search_credits = 0.0
        requested_stop_mode = self._normalize_stop_mode(max_stops)
        effective_trip_type = "multi_city" if trip_type == "multi_city" else "round_trip"
        provider_origin = search_origin or origin
        # Honor the per-group toggle (it used to be force-overridden to True here).
        same_airline_only = bool(same_airline_only)

        async with self.session_factory() as session:
            for provider in self.providers:
                start = time.monotonic()

                try:
                    if effective_trip_type == "multi_city":
                        stay_nights = nights or 1
                        if not return_origin and not extra_legs:
                            raise RuntimeError("multi_city collection requires a return origin.")

                        if extra_legs:
                            # Final homebound leg date = depart + each leg's
                            # nights_before, chained (client's own arithmetic).
                            return_date = depart_date
                            for extra in extra_legs:
                                return_date = return_date + timedelta(
                                    days=max(1, int(extra.nights_before))
                                )
                        else:
                            return_date = _derive_return_date(depart_date, stay_nights)
                        outcome = await self._search_with_diagnostics(
                            provider,
                            trip_type=effective_trip_type,
                            origin=provider_origin,
                            destination=destination,
                            depart_date=depart_date,
                            currency=currency,
                            requested_stop_mode=requested_stop_mode,
                            market=market,
                            nights=stay_nights,
                            return_origin=return_origin,
                            return_date=return_date,
                            same_airline_only=same_airline_only,
                            extra_legs=extra_legs,
                            max_leg_duration_minutes=max_leg_duration_minutes,
                            max_layover_minutes=max_layover_minutes,
                        )
                    else:
                        stay_nights = nights or 3
                        return_date = _derive_return_date(depart_date, stay_nights)
                        outcome = await self._search_with_diagnostics(
                            provider,
                            trip_type=effective_trip_type,
                            origin=provider_origin,
                            destination=destination,
                            depart_date=depart_date,
                            currency=currency,
                            requested_stop_mode=requested_stop_mode,
                            market=market,
                            nights=stay_nights,
                            return_origin=return_origin,
                            return_date=return_date,
                            same_airline_only=same_airline_only,
                            max_leg_duration_minutes=max_leg_duration_minutes,
                            max_layover_minutes=max_layover_minutes,
                        )

                    raw_results = list(outcome.results)
                    diagnostics = outcome.diagnostics
                    provider_raw_offers_found = diagnostics.raw_offers_found
                    after_stop = self._exact_stop_results_only(raw_results, requested_stop_mode, effective_trip_type)
                    filtered_by_stop_count = max(0, len(raw_results) - len(after_stop))
                    after_duration = self._duration_results_only(
                        after_stop,
                        max_leg_duration_minutes,
                        effective_trip_type,
                    )
                    filtered_by_duration = max(0, len(after_stop) - len(after_duration))
                    final_results = after_duration
                    filtered_by_same_airline = 0

                    if same_airline_only:
                        same_airline_results = self._same_airline_results_only(final_results)
                        filtered_by_same_airline = max(0, len(final_results) - len(same_airline_results))
                        final_results = same_airline_results

                    elapsed_ms = int((time.monotonic() - start) * 1000)

                    detected_currency = self._detected_currency_label(raw_results or final_results)
                    result_reason = diagnostics.result_reason
                    if final_results:
                        result_reason = "success"
                    elif raw_results:
                        requested_currency = currency.strip().upper()
                        detected_currencies = {
                            str(result.currency).strip().upper()
                            for result in raw_results
                            if str(result.currency).strip()
                        }
                        if (
                            requested_currency
                            and detected_currencies
                            and requested_currency not in detected_currencies
                        ):
                            result_reason = "market_mismatch"
                        else:
                            result_reason = "filtered_out"
                    else:
                        result_reason = result_reason or (
                            "extract_failed"
                            if diagnostics.visible_results_found or diagnostics.summary_price_found
                            else "page_empty"
                        )

                    diagnostics.result_reason = result_reason
                    diagnostics.raw_offers_found = max(provider_raw_offers_found, len(raw_results))
                    diagnostics.eligible_offers_found = len(final_results)
                    diagnostics.requested_market = market
                    diagnostics.requested_currency = currency
                    diagnostics.detected_currencies = [detected_currency] if detected_currency else []
                    provider_diagnostics[provider.name] = diagnostics

                    provider_results[provider.name] = final_results
                    all_results.extend(final_results)
                    if self.on_provider_success:
                        self.on_provider_success(provider.name)

                    raw_credits = getattr(diagnostics, "credits_used", None)
                    attempt_credits = (
                        round(float(raw_credits), 2)
                        if isinstance(raw_credits, (int, float))
                        else None
                    )
                    if attempt_credits is not None and attempt_credits > 0:
                        search_credits = round(search_credits + attempt_credits, 2)
                        if self.on_credits_used:
                            self.on_credits_used(attempt_credits)

                    session.add(
                        ScrapeLog(
                            route_group_id=route_group_id,
                            origin=origin,
                            destination=destination,
                            depart_date=depart_date,
                            provider=provider.name,
                            status="success" if final_results else "no_results",
                            offers_found=len(final_results),
                            result_reason=result_reason,
                            raw_offers_found=diagnostics.raw_offers_found,
                            eligible_offers_found=len(final_results),
                            filtered_by_stop_count=filtered_by_stop_count,
                            filtered_by_same_airline=filtered_by_same_airline,
                            filtered_by_duration=filtered_by_duration,
                            requested_market=market,
                            requested_currency=currency,
                            detected_currency=detected_currency,
                            cheapest_price=(
                                min(final_results, key=self._result_sort_key).price
                                if final_results
                                else None
                            ),
                            credits_used=attempt_credits,
                            duration_ms=elapsed_ms,
                        )
                    )

                except Exception as exc:
                    elapsed_ms = int((time.monotonic() - start) * 1000)
                    status = _classify_exception(exc)
                    # Store a SHORT, plain-English reason -- never the raw provider
                    # body (ScrapingBee's 500 leaks long internal advice). Friendly
                    # text is capped well under the column limit.
                    safe_error = _friendly_error(exc, status)

                    raw_credits = getattr(exc, "credits_used", None)
                    attempt_credits = (
                        round(float(raw_credits), 2)
                        if isinstance(raw_credits, (int, float))
                        else None
                    )
                    if attempt_credits is not None and attempt_credits > 0:
                        search_credits = round(search_credits + attempt_credits, 2)
                        if self.on_credits_used:
                            self.on_credits_used(attempt_credits)

                    errors[provider.name] = safe_error
                    if self.on_provider_failure:
                        self.on_provider_failure(provider.name, exc)

                    session.add(
                        ScrapeLog(
                            route_group_id=route_group_id,
                            origin=origin,
                            destination=destination,
                            depart_date=depart_date,
                            provider=provider.name,
                            status=status,
                            offers_found=0,
                            credits_used=attempt_credits,
                            error_message=safe_error[:300],
                            duration_ms=elapsed_ms,
                        )
                    )

            cheapest = (
                min(all_results, key=self._result_sort_key)
                if all_results else None
            )

            # In compare mode (persist_cheapest=False) NOTHING is persisted here:
            # variants share the leg-1 destination key, so letting every variant
            # archive its offers made the LAST writer own all_flight_results --
            # the table/export then displayed the losing variant's airports next
            # to the winner's price/link. The winner step archives the winning
            # variant's offers instead.
            if cheapest and persist_cheapest:
                await self._upsert_cheapest(
                    session,
                    route_group_id,
                    origin,
                    destination,
                    depart_date,
                    cheapest,
                )

                await self._save_all_results(
                    session,
                    route_group_id,
                    origin,
                    destination,
                    depart_date,
                    all_results,
                )
            await session.commit()

        return CollectionResult(
            origin=origin,
            destination=destination,
            depart_date=depart_date,
            cheapest=cheapest,
            return_date=return_date if effective_trip_type == "multi_city" else None,
            stop_label=(
                self._result_stop_label(cheapest, effective_trip_type)
                if cheapest
                else None
            ),
            credits_used=search_credits,
            provider_results=provider_results,
            errors=errors,
            provider_diagnostics=provider_diagnostics,
        )

    # --------------------------------------------------
    # MAIN BATCH
    # --------------------------------------------------

    async def collect_route_batch(
        self,
        origin: str,
        destinations: list[str],
        dates: list[date],
        route_group_id: UUID,
        batch_size: int = 4,
        delay_seconds: float = 1.2,
        stop_check: Callable[[], bool] | None = None,
        market: str | None = None,
        currency: str = "USD",
        max_stops: int | None = None,
        trip_type: str = "round_trip",
        nights: int | None = None,
        return_origin: str | None = None,
        same_airline_only: bool = True,
        extra_legs: list | None = None,
        max_leg_duration_minutes: int | None = None,
        max_layover_minutes: int | None = None,
        is_retry: bool = False,
        compare_destinations: bool = False,
    ) -> dict[str, int]:

        stats = {
            "success": 0,
            "errors": 0,
            "skipped": 0,
        }

        prioritized_dates = self._prioritize_dates(dates)
        semaphore = asyncio.Semaphore(batch_size)

        async def await_with_stop(coro):
            task = asyncio.create_task(coro)
            try:
                while not task.done():
                    if stop_check and stop_check():
                        task.cancel()
                        try:
                            await task
                        except asyncio.CancelledError:
                            pass
                        return None, True
                    await asyncio.sleep(0.25)
                return await task, False
            finally:
                if not task.done():
                    task.cancel()

        # Every concrete chain this batch searches: multi-city expands the cross
        # product of leg-1 origins x leg-1 destinations x each extra leg's comma
        # alternatives ("ASJ,SES"). Provider searches get concrete airports, but
        # winner rows stay under the outer route key for stable reads/exports.
        # Round trip keeps one variant per destination with its legs untouched.
        if trip_type == "multi_city":
            origin_variants = split_alternative_codes(origin) or [origin]
            chain_variants = [
                (origin_variant, dest, leg_variant)
                for origin_variant in origin_variants
                for dest, leg_variant in iter_chain_variants(destinations, extra_legs)
            ]
        else:
            chain_variants = [(origin, dest, extra_legs) for dest in destinations]

        should_compare_destinations = (
            compare_destinations
            and trip_type == "multi_city"
            and len(chain_variants) > 1
        )

        async def persist_compared_winner(
            depart_date: date,
            results: list[CollectionResult],
        ) -> None:
            candidates = [
                (result, result.cheapest)
                for result in results
                if result.cheapest is not None
            ]
            if not candidates:
                return
            winner, cheapest = min(candidates, key=lambda item: self._result_sort_key(item[1]))
            winner_offers = [
                offer
                for offers in winner.provider_results.values()
                for offer in offers
            ]
            async with self.session_factory() as session:
                await self._delete_daily_cheapest_for_destinations(
                    session=session,
                    route_group_id=route_group_id,
                    origin=origin,
                    destinations=destinations,
                    depart_date=depart_date,
                )
                # Also clear stale archived offers under every candidate
                # destination: a variant that won a PREVIOUS cycle must not keep
                # shadowing today's winner in the export/table reads.
                await self._delete_all_flight_results_for_destinations(
                    session=session,
                    route_group_id=route_group_id,
                    origin=origin,
                    destinations=destinations,
                    depart_date=depart_date,
                )
                await self._upsert_cheapest(
                    session=session,
                    route_group_id=route_group_id,
                    origin=origin,
                    destination=winner.destination,
                    depart_date=depart_date,
                    result=cheapest,
                )
                if winner_offers:
                    await self._save_all_results(
                        session,
                        route_group_id,
                        origin,
                        winner.destination,
                        depart_date,
                        winner_offers,
                    )
                await session.commit()

        async def run_one(search_origin_variant: str, dest: str, leg_variant, depart_date: date):
            if stop_check and stop_check():
                return "stopped", None

            async with semaphore:
                if stop_check and stop_check():
                    return "stopped", None

                if self.on_item_started:
                    self.on_item_started(origin, dest, depart_date, is_retry)

                try:
                    result, was_stopped = await await_with_stop(
                        self.collect_single_date(
                            origin=origin,
                            search_origin=search_origin_variant,
                            destination=dest,
                            depart_date=depart_date,
                            route_group_id=route_group_id,
                            market=market,
                            currency=currency,
                            max_stops=max_stops,
                            trip_type=trip_type,
                            nights=nights,
                            return_origin=return_origin,
                            same_airline_only=same_airline_only,
                            extra_legs=leg_variant,
                            max_leg_duration_minutes=max_leg_duration_minutes,
                            max_layover_minutes=max_layover_minutes,
                            persist_cheapest=not should_compare_destinations,
                        )
                    )
                    if was_stopped or result is None:
                        return "stopped", None

                    if result.cheapest:
                        if self.on_item_progress:
                            self.on_item_progress("success", origin, dest, depart_date, is_retry)
                        return "success", result

                    if self.on_item_progress:
                        self.on_item_progress("skipped", origin, dest, depart_date, is_retry)
                    return "skipped", result

                except Exception as exc:
                    log.warning(
                        "collect_single_failed",
                        origin=origin,
                        destination=dest,
                        date=str(depart_date),
                        error=redact_text(str(exc)),
                    )

                    if self.on_item_progress:
                        self.on_item_progress("error", origin, dest, depart_date, is_retry)
                    return "error", None

        async def gather_chunk(chunk):
            results = await asyncio.gather(
                *chunk,
                return_exceptions=True,
            )

            collected: list[CollectionResult] = []
            for r in results:
                status = "error"
                result = None
                if isinstance(r, tuple):
                    status, result = r
                elif isinstance(r, str):
                    status = r

                if status == "success":
                    stats["success"] += 1
                elif status in {"skipped", "stopped"}:
                    stats["skipped"] += 1
                else:
                    stats["errors"] += 1

                if isinstance(result, CollectionResult):
                    collected.append(result)
            return collected

        if should_compare_destinations:
            for date_index, depart_date in enumerate(prioritized_dates):
                if stop_check and stop_check():
                    break

                per_date_results: list[CollectionResult] = []
                date_work = [
                    (search_origin_variant, dest, leg_variant, depart_date)
                    for search_origin_variant, dest, leg_variant in chain_variants
                ]
                for i in range(0, len(date_work), batch_size):
                    if stop_check and stop_check():
                        break
                    chunk = [
                        run_one(*work_item)
                        for work_item in date_work[i:i + batch_size]
                    ]
                    per_date_results.extend(await gather_chunk(chunk))
                    if i + batch_size < len(date_work):
                        slept = 0.0
                        while slept < delay_seconds:
                            if stop_check and stop_check():
                                break
                            interval = min(0.25, delay_seconds - slept)
                            await asyncio.sleep(interval)
                            slept += interval

                if not (stop_check and stop_check()):
                    await persist_compared_winner(depart_date, per_date_results)

                if date_index + 1 < len(prioritized_dates):
                    slept = 0.0
                    while slept < delay_seconds:
                        if stop_check and stop_check():
                            break
                        interval = min(0.25, delay_seconds - slept)
                        await asyncio.sleep(interval)
                        slept += interval
        else:
            work_items = []

            for depart_date in prioritized_dates:
                for search_origin_variant, dest, leg_variant in chain_variants:
                    work_items.append((search_origin_variant, dest, leg_variant, depart_date))

            for i in range(0, len(work_items), batch_size):
                if stop_check and stop_check():
                    break

                chunk = [
                    run_one(*work_item)
                    for work_item in work_items[i:i + batch_size]
                ]
                await gather_chunk(chunk)

                if i + batch_size < len(work_items):
                    slept = 0.0
                    while slept < delay_seconds:
                        if stop_check and stop_check():
                            break
                        interval = min(0.25, delay_seconds - slept)
                        await asyncio.sleep(interval)
                        slept += interval

        return stats

    # --------------------------------------------------
    # DB HELPERS
    # --------------------------------------------------

    async def _upsert_cheapest(
        self,
        session: AsyncSession,
        route_group_id: UUID,
        origin: str,
        destination: str,
        depart_date: date,
        result: ProviderResult,
    ) -> None:

        await session.execute(
            text("""
                INSERT INTO daily_cheapest_prices
                (
                    id,
                    route_group_id,
                    origin,
                    destination,
                    depart_date,
                    airline,
                    price,
                    currency,
                    provider,
                    deep_link,
                    stops,
                    stop_label,
                    duration_minutes,
                    scraped_at
                )
                VALUES
                (
                    gen_random_uuid(),
                    :route_group_id,
                    :origin,
                    :destination,
                    :depart_date,
                    :airline,
                    :price,
                    :currency,
                    :provider,
                    :deep_link,
                    :stops,
                    :stop_label,
                    :duration_minutes,
                    now()
                )
                ON CONFLICT (route_group_id, origin, destination, depart_date)
                DO UPDATE SET
                    airline = EXCLUDED.airline,
                    price = EXCLUDED.price,
                    currency = EXCLUDED.currency,
                    provider = EXCLUDED.provider,
                    deep_link = EXCLUDED.deep_link,
                    stops = EXCLUDED.stops,
                    stop_label = EXCLUDED.stop_label,
                    duration_minutes = EXCLUDED.duration_minutes,
                    scraped_at = now()
            """),
            {
                "route_group_id": str(route_group_id),
                "origin": origin,
                "destination": destination,
                "depart_date": depart_date,
                "airline": normalize_airline(result.airline),
                "price": result.price,
                "currency": result.currency,
                "provider": result.provider or "unknown",
                "deep_link": result.deep_link[:2048] if result.deep_link else None,
                "stops": result.stops,
                "stop_label": self._result_stop_label(
                    result,
                    str(result.raw_data.get("trip_type"))
                    if isinstance(result.raw_data, dict) and result.raw_data.get("trip_type")
                    else "round_trip",
                ),
                "duration_minutes": result.duration_minutes,
            },
        )

    async def _delete_daily_cheapest_for_destinations(
        self,
        session: AsyncSession,
        route_group_id: UUID,
        origin: str,
        destinations: list[str],
        depart_date: date,
    ) -> None:
        await session.execute(
            text("""
                DELETE FROM daily_cheapest_prices
                WHERE route_group_id = :route_group_id
                  AND origin = :origin
                  AND destination = ANY(:destinations)
                  AND depart_date = :depart_date
            """),
            {
                "route_group_id": str(route_group_id),
                "origin": origin,
                "destinations": list(destinations),
                "depart_date": depart_date,
            },
        )

    async def _delete_all_flight_results_for_destinations(
        self,
        session: AsyncSession,
        route_group_id: UUID,
        origin: str,
        destinations: list[str],
        depart_date: date,
    ) -> None:
        await session.execute(
            text("""
                DELETE FROM all_flight_results
                WHERE route_group_id = :route_group_id
                  AND origin = :origin
                  AND destination = ANY(:destinations)
                  AND depart_date = :depart_date
            """),
            {
                "route_group_id": str(route_group_id),
                "origin": origin,
                "destinations": list(destinations),
                "depart_date": depart_date,
            },
        )

    async def _save_all_results(
        self,
        session: AsyncSession,
        route_group_id: UUID,
        origin: str,
        destination: str,
        depart_date: date,
        results: list[ProviderResult],
    ) -> None:

        await session.execute(
            text("""
                DELETE FROM all_flight_results
                WHERE route_group_id = :rg_id
                  AND origin = :origin
                  AND destination = :destination
                  AND depart_date = :depart_date
            """),
            {
                "rg_id": str(route_group_id),
                "origin": origin,
                "destination": destination,
                "depart_date": depart_date,
            },
        )

        for result in sorted(results, key=self._result_sort_key):
            session.add(
                AllFlightResult(
                    route_group_id=route_group_id,
                    origin=origin,
                    destination=destination,
                    depart_date=depart_date,
                    airline=normalize_airline(result.airline),
                    price=result.price,
                    currency=result.currency,
                    provider=result.provider or "unknown",
                    deep_link=result.deep_link[:2048] if result.deep_link else None,
                    stops=result.stops,
                    stop_label=self._result_stop_label(
                        result,
                        str(result.raw_data.get("trip_type"))
                        if isinstance(result.raw_data, dict) and result.raw_data.get("trip_type")
                        else "round_trip",
                    ),
                    duration_minutes=result.duration_minutes,
                    itinerary_data=result.raw_data if isinstance(result.raw_data, dict) else None,
                )
            )
