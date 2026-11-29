import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  CircleHelp,
  Minus,
  Plus,
} from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";

import { getErrorMessage } from "../api/client";
import { createRouteGroup, updateRouteGroup } from "../api/route-groups";
import { useToast } from "../context/ToastContext";
import type { MultiCityLegConfig, RouteGroup, RouteMarket, SpecialSheet, TripType } from "../types/route-group";
import { computeRunScope } from "../utils/runScope";
import { STOP_MODE_OPTIONS, stopModeToApi, stopModeToUi, type StopModeId } from "../utils/stopModes";
import { Button } from "./ui/Button";
import { Modal } from "./ui/Modal";
import { Select } from "./ui/Select";
import { TagInput } from "./ui/TagInput";
import { AirportInput } from "./ui/AirportInput";
import { Btn, Icon } from "./ds";

interface RouteGroupFormProps {
  open: boolean;
  onClose: () => void;
  initial?: RouteGroup | null;
}

type UiTripType = "roundtrip" | "multicity";

interface ManualLeg {
  from: string[];
  to: string[];
}

/** Editable extra leg (legs 2-4 of a multi-city itinerary). */
interface UiExtraLeg {
  origin: string;
  destination: string; // "" on the last leg = back to the group origin
  nights: string; // nights BETWEEN legs = exact day offset (min 1 = next day)
}

interface ManualState {
  tripType: UiTripType;
  groupName: string;
  outboundLabel: string;
  mainLeg: ManualLeg;
  returnLeg: ManualLeg;
  extraLegs: UiExtraLeg[];
  sameAirline: boolean;
  nights: string;
  days: string;
  market: RouteMarket;
  currency: string;
  startDate: string;
  endDate: string;
  stops: StopModeId;
  maxLayoverHours: string;
  maxLegDurationHours: string;
  isActive: boolean;
}

const CURRENCIES: { code: string; name: string }[] = [
  { code: "USD", name: "United States Dollar" },
  { code: "EUR", name: "Euro" },
  { code: "GBP", name: "British Pound Sterling" },
  { code: "CAD", name: "Canadian Dollar" },
  { code: "AUD", name: "Australian Dollar" },
  { code: "JPY", name: "Japanese Yen" },
  { code: "SGD", name: "Singapore Dollar" },
  { code: "AED", name: "UAE Dirham" },
  { code: "INR", name: "Indian Rupee" },
  { code: "CHF", name: "Swiss Franc" },
  { code: "SEK", name: "Swedish Krona" },
  { code: "NOK", name: "Norwegian Krone" },
  { code: "DKK", name: "Danish Krone" },
  { code: "MXN", name: "Mexican Peso" },
  { code: "NZD", name: "New Zealand Dollar" },
  { code: "BRL", name: "Brazilian Real" },
  { code: "ZAR", name: "South African Rand" },
];
const MARKET_DEFAULT_CURRENCY: Record<RouteMarket, string> = {
  us: "USD",
  ca: "CAD",
  uk: "GBP",
  in: "INR",
  au: "AUD",
  ie: "EUR",
  de: "EUR",
  fr: "EUR",
  es: "EUR",
  it: "EUR",
  nl: "EUR",
  ch: "CHF",
  se: "SEK",
  no: "NOK",
  dk: "DKK",
  fi: "EUR",
  jp: "JPY",
  sg: "SGD",
  ae: "AED",
  mx: "MXN",
  nz: "NZD",
  br: "BRL",
  za: "ZAR",
};
const MARKETS: Array<{ value: RouteMarket; label: string }> = [
  { value: "us", label: "US - United States" },
  { value: "ca", label: "CA - Canada" },
  { value: "uk", label: "UK - United Kingdom" },
  { value: "in", label: "IN - India" },
  { value: "au", label: "AU - Australia" },
  { value: "ie", label: "IE - Ireland" },
  { value: "de", label: "DE - Germany" },
  { value: "fr", label: "FR - France" },
  { value: "es", label: "ES - Spain" },
  { value: "it", label: "IT - Italy" },
  { value: "nl", label: "NL - Netherlands" },
  { value: "ch", label: "CH - Switzerland" },
  { value: "se", label: "SE - Sweden" },
  { value: "no", label: "NO - Norway" },
  { value: "dk", label: "DK - Denmark" },
  { value: "fi", label: "FI - Finland" },
  { value: "jp", label: "JP - Japan" },
  { value: "sg", label: "SG - Singapore" },
  { value: "ae", label: "AE - United Arab Emirates" },
  { value: "mx", label: "MX - Mexico" },
  { value: "nz", label: "NZ - New Zealand" },
  { value: "br", label: "BR - Brazil" },
  { value: "za", label: "ZA - South Africa" },
];

const TRIP_TYPES: Array<{
  id: UiTripType;
  label: string;
  description: string;
  icon: string;
}> = [
  { id: "roundtrip", label: "Round trip", description: "Out and back from the same origin airports.", icon: "swap" },
  { id: "multicity", label: "Multi-city", description: "Open-jaw: return from a different airport than you landed at.", icon: "layers" },
];
const MAX_LEG_DURATION_OPTIONS = [
  { label: "Any", value: "" },
  { label: "8h", value: "8" },
  { label: "12h", value: "12" },
  { label: "16h", value: "16" },
  { label: "24h", value: "24" },
  { label: "36h", value: "36" },
];
const MAX_LAYOVER_OPTIONS = [
  { label: "Any", value: "" },
  { label: "6h", value: "6" },
  { label: "8h", value: "8" },
  { label: "11h", value: "11" },
  { label: "16h", value: "16" },
];

function tripTypeToUi(type?: TripType | null): UiTripType {
  if (type === "multi_city") return "multicity";
  return "roundtrip";
}

function tripTypeToApi(type: UiTripType): TripType {
  if (type === "multicity") return "multi_city";
  return "round_trip";
}

function parsePositiveInt(value: string, fallback: number) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function toIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function todayIso(): string {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return toIsoDate(today);
}

function addDaysIso(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(year, (month ?? 1) - 1, day ?? 1);
  date.setDate(date.getDate() + days);
  return toIsoDate(date);
}

function inclusiveDayCount(startDate: string, endDate: string): number | null {
  if (!startDate || !endDate) return null;
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return null;
  }
  return Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
}

function normalizeCodes(values: string[]) {
  return values.map((item) => item.trim().toUpperCase()).filter(Boolean);
}

function deriveName(origins: string[], destinations: string[]) {
  return `${origins.join(", ")} to ${destinations.join(", ")}`;
}

interface RoutePayload {
  origins: string[];
  destinations: string[];
  nights: number;
  days_ahead: number;
  trip_type: TripType;
  market: string;
  currency: string;
  start_date: string;
  end_date: string;
  special_sheets: SpecialSheet[];
  multi_city_legs?: MultiCityLegConfig[] | null;
  same_airline_only: boolean;
  max_stops: number | null;
  max_leg_duration_minutes: number | null;
  max_layover_minutes: number | null;
}

/** Canonical signature of the multi-city leg chain so a legacy group
 *  (special_sheets + nights) and its new-style equivalent compare EQUAL. */
function chainSignature(
  legs: MultiCityLegConfig[] | null | undefined,
  specialSheets: SpecialSheet[] | undefined,
  nights: number,
  tripType: TripType,
): string {
  if (tripType !== "multi_city") return "";
  if (legs?.length) {
    return legs
      .map((l) => `${l.origin.toUpperCase()}>${(l.destination ?? "").toUpperCase()}@${l.nights_before}`)
      .join("|");
  }
  const sheet = specialSheets?.[0];
  if (!sheet) return "";
  return `${sheet.origin.toUpperCase()}>@${nights}`;
}

// Mirrors the backend's route-identity rule: changing any of these fields on an
// existing group CLEARS all its collected prices/results/logs server-side, so
// the user must be warned first. Returns human-readable labels of the changed
// fields (empty = safe edit).
function dataWipingChanges(initial: RouteGroup, payload: RoutePayload): string[] {
  const codes = (values: string[]) => values.map((v) => v.trim().toUpperCase()).join(",");
  const sheets = (list: SpecialSheet[]) =>
    (list ?? [])
      .map((s) => `${(s.origin ?? "").toUpperCase()}:${codes(s.destinations ?? [])}`)
      .join("|");

  const changes: string[] = [];
  if (codes(initial.origins) !== codes(payload.origins)) changes.push("Origins");
  if (codes(initial.destinations) !== codes(payload.destinations)) changes.push("Destinations");
  if (initial.nights !== payload.nights) changes.push("Nights");
  if (initial.trip_type !== payload.trip_type) changes.push("Trip type");
  if (initial.market !== payload.market) changes.push("Market");
  if (initial.currency !== payload.currency) changes.push("Currency");
  if (payload.trip_type === "multi_city") {
    const before = chainSignature(initial.multi_city_legs, initial.special_sheets, initial.nights, initial.trip_type);
    const after = chainSignature(payload.multi_city_legs, payload.special_sheets, payload.nights, payload.trip_type);
    if (before !== after) changes.push("Trip legs");
  } else if (sheets(initial.special_sheets) !== sheets(payload.special_sheets)) {
    changes.push("Return leg");
  }
  if (Boolean(initial.same_airline_only) !== payload.same_airline_only) changes.push("Same airline rule");
  if ((initial.max_stops ?? null) !== (payload.max_stops ?? null)) changes.push("Stops filter");
  if ((initial.max_layover_minutes ?? null) !== (payload.max_layover_minutes ?? null)) {
    changes.push("Max layover filter");
  }
  if ((initial.max_leg_duration_minutes ?? null) !== (payload.max_leg_duration_minutes ?? null)) {
    changes.push("Max leg duration filter");
  }
  return changes;
}

function buildInitialExtraLegs(initial?: RouteGroup | null): UiExtraLeg[] {
  if (initial?.multi_city_legs?.length) {
    return initial.multi_city_legs.map((leg) => ({
      origin: leg.origin,
      destination: leg.destination ?? "",
      nights: String(leg.nights_before),
    }));
  }
  const returnSheet = initial?.special_sheets?.[0];
  if (returnSheet) {
    // Legacy 2-leg group: leg nights use the configured stay length directly.
    return [{ origin: returnSheet.origin, destination: "", nights: String(initial?.nights ?? 10) }];
  }
  return [{ origin: "", destination: "", nights: "10" }];
}

function buildInitialManualState(initial?: RouteGroup | null): ManualState {
  const tripType = tripTypeToUi(initial?.trip_type);
  const returnSheet = initial?.special_sheets[0];

  return {
    tripType,
    groupName: initial?.name ?? "",
    outboundLabel: initial?.destination_label ?? "",
    mainLeg: {
      from: initial?.origins ?? [],
      to: initial?.destinations ?? [],
    },
    returnLeg: {
      from: returnSheet ? [returnSheet.origin] : [],
      to: returnSheet?.destinations ?? initial?.origins ?? [],
    },
    extraLegs: buildInitialExtraLegs(initial),
    sameAirline: initial?.same_airline_only ?? true,
    nights: String(initial?.nights ?? 10),
    days: String(initial?.days_ahead ?? 365),
    market: initial?.market ?? "us",
    currency: initial?.currency ?? "USD",
    startDate: initial?.start_date ?? "",
    endDate: initial?.end_date ?? "",
    stops: stopModeToUi(initial?.max_stops),
    maxLayoverHours: initial?.max_layover_minutes
      ? String(Math.round(initial.max_layover_minutes / 60))
      : "",
    maxLegDurationHours: initial?.max_leg_duration_minutes
      ? String(Math.round(initial.max_leg_duration_minutes / 60))
      : "",
    isActive: initial?.is_active ?? true,
  };
}

function FieldLabel({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="field__label">
      <span>{children}</span>
      {hint ? (
        <span title={hint} style={{ color: "var(--muted)", display: "flex" }}>
          <CircleHelp className="h-3.5 w-3.5" />
        </span>
      ) : null}
    </div>
  );
}

function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`ds-input ${props.className ?? ""}`}
    />
  );
}

function SelectInput(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <Select
      value={props.value as string}
      disabled={props.disabled}
      onChange={(event) => props.onChange?.(event as unknown as React.ChangeEvent<HTMLSelectElement>)}
      className={`h-[38px] rounded-[8px] border-[#DCE3EC] px-3 text-[13px] text-[#0F172A] focus:border-brand-500 ${props.className ?? ""}`}
    >
      {props.children}
    </Select>
  );
}

function StepperField({
  label,
  value,
  onChange,
  min = 1,
  max,
  suffix,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  const numeric = parsePositiveInt(value, min);
  const bounded = max ? Math.min(numeric, max) : numeric;

  return (
    <div className="field">
      <FieldLabel>{label}</FieldLabel>
      <div className="flex h-[38px] items-center overflow-hidden rounded-[8px] border border-[#DCE3EC] bg-white">
        <button
          type="button"
          onClick={() => onChange(String(Math.max(min, numeric - 1)))}
          className="flex h-full w-[38px] items-center justify-center text-[#64748B] transition hover:bg-slate-50"
        >
          <Minus className="h-[15px] w-[15px]" />
        </button>
        <div className="flex flex-1 items-center justify-center gap-1 border-x border-[#E7ECF3]">
          <input
            type="text"
            inputMode="numeric"
            value={value}
            onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
            onBlur={() => onChange(String(bounded))}
            className="w-[50px] border-0 bg-transparent text-center text-[14px] font-semibold text-[#0F172A] outline-none ring-0 focus:border-0 focus:outline-none focus:ring-0"
          />
          {suffix ? <span className="text-[12px] font-medium text-[#94A3B8]">{suffix}</span> : null}
        </div>
        <button
          type="button"
          onClick={() => onChange(String(max ? Math.min(max, numeric + 1) : numeric + 1))}
          className="flex h-full w-[38px] items-center justify-center text-[#64748B] transition hover:bg-slate-50"
        >
          <Plus className="h-[15px] w-[15px]" />
        </button>
      </div>
    </div>
  );
}

function TripTypeSelector({
  value,
  onChange,
}: {
  value: UiTripType;
  onChange: (value: UiTripType) => void;
}) {
  return (
    <div className="field">
      <span className="field__label">Trip type</span>
      <div className="triptype">
        {TRIP_TYPES.map((type) => {
          const active = value === type.id;
          return (
            <button
              key={type.id}
              type="button"
              title={type.description}
              onClick={() => onChange(type.id)}
              className={`triptype__card${active ? " is-active" : ""}`}
              style={{ padding: "10px 14px" }}
            >
              <span className="triptype__icon" style={{ width: 30, height: 30 }}>
                <Icon name={type.icon} size={15} />
              </span>
              <span className="triptype__title">{type.label}</span>
              <span className="triptype__check">
                <Icon name="check" size={13} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AirportField({
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  label: string;
  value: string[];
  onChange: (tags: string[]) => void;
  placeholder: string;
  hint: string;
}) {
  return (
    <div className="field">
      <FieldLabel hint={hint}>{label}</FieldLabel>
      <TagInput value={value} onChange={onChange} placeholder={placeholder} />
    </div>
  );
}

/** Redesigned section: an uppercase eyebrow label over a top border, content
 * stacked beneath (matches the .redesign create-group form). */
function FormSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="stack-4" style={{ paddingTop: 20, borderTop: "1px solid var(--border)" }}>
      <div className="eyebrow">{label}</div>
      {children}
    </section>
  );
}

// RoutePanel is the legacy name still used by the leg layout; keep it as a thin
// alias of FormSection so existing call sites render in the new design.
function RoutePanel({ title, children }: { title: string; children: ReactNode }) {
  return <FormSection label={title}>{children}</FormSection>;
}

function ConnectionSelector({
  value,
  onChange,
}: {
  value: StopModeId;
  onChange: (value: StopModeId) => void;
}) {
  return (
    <div className="field">
      <FieldLabel hint="Max stops per leg. Use an exact count to control which itineraries are collected.">
        Stops
      </FieldLabel>
      <div className="ds-row ds-wrap ds-gap-2">
        {STOP_MODE_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => onChange(option.id)}
            className={`choice${value === option.id ? " is-active" : ""}`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function SameAirlineToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label
      className="ds-row ds-gap-2"
      style={{ background: "var(--surface-soft)", border: "1px solid var(--border)", borderRadius: "var(--r-sm)", padding: "10px 14px", height: 38, cursor: "pointer" }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-[#c7d2e4] text-brand-600"
      />
      <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>Same airline only</span>
      <span
        title="Only itineraries flown by one airline on every leg qualify; the cheapest of those is saved. Off saves the cheapest itinerary regardless of airline mix. Changing this on an existing group clears its collected data."
        style={{ color: "var(--muted)", display: "flex", marginLeft: "auto" }}
      >
        <CircleHelp className="h-3.5 w-3.5" />
      </span>
    </label>
  );
}

function MaxLayoverSelector({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="field">
      <FieldLabel hint="Caps the halt/layover time at each stop. A halt longer than this is excluded as impractical. Applied by Kayak before results load.">
        Max layover
      </FieldLabel>
      <div className="ds-row ds-wrap ds-gap-2">
        {MAX_LAYOVER_OPTIONS.map((option) => (
          <button
            key={option.label}
            type="button"
            onClick={() => onChange(option.value)}
            className={`choice${value === option.value ? " is-active" : ""}`}
          >
            {option.label}
          </button>
        ))}
        <input
          type="text"
          inputMode="numeric"
          value={value}
          onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
          placeholder="Custom hours"
          className="ds-input"
          style={{ width: 130 }}
        />
      </div>
    </div>
  );
}

function MaxLegDurationSelector({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="field">
      <FieldLabel hint="Filters each flight leg independently. Round trips are not added together.">
        Max leg duration
      </FieldLabel>
      <div className="ds-row ds-wrap ds-gap-2">
        {MAX_LEG_DURATION_OPTIONS.map((option) => (
          <button
            key={option.label}
            type="button"
            onClick={() => onChange(option.value)}
            className={`choice${value === option.value ? " is-active" : ""}`}
          >
            {option.label}
          </button>
        ))}
        <input
          type="text"
          inputMode="numeric"
          value={value}
          onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
          placeholder="Custom hours"
          className="ds-input"
          style={{ width: 130 }}
        />
      </div>
    </div>
  );
}

export function RouteGroupForm({ open, onClose, initial }: RouteGroupFormProps) {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [state, setState] = useState<ManualState>(() => buildInitialManualState(initial));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [pendingWipe, setPendingWipe] = useState<{
    payload: Partial<RouteGroup> & RoutePayload;
    changes: string[];
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setState(buildInitialManualState(initial));
    setError("");
  }, [initial, open]);

  const isEditing = Boolean(initial);
  const normalizedOrigins = useMemo(() => normalizeCodes(state.mainLeg.from), [state.mainLeg.from]);
  const normalizedDestinations = useMemo(() => normalizeCodes(state.mainLeg.to), [state.mainLeg.to]);
  const effectiveStartDate = state.startDate || todayIso();
  const effectiveEndDate =
    state.endDate || addDaysIso(effectiveStartDate, parsePositiveInt(state.days, 365) - 1);
  const runScope = useMemo(
    () =>
      computeRunScope({
        tripType: state.tripType,
        originCount: normalizedOrigins.length,
        destinationCount: normalizedDestinations.length,
        legs:
          state.tripType === "multicity"
            ? state.extraLegs.map((leg) => ({ origin: leg.origin, destination: leg.destination }))
            : [],
        startDate: effectiveStartDate,
        endDate: effectiveEndDate,
      }),
    [
      state.tripType,
      normalizedOrigins.length,
      normalizedDestinations.length,
      state.extraLegs,
      effectiveStartDate,
      effectiveEndDate,
    ],
  );
  const horizonBeyondLimit = useMemo(() => {
    const maxReachable = addDaysIso(todayIso(), 325);
    return Boolean(effectiveEndDate && effectiveEndDate > maxReachable);
  }, [effectiveEndDate]);

  async function refreshQueries(groupId?: string) {
    await qc.invalidateQueries({ queryKey: ["route-groups"] });
    if (groupId) {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["route-group", groupId] }),
        qc.invalidateQueries({ queryKey: ["route-group-progress", groupId] }),
        qc.invalidateQueries({ queryKey: ["price-trend", groupId] }),
        qc.invalidateQueries({ queryKey: ["group-prices", groupId] }),
        qc.invalidateQueries({ queryKey: ["scrape-health-logs", groupId] }),
      ]);
    }
  }

  async function persist(payload: Partial<RouteGroup> & RoutePayload) {
    if (initial) {
      await updateRouteGroup(initial.id, payload);
      await refreshQueries(initial.id);
      showToast("Route group saved", "success");
    } else {
      const created = await createRouteGroup(payload);
      await refreshQueries(created.id);
      showToast(`Created: ${created.name}`, "success");
    }
    onClose();
  }

  async function confirmWipeAndSave() {
    if (!pendingWipe) return;
    setSaving(true);
    setError("");
    try {
      await persist(pendingWipe.payload);
      setPendingWipe(null);
    } catch (err) {
      setPendingWipe(null);
      setError(getErrorMessage(err, "Failed to save route group."));
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");

    try {
      const mainOrigins = normalizeCodes(state.mainLeg.from);
      const mainDestinations = normalizeCodes(state.mainLeg.to);

      if (!mainOrigins.length || !mainDestinations.length) {
        throw new Error("Add at least one origin and one destination in the outbound leg.");
      }

      const specialSheets: SpecialSheet[] = [];
      const resolvedDays = parsePositiveInt(state.days, 365);
      const resolvedStartDate = state.startDate || todayIso();
      const resolvedEndDate = state.endDate || addDaysIso(resolvedStartDate, resolvedDays - 1);
      const resolvedDayCount = inclusiveDayCount(resolvedStartDate, resolvedEndDate) ?? resolvedDays;
      const maxLegDurationHours = Number.parseInt(state.maxLegDurationHours, 10);
      const maxLegDurationMinutes =
        Number.isFinite(maxLegDurationHours) && maxLegDurationHours > 0
          ? Math.min(maxLegDurationHours, 48) * 60
          : null;
      const maxLayoverHours = Number.parseInt(state.maxLayoverHours, 10);
      const maxLayoverMinutes =
        Number.isFinite(maxLayoverHours) && maxLayoverHours > 0
          ? Math.min(maxLayoverHours, 48) * 60
          : null;

      let multiCityLegs: MultiCityLegConfig[] | undefined;
      let multiCityNights = parsePositiveInt(state.nights, 10);
      if (state.tripType === "multicity") {
        // A leg field may hold comma-joined ALTERNATIVE airports ("ASJ,SES");
        // normalize each code and keep the comma form (backend validates it).
        const normalizeLegCodes = (raw: string) =>
          raw
            .split(",")
            .map((part) => part.trim().toUpperCase())
            .filter(Boolean)
            .join(",");
        const cleanedLegs = state.extraLegs.map((leg, index) => ({
          origin: normalizeLegCodes(leg.origin),
          destination: normalizeLegCodes(leg.destination),
          nights_before: Math.max(1, Number.parseInt(leg.nights, 10) || 1),
          isLast: index === state.extraLegs.length - 1,
        }));
        if (cleanedLegs.some((leg) => !leg.origin)) {
          throw new Error("Every leg needs a departure airport.");
        }
        if (cleanedLegs.some((leg) => !leg.isLast && !leg.destination)) {
          throw new Error(
            "Only the last leg may leave its destination empty (= back to the origin).",
          );
        }

        // Total trip duration (sum of stays between legs) so Overview/Excel "Nights"
        // reflects the full trip length.
        multiCityNights = Math.max(
          1,
          cleanedLegs.reduce((sum, leg) => sum + leg.nights_before, 0),
        );

        const isLegacyShape =
          initial &&
          !initial.multi_city_legs?.length &&
          cleanedLegs.length === 1 &&
          !cleanedLegs[0].destination &&
          cleanedLegs[0].origin === (initial.special_sheets?.[0]?.origin ?? "").toUpperCase() &&
          cleanedLegs[0].nights_before === initial.nights;

        if (isLegacyShape) {
          // Unchanged legacy 2-leg group: keep the legacy shape so a no-op edit
          // doesn't convert the config (and trigger a data wipe).
          specialSheets.push({
            name: "Return Leg",
            origin: cleanedLegs[0].origin,
            destination_label: state.outboundLabel.trim() || mainOrigins.join("/"),
            destinations: mainOrigins,
            columns: 4,
          });
        } else {
          multiCityLegs = cleanedLegs.map(({ origin, destination, nights_before }) => ({
            origin,
            destination,
            nights_before,
          }));
        }
      }

      const payload = {
        name: state.groupName.trim() || deriveName(mainOrigins, mainDestinations),
        destination_label: state.outboundLabel.trim() || mainDestinations.join("/"),
        origins: mainOrigins,
        destinations: mainDestinations,
        nights: state.tripType === "multicity" ? multiCityNights : parsePositiveInt(state.nights, 10),
        days_ahead: resolvedDayCount,
        sheet_name_map: Object.fromEntries(mainOrigins.map((origin) => [origin, origin])),
        special_sheets: specialSheets,
        ...(multiCityLegs ? { multi_city_legs: multiCityLegs } : {}),
        market: state.market,
        currency: state.currency,
        max_stops: stopModeToApi(state.stops),
        same_airline_only: state.sameAirline,
        max_leg_duration_minutes: maxLegDurationMinutes,
        max_layover_minutes: maxLayoverMinutes,
        start_date: resolvedStartDate,
        end_date: resolvedEndDate,
        trip_type: tripTypeToApi(state.tripType),
        ...(isEditing ? { is_active: state.isActive } : {}),
      };

      if (initial) {
        const changes = dataWipingChanges(initial, payload);
        if (changes.length > 0) {
          // Route identity changed: the backend will clear all collected data
          // for this group. Hold the save until the user explicitly confirms.
          setPendingWipe({ payload, changes });
          return;
        }
      }

      await persist(payload);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to save route group."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEditing ? "Edit Route Group" : "Create Route Group"}
      eyebrow="Route Groups"
      size="xl"
      className="max-w-[720px] rounded-[16px] border-[#E7ECF3] shadow-[0_40px_120px_-70px_rgba(15,23,42,0.45)]"
      headerClassName="px-6 pb-4 pt-5"
      bodyClassName="px-6 pb-6 pt-5"
      titleClassName="text-[18px] font-bold text-[#0F172A]"
      closeButtonClassName="h-10 w-10 rounded-[8px] border-[#DCE3EC] text-[#64748B]"
    >
      <form onSubmit={handleSubmit} className="stack-5">
        {/* Basics */}
        <div className="stack-4">
          <div className="field">
            <FieldLabel hint="Auto-generated from the route if left blank.">Group name</FieldLabel>
            <TextInput
              value={state.groupName}
              onChange={(e) => setState((current) => ({ ...current, groupName: e.target.value }))}
              placeholder="e.g. UK -> Europe Sun"
            />
          </div>

          <TripTypeSelector
            value={state.tripType}
            onChange={(tripType) => setState((current) => ({ ...current, tripType }))}
          />
        </div>

        <div className="grid gap-5">
          <RoutePanel title="Outbound Leg">
            <AirportField
              label="From"
              value={state.mainLeg.from}
              onChange={(tags) => setState((current) => ({ ...current, mainLeg: { ...current.mainLeg, from: tags } }))}
              placeholder="Origin airport..."
              hint="Press Enter, comma, or pick a suggestion."
            />
            <AirportField
              label="To"
              value={state.mainLeg.to}
              onChange={(tags) => setState((current) => ({ ...current, mainLeg: { ...current.mainLeg, to: tags } }))}
              placeholder="Destination airport..."
              hint="Press Enter, comma, or pick a suggestion."
            />
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <FieldLabel>Destination Label</FieldLabel>
                <TextInput
                  value={state.outboundLabel}
                  onChange={(e) => setState((current) => ({ ...current, outboundLabel: e.target.value }))}
                  placeholder="e.g. London"
                />
              </div>
              {state.tripType === "multicity" ? (
                <div>
                  <FieldLabel>Nights</FieldLabel>
                  <TextInput
                    inputMode="numeric"
                    value={state.extraLegs[0]?.nights ?? ""}
                    onChange={(e) =>
                      setState((current) => ({
                        ...current,
                        extraLegs: current.extraLegs.map((l, i) =>
                          i === 0 ? { ...l, nights: e.target.value.replace(/\D/g, "") } : l,
                        ),
                      }))
                    }
                    placeholder="e.g. 9"
                  />
                </div>
              ) : (
                <StepperField
                  label="Nights"
                  value={state.nights}
                  onChange={(nights) => setState((current) => ({ ...current, nights }))}
                />
              )}
            </div>
          </RoutePanel>

          {state.tripType === "roundtrip" ? (
            <RoutePanel title="Return Leg">
              <div
                className="stack-3"
                style={{ borderRadius: "var(--r-md)", border: "1px solid var(--border)", background: "var(--surface-soft)", padding: 16 }}
              >
                <div className="grid gap-4 md:grid-cols-[1fr_auto_1fr] md:items-center">
                  <div style={{ borderRadius: "var(--r-sm)", border: "1px solid var(--border-strong)", background: "var(--surface)", padding: "12px 16px", fontSize: 14, color: "var(--text)" }}>
                    {normalizedDestinations.length ? normalizedDestinations.join(", ") : "Outbound destination"}
                  </div>
                  <div className="ds-row ds-center" style={{ color: "var(--muted)" }}>
                    <ArrowLeftRight className="h-4 w-4" />
                  </div>
                  <div style={{ borderRadius: "var(--r-sm)", border: "1px solid var(--border-strong)", background: "var(--surface)", padding: "12px 16px", fontSize: 14, color: "var(--text)" }}>
                    {normalizedOrigins.length ? normalizedOrigins.join(", ") : "Outbound origin"}
                  </div>
                </div>
                <p style={{ fontSize: 12, color: "var(--muted)" }}>Mirrors the outbound route automatically.</p>
              </div>
            </RoutePanel>
          ) : (
            <RoutePanel title={`Trip Legs (${state.extraLegs.length + 1} flights)`}>
              {state.extraLegs.map((leg, index) => {
                const isLast = index === state.extraLegs.length - 1;
                return (
                  <div
                    key={index}
                    className="stack-3"
                    style={{ borderRadius: "var(--r-md)", border: "1px solid var(--border)", background: "var(--surface-soft)", padding: 14 }}
                  >
                    <div className="ds-row ds-between">
                      <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-soft)" }}>
                        Leg {index + 2}
                      </span>
                      {state.extraLegs.length > 1 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setState((current) => ({
                              ...current,
                              extraLegs: current.extraLegs.filter((_, i) => i !== index),
                            }))
                          }
                          style={{ border: "none", background: "none", color: "var(--danger)", fontSize: 12, fontWeight: 500, cursor: "pointer" }}
                        >
                          Remove
                        </button>
                      ) : null}
                    </div>
                    <div className={`grid gap-3 ${isLast ? "md:grid-cols-2" : "md:grid-cols-3"}`}>
                      <div>
                        <FieldLabel>From</FieldLabel>
                        <AirportInput
                          value={leg.origin}
                          multi
                          onChange={(code) =>
                            setState((current) => ({
                              ...current,
                              extraLegs: current.extraLegs.map((l, i) =>
                                i === index ? { ...l, origin: code } : l,
                              ),
                            }))
                          }
                          placeholder="e.g. SAI or a city name"
                        />
                      </div>
                      <div>
                        <FieldLabel>{isLast ? "To (blank = home)" : "To"}</FieldLabel>
                        <AirportInput
                          value={leg.destination}
                          multi
                          allowEmpty={isLast}
                          onChange={(code) =>
                            setState((current) => ({
                              ...current,
                              extraLegs: current.extraLegs.map((l, i) =>
                                i === index ? { ...l, destination: code } : l,
                              ),
                            }))
                          }
                          placeholder={
                            isLast
                              ? normalizedOrigins.join(", ") || "back to origin"
                              : "e.g. YYC or a city name"
                          }
                        />
                      </div>
                      {/* Nights at THIS leg's destination = nights before the
                          NEXT leg departs (stored on the next extra leg). The
                          final leg flies home, so it shows no nights field. */}
                      {!isLast ? (
                        <div>
                          <FieldLabel>Nights</FieldLabel>
                          <TextInput
                            inputMode="numeric"
                            value={state.extraLegs[index + 1]?.nights ?? ""}
                            onChange={(e) =>
                              setState((current) => ({
                                ...current,
                                extraLegs: current.extraLegs.map((l, i) =>
                                  i === index + 1
                                    ? { ...l, nights: e.target.value.replace(/\D/g, "") }
                                    : l,
                                ),
                              }))
                            }
                            placeholder="e.g. 9"
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {state.extraLegs.length < 3 ? (
                <button
                  type="button"
                  onClick={() =>
                    setState((current) => ({
                      ...current,
                      extraLegs: [
                        ...current.extraLegs.slice(0, -1),
                        {
                          origin: "",
                          destination: current.extraLegs[current.extraLegs.length - 1]?.origin ?? "",
                          nights: "3",
                        },
                        ...current.extraLegs.slice(-1),
                      ],
                    }))
                  }
                  className="ds-row ds-gap-2"
                  style={{ borderRadius: "var(--r-md)", border: "1px dashed var(--border-strong)", padding: "10px 16px", fontSize: 13, fontWeight: 500, color: "var(--accent-600)", background: "transparent" }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add a leg ({state.extraLegs.length + 1}/4 flights)
                </button>
              ) : null}
            </RoutePanel>
          )}
        </div>

        <FormSection label="Schedule & market">
          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <FieldLabel hint="Start of the travel date range to search.">From</FieldLabel>
              <TextInput
                type="date"
                value={state.startDate}
                onChange={(e) =>
                  setState((current) => {
                    const startDate = e.target.value;
                    if (!startDate) {
                      return { ...current, startDate: "", endDate: "" };
                    }
                    const parsedDays = parsePositiveInt(current.days, 1);
                    const endDate = current.endDate && current.endDate >= startDate
                      ? current.endDate
                      : addDaysIso(startDate, parsedDays - 1);
                    const dayCount = inclusiveDayCount(startDate, endDate);
                    return {
                      ...current,
                      startDate,
                      endDate,
                      days: dayCount ? String(Math.min(dayCount, 730)) : current.days,
                    };
                  })
                }
              />
            </div>
            <div>
              <FieldLabel hint="End of the travel date range to search.">To</FieldLabel>
              <TextInput
                type="date"
                value={state.endDate}
                onChange={(e) =>
                  setState((current) => {
                    const endDate = e.target.value;
                    if (!endDate) {
                      return { ...current, endDate: "" };
                    }
                    const startDate = current.startDate || todayIso();
                    const dayCount = inclusiveDayCount(startDate, endDate);
                    return {
                      ...current,
                      startDate,
                      endDate,
                      days: dayCount ? String(Math.min(dayCount, 730)) : current.days,
                    };
                  })
                }
              />
            </div>
            <StepperField
              label="Booking Window"
              value={state.days}
              max={730}
              onChange={(days) =>
                setState((current) => {
                  const parsedDays = parsePositiveInt(days, 1);
                  const startDate = current.startDate || todayIso();
                  return {
                    ...current,
                    days,
                    startDate,
                    endDate: addDaysIso(startDate, Math.min(parsedDays, 730) - 1),
                  };
                })
              }
            />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <FieldLabel>Market</FieldLabel>
              <SelectInput
                value={state.market}
                onChange={(e) => {
                  const nextMarket = e.target.value as RouteMarket;
                  setState((current) => ({
                    ...current,
                    market: nextMarket,
                    currency: MARKET_DEFAULT_CURRENCY[nextMarket] ?? current.currency,
                  }));
                }}
              >
                {MARKETS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </SelectInput>
            </div>

            <div>
              <FieldLabel>Currency</FieldLabel>
              <SelectInput
                value={state.currency}
                onChange={(e) => setState((current) => ({ ...current, currency: e.target.value }))}
              >
                {CURRENCIES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.code} — {item.name}
                  </option>
                ))}
              </SelectInput>
            </div>
          </div>
        </FormSection>

        <FormSection label="Fare filters">
        <ConnectionSelector
          value={state.stops}
          onChange={(stops) => setState((current) => ({ ...current, stops }))}
        />

        <SameAirlineToggle
          checked={state.sameAirline}
          onChange={(sameAirline) => setState((current) => ({ ...current, sameAirline }))}
        />

        <MaxLayoverSelector
          value={state.maxLayoverHours}
          onChange={(maxLayoverHours) => setState((current) => ({ ...current, maxLayoverHours }))}
        />

        <MaxLegDurationSelector
          value={state.maxLegDurationHours}
          onChange={(maxLegDurationHours) => setState((current) => ({ ...current, maxLegDurationHours }))}
        />
        </FormSection>

        {isEditing ? (
          <label
            className="ds-row ds-gap-3"
            style={{ borderRadius: "var(--r-sm)", border: "1px solid var(--border)", background: "var(--surface-soft)", padding: "12px 16px", fontSize: 13, color: "var(--text-soft)" }}
          >
            <input
              type="checkbox"
              checked={state.isActive}
              onChange={(e) => setState((current) => ({ ...current, isActive: e.target.checked }))}
              className="h-4 w-4 rounded border-[#c7d2e4] text-brand-600"
            />
            Keep this route group active
          </label>
        ) : null}

        {runScope.exceedsCap ? (
          <div className="banner banner--danger" style={{ display: "block", fontSize: 13 }}>
            <b>Too many route combinations ({runScope.perDate}/day)</b>
            Multi-city combinations cannot exceed 40 per date. Reduce alternative airports before saving.
          </div>
        ) : runScope.total != null &&
          runScope.total > 0 &&
          runScope.estimatedCredits != null ? (
          <div
            className="ds-row ds-between ds-wrap ds-gap-2"
            style={{
              borderRadius: "var(--r-sm)",
              border: "1px solid var(--border)",
              background: "var(--surface-soft)",
              padding: "9px 14px",
              fontSize: 12,
              color: "var(--text-soft)",
            }}
          >
            <span>
              Estimated{" "}
              <strong style={{ color: "var(--ink)", fontWeight: 600 }}>
                ~{runScope.estimatedCredits.toLocaleString()} credits
              </strong>
              {" · "}
              {runScope.total.toLocaleString()} search{runScope.total === 1 ? "" : "es"}
            </span>
            {horizonBeyondLimit ? (
              <span style={{ color: "var(--muted)" }}>
                Dates &gt;325d ahead wait until in range
              </span>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div className="banner banner--danger" style={{ display: "block" }}>
            {error}
          </div>
        ) : null}

        <div
          className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
          style={{ borderTop: "1px solid var(--border)", paddingTop: 16 }}
        >
          {state.tripType === "multicity" ? (
            <span />
          ) : (
            <p style={{ fontSize: 12, color: "var(--muted)" }}>
              Cheapest valid same-airline fare is saved per date.
            </p>
          )}
          <div className="flex gap-2 self-end">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              className="h-9 rounded-[8px] px-4 text-[13px]"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={saving}
              className="h-9 rounded-[8px] px-4 text-[13px] font-semibold"
            >
              <Plus className="h-[15px] w-[15px]" />
              {isEditing ? "Save changes" : "Create group"}
            </Button>
          </div>
        </div>

        {pendingWipe ? (
          <div className="fixed inset-0 z-[60] flex items-center justify-center" style={{ background: "rgba(15,23,42,0.4)" }}>
            <div className="mx-4 w-full max-w-md" style={{ borderRadius: "var(--r-lg)", background: "var(--surface)", padding: 24, boxShadow: "var(--shadow-pop)" }}>
              <h3 style={{ fontSize: 16, fontWeight: 600, color: "var(--ink)" }}>
                This edit clears collected data
              </h3>
              <p style={{ marginTop: 8, fontSize: 14, color: "var(--text-soft)" }}>
                You changed:{" "}
                <span style={{ fontWeight: 500, color: "var(--text)" }}>{pendingWipe.changes.join(", ")}</span>.
              </p>
              <p style={{ marginTop: 8, fontSize: 14, color: "var(--text-soft)" }}>
                Changing the route definition deletes <span style={{ fontWeight: 500 }}>all</span>{" "}
                prices, results and scrape history already collected for this group. Collection
                starts over from scratch on the next scrape.
              </p>
              <div className="ds-row ds-gap-2" style={{ marginTop: 20, justifyContent: "flex-end" }}>
                <Button type="button" variant="secondary" onClick={() => setPendingWipe(null)}>
                  Go back
                </Button>
                <Btn variant="danger" onClick={confirmWipeAndSave} disabled={saving} loading={saving}>
                  {saving ? "Saving…" : "Clear data & save"}
                </Btn>
              </div>
            </div>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
