from __future__ import annotations

import re
import uuid
from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

_IATA_PATTERN = r"^[A-Z0-9]{2,4}$"
_CURRENCY_PATTERN = r"^[A-Z]{3}$"
_ALLOWED_TRIP_TYPES = {"round_trip", "multi_city"}
_MARKET_PATTERN = re.compile(r"^[a-z]{2}$")


def _normalize_iata_codes(v: object) -> list[str] | object:
    import re

    if isinstance(v, list):
        codes = [str(code).strip().upper() for code in v]
        for code in codes:
            if not re.match(_IATA_PATTERN, code):
                raise ValueError(
                    f"'{code}' is not a valid Kayak location code. "
                    "Use 2-4 uppercase letters or digits: a city code for all its "
                    "airports (ROM, LON, NYC, TYO) or a single airport (JFK, FCO)."
                )
        return codes
    return v


def _normalize_leg_codes(value: object) -> str:
    """Normalize a multi-city leg's origin/destination: ONE code or a comma-joined
    list of ALTERNATIVE airports ("asj, ses" -> "ASJ,SES"). Every code must be a
    valid 2-4 char Kayak code; blanks are dropped, order kept, duplicates removed."""
    raw = str(value or "").strip().upper()
    if not raw:
        return ""
    codes: list[str] = []
    for part in raw.split(","):
        code = part.strip()
        if not code:
            continue
        if not re.match(_IATA_PATTERN, code):
            raise ValueError(
                f"'{code}' is not a valid Kayak location code. "
                "Use 2-4 uppercase letters or digits, comma-separated for "
                "alternatives (e.g. 'ASJ,SES')."
            )
        if code not in codes:
            codes.append(code)
    return ",".join(codes)


def _normalize_text(value: str) -> str:
    normalized = " ".join(value.split())
    if not normalized:
        raise ValueError("Value cannot be blank")
    return normalized


def _normalize_trip_type(value: object) -> str:
    trip = str(value).strip().lower()

    if trip not in _ALLOWED_TRIP_TYPES:
        raise ValueError(
            "trip_type must be one of: round_trip, multi_city"
        )

    return trip


def _normalize_market(value: object) -> str:
    market = str(value).strip().lower()

    if not _MARKET_PATTERN.match(market):
        raise ValueError("market must be a 2-letter country code such as us, ca, uk, or in")

    return market


class MultiCityLeg(BaseModel):
    """One EXTRA leg of a multi-city itinerary (beyond the first
    origin->destination leg).

    destination "" (empty) is only valid on the LAST leg and means "back to the
    group origin" -- resolved per-origin at collection time, like the legacy
    return leg. nights_before = nights between the previous flight and this
    one: the leg departs EXACTLY nights_before days after the previous flight
    (client-validated: LON-KEF 01 Jul + 2 nights -> KEF-YYZ 03 Jul; Toronto 2
    + New York 3 = 5 -> NYC-LON 08 Jul). Minimum 1 (next-day departure).
    """

    # origin/destination accept ONE code or a comma-joined list of ALTERNATIVE
    # airports ("ASJ,SES"): the collector searches every chain combination per
    # date and saves only the cheapest winner (same rule as multiple leg-1
    # destinations). 39 = 8 codes x 4 chars + 7 commas.
    origin: str = Field(min_length=2, max_length=39)
    destination: str = Field(default="", max_length=39)
    nights_before: int = Field(ge=1, le=90)

    @field_validator("origin", mode="before")
    @classmethod
    def normalize_leg_origin(cls, value: object) -> str:
        joined = _normalize_leg_codes(value)
        if not joined:
            raise ValueError("every multi-city leg needs a departure airport")
        return joined

    @field_validator("destination", mode="before")
    @classmethod
    def normalize_leg_destination(cls, value: object) -> str:
        return _normalize_leg_codes(value)


# Hard cap on chain combinations per date: every combination is a separate paid
# Kayak render (one search per variant, cheapest wins), so an accidental
# 8x8x8 configuration must be rejected at save time, not discovered on the bill.
_MAX_CHAIN_VARIANTS = 40


def _validate_multi_city_legs(
    legs: list[MultiCityLeg] | None,
    destination_count: int = 1,
) -> None:
    if legs is None:
        return
    if not 1 <= len(legs) <= 3:
        raise ValueError("multi_city_legs supports 1 to 3 extra legs (2-4 total legs)")
    variants = max(1, destination_count)
    for index, leg in enumerate(legs):
        is_last = index == len(legs) - 1
        if not leg.destination and not is_last:
            raise ValueError(
                "only the LAST multi-city leg may leave destination empty "
                "(empty = back to the group origin)"
            )
        variants *= max(1, len([c for c in leg.origin.split(",") if c]))
        variants *= max(1, len([c for c in leg.destination.split(",") if c]))
    if variants > _MAX_CHAIN_VARIANTS:
        raise ValueError(
            f"this itinerary expands to {variants} airport combinations per date "
            f"(each is a separate paid search); the maximum is {_MAX_CHAIN_VARIANTS}. "
            "Reduce the number of alternative airports."
        )


class SpecialSheetConfig(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    origin: str = Field(min_length=2, max_length=4, pattern=_IATA_PATTERN)
    destination_label: str = Field(min_length=1, max_length=100)
    destinations: list[str] = Field(min_length=1)
    columns: int = Field(default=4, ge=1, le=12)

    @field_validator("name", "destination_label")
    @classmethod
    def normalize_text_fields(cls, value: str) -> str:
        return _normalize_text(value)

    @field_validator("origin", mode="before")
    @classmethod
    def normalize_origin(cls, value: object) -> str:
        normalized = _normalize_iata_codes([value])
        return normalized[0] if isinstance(normalized, list) else str(value)

    @field_validator("destinations", mode="before")
    @classmethod
    def uppercase_destinations(cls, value: object) -> list[str]:
        normalized = _normalize_iata_codes(value)
        return normalized if isinstance(normalized, list) else []


class RouteGroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    destination_label: str = Field(min_length=1, max_length=100)
    destinations: list[str] = Field(min_length=1)
    origins: list[str] = Field(min_length=1)
    nights: int = Field(ge=1, le=270, default=12)
    days_ahead: int = Field(ge=1, le=730, default=365)
    sheet_name_map: dict[str, str] = Field(default_factory=dict)
    special_sheets: list[SpecialSheetConfig] = Field(default_factory=list)
    multi_city_legs: list[MultiCityLeg] | None = None
    market: str = Field(default="us")
    currency: str = Field(default="USD", pattern=_CURRENCY_PATTERN)
    max_stops: int | None = Field(default=1, ge=0, le=2)
    same_airline_only: bool = True
    max_leg_duration_minutes: int | None = Field(default=None, ge=30, le=2880)
    max_layover_minutes: int | None = Field(default=None, ge=30, le=2880)
    start_date: date | None = None
    end_date: date | None = None
    trip_type: str = Field(default="round_trip")

    @field_validator("name", "destination_label")
    @classmethod
    def normalize_text_fields(cls, value: str) -> str:
        return _normalize_text(value)

    @field_validator("destinations", "origins", mode="before")
    @classmethod
    def uppercase_iata(cls, v: object) -> list[str]:
        normalized = _normalize_iata_codes(v)
        return normalized if isinstance(normalized, list) else []

    @field_validator("currency", mode="before")
    @classmethod
    def uppercase_currency(cls, value: object) -> str:
        return str(value).strip().upper()

    @field_validator("market", mode="before")
    @classmethod
    def validate_market(cls, value: object) -> str:
        return _normalize_market(value)

    @field_validator("sheet_name_map")
    @classmethod
    def validate_sheet_name_map(cls, value: dict[str, str]) -> dict[str, str]:
        return {str(key).strip().upper(): _normalize_text(str(sheet)) for key, sheet in value.items()}

    @field_validator("trip_type", mode="before")
    @classmethod
    def validate_trip_type(cls, value: object) -> str:
        if value is None:
            return "round_trip"
        return _normalize_trip_type(value)

    @model_validator(mode="after")
    def validate_dates(self) -> "RouteGroupCreate":
        if self.start_date and self.end_date and self.end_date < self.start_date:
            raise ValueError("end_date must be on or after start_date")
        _validate_multi_city_legs(
            self.multi_city_legs,
            destination_count=len(self.destinations or []),
        )
        if self.trip_type == "multi_city":
            # New-style groups define the itinerary via multi_city_legs (2-4 total
            # legs); legacy groups via exactly one special_sheets return leg.
            if not self.multi_city_legs:
                if not self.special_sheets:
                    raise ValueError("multi_city requires a return leg configuration")
                if len(self.special_sheets) != 1:
                    raise ValueError("multi_city supports exactly one return-leg configuration")
        elif self.multi_city_legs:
            raise ValueError("multi_city_legs is only valid for multi_city groups")
        return self


class RouteGroupUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    destination_label: str | None = Field(default=None, min_length=1, max_length=100)
    destinations: list[str] | None = None
    origins: list[str] | None = None
    nights: int | None = Field(default=None, ge=1, le=270)
    days_ahead: int | None = Field(default=None, ge=1, le=730)
    sheet_name_map: dict[str, str] | None = None
    special_sheets: list[SpecialSheetConfig] | None = None
    multi_city_legs: list[MultiCityLeg] | None = None
    is_active: bool | None = None
    market: str | None = None
    currency: str | None = Field(default=None, pattern=_CURRENCY_PATTERN)
    max_stops: int | None = Field(default=None, ge=0, le=2)
    same_airline_only: bool | None = None
    max_leg_duration_minutes: int | None = Field(default=None, ge=30, le=2880)
    max_layover_minutes: int | None = Field(default=None, ge=30, le=2880)
    start_date: date | None = None
    end_date: date | None = None
    trip_type: str | None = None

    @field_validator("trip_type", mode="before")
    @classmethod
    def validate_trip_type_optional(cls, value: object) -> str | None:
        if value is None:
            return None
        return _normalize_trip_type(value)

    @field_validator("name", "destination_label")
    @classmethod
    def normalize_optional_text_fields(cls, value: str | None) -> str | None:
        return _normalize_text(value) if value is not None else None

    @field_validator("destinations", "origins", mode="before")
    @classmethod
    def uppercase_iata(cls, v: object) -> list[str] | None:
        normalized = _normalize_iata_codes(v)
        if isinstance(normalized, list):
            return normalized
        return v  # type: ignore[return-value]

    @field_validator("currency", mode="before")
    @classmethod
    def uppercase_optional_currency(cls, value: object) -> str | None:
        if value is None:
            return None
        return str(value).strip().upper()

    @field_validator("market", mode="before")
    @classmethod
    def validate_market_optional(cls, value: object) -> str | None:
        if value is None:
            return None
        return _normalize_market(value)

    @field_validator("sheet_name_map")
    @classmethod
    def validate_optional_sheet_name_map(cls, value: dict[str, str] | None) -> dict[str, str] | None:
        if value is None:
            return None
        return {str(key).strip().upper(): _normalize_text(str(sheet)) for key, sheet in value.items()}

    @model_validator(mode="after")
    def validate_dates(self) -> "RouteGroupUpdate":
        if self.start_date and self.end_date and self.end_date < self.start_date:
            raise ValueError("end_date must be on or after start_date")
        _validate_multi_city_legs(
            self.multi_city_legs,
            destination_count=len(self.destinations or []),
        )
        if (
            self.trip_type == "multi_city"
            and self.special_sheets is not None
            and not self.multi_city_legs
        ):
            if len(self.special_sheets) != 1:
                raise ValueError("multi_city supports exactly one return-leg configuration")
        return self


class RouteGroupResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    destination_label: str
    destinations: list[str]
    origins: list[str]
    nights: int
    days_ahead: int
    sheet_name_map: dict[str, str]
    special_sheets: list[SpecialSheetConfig]
    multi_city_legs: list[MultiCityLeg] | None = None
    is_active: bool
    market: str
    currency: str
    max_stops: int | None
    same_airline_only: bool
    max_leg_duration_minutes: int | None
    max_layover_minutes: int | None
    start_date: date | None
    end_date: date | None
    created_at: datetime
    updated_at: datetime
    trip_type: str


class PerOriginProgress(BaseModel):
    total: int
    collected: int


class DateStatusSummary(BaseModel):
    """Why an attempted date has no saved price yet.

    status values: "no_fare" (Kayak had flights but none passed the group's
    filters), "empty" (Kayak itself had no flights for the date), "error"
    (render/extract failed and the date will be retried until capped).
    """

    status: str
    attempts: int = 0


class ScrapeHealth(BaseModel):
    """Summary of recent scrape activity for a route group.

    status values: "ok", "never_scraped", "rate_limited", "quota_exhausted",
                   "auth_error", "parse_error", "provider_error", "stopped"
    """

    status: str
    last_attempt_at: datetime | None = None
    last_success_at: datetime | None = None
    last_error_message: str | None = None
    errors_last_hour: int = 0
    successes_last_hour: int = 0


class RouteGroupProgress(BaseModel):
    route_group_id: uuid.UUID
    name: str
    total_dates: int
    dates_with_data: int
    coverage_percent: float
    credits_used: float = 0.0
    last_scraped_at: datetime | None
    effective_end_date: date | None = None
    per_origin: dict[str, PerOriginProgress]
    scraped_dates: list[str] = Field(default_factory=list)
    # Outcome of attempted-but-uncollected dates (ISO date -> summary), so the
    # UI can distinguish "no valid fare" / "no flights" / "error" from "not
    # yet attempted". Collected dates are NOT listed here.
    date_statuses: dict[str, DateStatusSummary] = Field(default_factory=dict)
    health: ScrapeHealth = Field(default_factory=lambda: ScrapeHealth(status="never_scraped"))
