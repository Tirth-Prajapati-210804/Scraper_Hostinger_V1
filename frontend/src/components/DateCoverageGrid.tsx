import { useMemo } from "react";

import type { DateStatusSummary, RouteGroupProgress } from "../types/route-group";
import { formatDisplayDate, formatFreshnessLabel, formatNumber } from "../utils/format";

interface DateCoverageGridProps {
  progress: RouteGroupProgress;
  /** The group's configured travel window (ISO dates). When provided, the grid
   *  spans the FULL window so leading/trailing uncollected dates still show
   *  (as "Not attempted" / "Error") instead of the grid silently starting at
   *  the first date that happens to have data. */
  windowStart?: string | null;
  windowEnd?: string | null;
  /** Effective horizon-capped end date returned by backend progress, used when
   *  displaying the window so unreachable dates beyond SCRAPE_MAX_DAYS_AHEAD
   *  are not painted as missing gaps. */
  effectiveEndDate?: string | null;
  /** Trigger a targeted single-date scrape for an uncollected tile. */
  onRetryDate?: (iso: string) => void;
  retryingDate?: string | null;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function toIso(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

type CellKind = "collected" | "no_fare" | "empty" | "error" | "pending";

const CELL_STYLE: Record<CellKind, string> = {
  collected: "bg-brand-500 hover:bg-brand-600",
  no_fare: "bg-amber-400 hover:bg-amber-500",
  empty: "bg-slate-400 hover:bg-slate-500",
  error: "bg-red-400 hover:bg-red-500",
  pending: "bg-slate-200 hover:bg-slate-300",
};

const CELL_LABEL: Record<CellKind, string> = {
  collected: "Collected",
  no_fare: "No valid fare (filters excluded all options)",
  empty: "No flights on Kayak",
  error: "Scrape error — retried until capped",
  pending: "Not yet attempted",
};

function cellKindFor(
  iso: string,
  scrapedSet: Set<string>,
  statuses: Record<string, DateStatusSummary>,
): CellKind {
  if (scrapedSet.has(iso)) return "collected";
  const summary = statuses[iso];
  if (!summary) return "pending";
  if (summary.status === "no_fare" || summary.status === "empty" || summary.status === "error") {
    return summary.status;
  }
  return "pending";
}

function cellTitle(
  iso: string,
  kind: CellKind,
  statuses: Record<string, DateStatusSummary>,
  clickable?: boolean,
): string {
  const base = `${formatDisplayDate(iso)} — ${CELL_LABEL[kind]}`;
  const attempts = statuses[iso]?.attempts ?? 0;
  const suffix = clickable ? " · Click to retry this date" : "";
  if (kind !== "collected" && kind !== "pending" && attempts > 0) {
    return `${base} (tried ${attempts}×)${suffix}`;
  }
  return `${base}${suffix}`;
}

interface MonthGroup {
  label: string;
  days: { iso: string; kind: CellKind; isToday: boolean; day: number }[];
}

// Cells with these statuses use a dark fill, so the day number must be white to
// stay readable; the lighter fills keep a dark number.
const DARK_FILL: Record<CellKind, boolean> = {
  collected: true,
  no_fare: false,
  empty: true,
  error: true,
  pending: false,
};

export function DateCoverageGrid({
  progress,
  windowStart,
  windowEnd,
  effectiveEndDate,
  onRetryDate,
  retryingDate,
}: DateCoverageGridProps) {
  const scrapedSet = useMemo(() => new Set(progress.scraped_dates), [progress.scraped_dates]);
  const dateStatuses = useMemo(() => progress.date_statuses ?? {}, [progress.date_statuses]);
  const resolvedWindowEnd = effectiveEndDate ?? progress.effective_end_date ?? windowEnd;

  const today = useMemo(() => {
    const value = new Date();
    value.setHours(0, 0, 0, 0);
    return value;
  }, []);

  // The earliest date we know about: configured window start if available, else
  // the first date that has any data/status. Anchoring on the window means
  // leading uncollected dates still render (instead of the grid starting late).
  const startDate = useMemo(() => {
    if (windowStart) {
      return new Date(`${windowStart}T00:00:00`);
    }
    const known = [...progress.scraped_dates, ...Object.keys(dateStatuses)].sort();
    if (known.length > 0) {
      return new Date(`${known[0]}T00:00:00`);
    }
    return today;
  }, [windowStart, progress.scraped_dates, dateStatuses, today]);

  const originCount = Object.keys(progress.per_origin).length || 1;
  const daySpan = useMemo(() => {
    // Span from the start date through the effective/configured window end (inclusive)
    // when known, so the whole reachable travel window is drawn.
    if (resolvedWindowEnd) {
      const end = new Date(`${resolvedWindowEnd}T00:00:00`);
      const diff = Math.round((end.getTime() - startDate.getTime()) / 86_400_000) + 1;
      return Math.max(diff, 1);
    }
    const known = [...progress.scraped_dates, ...Object.keys(dateStatuses)].sort();
    if (known.length >= 2) {
      const last = new Date(`${known[known.length - 1]}T00:00:00`);
      const diff = Math.round((last.getTime() - startDate.getTime()) / 86_400_000) + 1;
      return Math.max(diff, 1);
    }
    const approx = originCount > 0 ? Math.round(progress.total_dates / originCount) : 90;
    return Math.max(approx, 1);
  }, [resolvedWindowEnd, startDate, originCount, progress.scraped_dates, dateStatuses, progress.total_dates]);

  const months = useMemo<MonthGroup[]>(() => {
    const groups: MonthGroup[] = [];
    let current = new Date(startDate);

    for (let i = 0; i < daySpan; i++) {
      const iso = toIso(current);
      const monthKey = current.toLocaleDateString("en-US", { month: "short", year: "numeric" });
      const isToday = iso === toIso(today);
      let group = groups.find((entry) => entry.label === monthKey);
      if (!group) {
        group = { label: monthKey, days: [] };
        groups.push(group);
      }
      group.days.push({ iso, kind: cellKindFor(iso, scrapedSet, dateStatuses), isToday, day: current.getDate() });
      current = addDays(current, 1);
    }

    return groups;
  }, [dateStatuses, daySpan, scrapedSet, startDate, today]);

  if (progress.scraped_dates.length === 0 && Object.keys(dateStatuses).length === 0) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between text-sm">
          <span className="text-slate-500">
            0 / {formatNumber(progress.total_dates)} dates collected
          </span>
          <span className="font-semibold text-slate-400">0.0%</span>
        </div>
        <div className="rounded-lg border border-dashed border-slate-200 py-10 text-center">
          <p className="text-sm text-slate-400">No dates scraped yet.</p>
          <p className="mt-1 text-xs text-slate-300">Trigger a collection to start.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-medium text-slate-700">
              {formatNumber(Math.min(progress.dates_with_data, progress.total_dates))}{" "}
              <span className="font-normal text-slate-500">
                / {formatNumber(progress.total_dates)} dates collected
              </span>
            </span>
            <span className="font-semibold text-brand-600">
              {Math.min(progress.coverage_percent, 100).toFixed(1)}%
            </span>
          </div>
          <p className="text-xs text-slate-500">{formatFreshnessLabel(progress.last_scraped_at)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
          <span className="flex items-center gap-1">
            <span className="inline-block h-3 w-3 rounded-sm bg-brand-500" />
            Collected
          </span>
          <span className="flex items-center gap-1" title={CELL_LABEL.no_fare}>
            <span className="inline-block h-3 w-3 rounded-sm bg-amber-400" />
            No valid fare
          </span>
          <span className="flex items-center gap-1" title={CELL_LABEL.empty}>
            <span className="inline-block h-3 w-3 rounded-sm bg-slate-400" />
            No flights
          </span>
          <span className="flex items-center gap-1" title={CELL_LABEL.error}>
            <span className="inline-block h-3 w-3 rounded-sm bg-red-400" />
            Error
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-3 w-3 rounded-sm bg-slate-200" />
            Not attempted
          </span>
        </div>
      </div>

      <div className="space-y-4">
        {months.map((month) => (
          <div key={month.label}>
            <p className="mb-1.5 text-xs font-medium text-slate-500">{month.label}</p>
            <div className="flex flex-wrap gap-1">
              {month.days.map(({ iso, kind, isToday, day }) => {
                const canRetry = Boolean(onRetryDate) && kind !== "collected";
                const isRetrying = retryingDate === iso;
                const sharedClass = [
                  "flex h-6 w-6 items-center justify-center rounded-[5px] text-[10px] font-semibold tabular-nums transition-colors",
                  CELL_STYLE[kind],
                  DARK_FILL[kind] ? "text-white" : "text-slate-700",
                  isToday ? "ring-2 ring-amber-400 ring-offset-1" : "",
                  canRetry ? "cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-500" : "",
                  isRetrying ? "animate-pulse ring-2 ring-brand-500 ring-offset-1" : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return canRetry ? (
                  <button
                    key={iso}
                    type="button"
                    disabled={Boolean(retryingDate)}
                    onClick={() => onRetryDate?.(iso)}
                    title={cellTitle(iso, kind, dateStatuses, true)}
                    aria-label={cellTitle(iso, kind, dateStatuses, true)}
                    className={sharedClass}
                  >
                    {day}
                  </button>
                ) : (
                  <div
                    key={iso}
                    title={cellTitle(iso, kind, dateStatuses, false)}
                    className={sharedClass}
                  >
                    {day}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {Object.keys(progress.per_origin).length > 0 ? (
        <div className="border-t border-slate-100 pt-4">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-400">
            Per Origin
          </p>
          <div className="space-y-2">
            {Object.entries(progress.per_origin).map(([origin, data]) => {
              const pct = data.total > 0 ? Math.round((data.collected / data.total) * 100) : 0;
              return (
                <div key={origin} className="flex items-center gap-3">
                  <span className="w-10 font-mono text-xs font-medium text-slate-700">
                    {origin}
                  </span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="h-full rounded-full bg-brand-500 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="w-24 text-right text-xs text-slate-500">
                    {formatNumber(data.collected)}/{formatNumber(data.total)}
                  </span>
                  <span className="w-9 text-right text-xs font-medium text-slate-600">
                    {pct}%
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
