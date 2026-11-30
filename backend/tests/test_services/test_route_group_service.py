from __future__ import annotations

import uuid
from unittest.mock import AsyncMock, Mock, patch

import pytest

from app.models.route_group import RouteGroup
from app.schemas.route_group import RouteGroupCreate, RouteGroupUpdate
from app.services import route_group_service


@pytest.mark.asyncio
async def test_delete_clears_collection_data_before_removing_group() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.execute = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN", "HAN"],
        origins=["YVR", "YYZ"],
        nights=10,
        days_ahead=90,
        sheet_name_map={"YVR": "Canada", "YYZ": "Canada"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=False,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ) as clear_mock:
            deleted = await route_group_service.delete(
                session=session,
                group_id=group_id,
            )

    assert deleted is True
    clear_mock.assert_awaited_once_with(session, group_id)
    session.execute.assert_awaited_once()
    session.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_update_clears_collection_data_when_route_identity_changes() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN", "HAN"],
        origins=["YVR", "YYZ"],
        nights=10,
        days_ahead=90,
        sheet_name_map={"YVR": "Canada", "YYZ": "Canada"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=False,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ) as clear_mock:
            updated = await route_group_service.update(
                session=session,
                group_id=group_id,
                data=RouteGroupUpdate(destinations=["NRT"]),
            )

    assert updated is group
    assert group.destinations == ["NRT"]
    clear_mock.assert_awaited_once_with(session, group_id)
    session.commit.assert_awaited_once()
    session.refresh.assert_awaited_once_with(group)


@pytest.mark.asyncio
async def test_update_keeps_collection_data_when_identity_is_unchanged() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN", "HAN"],
        origins=["YVR", "YYZ"],
        nights=10,
        days_ahead=90,
        sheet_name_map={"YVR": "Canada", "YYZ": "Canada"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=False,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ) as clear_mock:
            updated = await route_group_service.update(
                session=session,
                group_id=group_id,
                data=RouteGroupUpdate(name="Updated Name"),
            )

    assert updated is group
    assert group.name == "Updated Name"
    clear_mock.assert_not_awaited()
    session.commit.assert_awaited_once()
    session.refresh.assert_awaited_once_with(group)


@pytest.mark.asyncio
async def test_update_clears_collection_data_when_market_changes() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN", "HAN"],
        origins=["YVR", "YYZ"],
        nights=10,
        days_ahead=90,
        sheet_name_map={"YVR": "Canada", "YYZ": "Canada"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=False,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ) as clear_mock:
            updated = await route_group_service.update(
                session=session,
                group_id=group_id,
                data=RouteGroupUpdate(market="ca"),
            )

    assert updated is group
    assert group.market == "ca"
    clear_mock.assert_awaited_once_with(session, group_id)


@pytest.mark.asyncio
async def test_update_clears_collection_data_when_same_airline_only_changes() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN", "HAN"],
        origins=["YVR", "YYZ"],
        nights=10,
        days_ahead=90,
        sheet_name_map={"YVR": "Canada", "YYZ": "Canada"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=False,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ) as clear_mock:
            updated = await route_group_service.update(
                session=session,
                group_id=group_id,
                data=RouteGroupUpdate(same_airline_only=True),
            )

    assert updated is group
    assert group.same_airline_only is True
    # Flipping the airline rule changes which fares qualify, so the previously
    # collected prices are no longer comparable -> route identity change, wipe.
    clear_mock.assert_awaited_once()


@pytest.mark.asyncio
async def test_create_honors_same_airline_only_toggle() -> None:
    session = AsyncMock()
    session.add = Mock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    payload = RouteGroupCreate(
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN"],
        origins=["YVR"],
        same_airline_only=False,
    )

    created = await route_group_service.create(session=session, data=payload)

    # Per-group toggle (client request): the requested value is PERSISTED, no
    # longer force-overridden to True.
    assert created.same_airline_only is False
    session.add.assert_called_once()
    session.commit.assert_awaited_once()
    session.refresh.assert_awaited_once_with(created)


@pytest.mark.asyncio
async def test_update_honors_same_airline_only_toggle_off() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN", "HAN"],
        origins=["YVR", "YYZ"],
        nights=10,
        days_ahead=90,
        sheet_name_map={"YVR": "Canada", "YYZ": "Canada"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=True,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ):
            updated = await route_group_service.update(
                session=session,
                group_id=group_id,
                data=RouteGroupUpdate(same_airline_only=False),
            )

    assert updated is group
    # Per-group toggle: the requested value is persisted (no force-override).
    assert group.same_airline_only is False


@pytest.mark.asyncio
async def test_update_clears_collection_data_when_max_stops_changes() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN", "HAN"],
        origins=["YVR", "YYZ"],
        nights=10,
        days_ahead=90,
        sheet_name_map={"YVR": "Canada", "YYZ": "Canada"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=False,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ) as clear_mock:
            updated = await route_group_service.update(
                session=session,
                group_id=group_id,
                data=RouteGroupUpdate(max_stops=2),
            )

    assert updated is group
    assert group.max_stops == 2
    clear_mock.assert_awaited_once_with(session, group_id)


@pytest.mark.asyncio
async def test_update_clears_collection_data_when_max_leg_duration_changes() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN", "HAN"],
        origins=["YVR", "YYZ"],
        nights=10,
        days_ahead=90,
        sheet_name_map={"YVR": "Canada", "YYZ": "Canada"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=False,
        max_leg_duration_minutes=720,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ) as clear_mock:
            updated = await route_group_service.update(
                session=session,
                group_id=group_id,
                data=RouteGroupUpdate(max_leg_duration_minutes=None),
            )

    assert updated is group
    assert group.max_leg_duration_minutes is None
    clear_mock.assert_awaited_once_with(session, group_id)


@pytest.mark.asyncio
async def test_update_extending_window_keeps_existing_data_and_prunes_outside() -> None:
    session = AsyncMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="Canada to Vietnam",
        destination_label="Vietnam",
        destinations=["SGN"],
        origins=["YVR"],
        nights=10,
        days_ahead=30,
        sheet_name_map={"YVR": "YVR"},
        special_sheets=[],
        is_active=True,
        market="us",
        currency="USD",
        max_stops=1,
        same_airline_only=False,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    with patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)):
        with patch.object(
            route_group_service,
            "_clear_group_collection_data",
            AsyncMock(),
        ) as clear_mock:
            with patch.object(
                route_group_service,
                "_prune_outside_window",
                AsyncMock(),
            ) as prune_mock:
                updated = await route_group_service.update(
                    session=session,
                    group_id=group_id,
                    data=RouteGroupUpdate(days_ahead=60),
                )

    assert updated is group
    assert group.days_ahead == 60
    clear_mock.assert_not_awaited()
    prune_mock.assert_awaited_once_with(session, group)


@pytest.mark.asyncio
async def test_get_progress_caps_coverage_at_100_percent() -> None:
    from unittest.mock import MagicMock

    group_id = uuid.uuid4()
    group = RouteGroup(
        id=group_id,
        name="BHX to JRO",
        destination_label="JRO",
        destinations=["JRO"],
        origins=["BHX"],
        nights=10,
        days_ahead=335,
        sheet_name_map={"BHX": "BHX"},
        special_sheets=[],
        is_active=True,
        market="uk",
        currency="GBP",
        max_stops=1,
        same_airline_only=True,
        start_date=None,
        end_date=None,
        trip_type="round_trip",
        user_id=None,
    )

    def _scalar_result(value):
        res = MagicMock()
        res.scalar_one.return_value = value
        return res

    dates_res = MagicMock()
    dates_res.fetchall.return_value = []

    session = AsyncMock()
    # Queries: last_scraped_at, total count (335), per-origin count (335), scraped_dates, credits_used
    session.execute = AsyncMock(
        side_effect=[
            _scalar_result(None),
            _scalar_result(335),
            _scalar_result(335),
            dates_res,
            _scalar_result(6480.0),
        ]
    )

    with (
        patch.object(route_group_service, "get_by_id", AsyncMock(return_value=group)),
        patch.object(route_group_service, "_horizon_days_cap", return_value=325),
        patch.object(route_group_service, "_compute_date_statuses", AsyncMock(return_value={})),
        patch.object(
            route_group_service,
            "_compute_scrape_health",
            AsyncMock(return_value=route_group_service.ScrapeHealth(status="ok")),
        ),
    ):
        progress = await route_group_service.get_progress(session=session, group_id=group_id)

    assert progress is not None
    assert progress.total_dates == 326
    assert progress.dates_with_data == 326
    assert progress.coverage_percent == 100.0
    assert progress.credits_used == 6480.0
    assert progress.per_origin["BHX"].collected == 326
