import {
  AlertCircle,
  Ban,
  CheckCircle2,
  FileSearch,
  KeyRound,
  MinusCircle,
  Square,
  XCircle,
} from "lucide-react";

import type { ScrapeLogEntry } from "../types/price";
import { formatScrapeError } from "../utils/errors";
import { formatDisplayDate, formatRelativeTime } from "../utils/format";
import { Skeleton } from "./ui/Skeleton";

interface ScrapeLogsTableProps {
  logs: ScrapeLogEntry[];
  isLoading: boolean;
}

function formatLogPrice(price: number, currency?: string | null): string {
  const code = (currency ?? "").trim().toUpperCase();
  const rounded = Math.round(price);
  if (!code) return rounded.toLocaleString();
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
      maximumFractionDigits: 0,
    }).format(rounded);
  } catch {
    return `${rounded.toLocaleString()} ${code}`;
  }
}

export function ScrapeLogsTable({
  logs,
  isLoading,
}: ScrapeLogsTableProps) {
  if (isLoading) {
    return <Skeleton className="h-72 rounded-xl" />;
  }

  if (!logs.length) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-[12px] border border-dashed border-[var(--border-strong)] py-10 text-center">
        <FileSearch className="h-8 w-8 text-[var(--faint)]" />
        <p className="text-sm font-semibold text-[var(--text)]">No scrape logs found</p>
        <p className="text-xs text-[var(--muted)]">Logs appear after a collection run.</p>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-[12px] border border-[var(--border)]">
      <div className="w-full max-w-full overflow-x-auto overscroll-x-contain">
        <table className="tbl">
          <thead>
            <tr>
              <Th>Time</Th>
              <Th>Route</Th>
              <Th>Search Date</Th>
              <Th>Status</Th>
              <Th align="right">Price</Th>
              <Th align="right">Credits</Th>
              <Th align="right">Time Taken</Th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr
                key={log.id}
                className="transition-colors hover:bg-[var(--surface-soft)]"
                title={log.error_message ?? undefined}
              >
                <Td muted>{formatRelativeTime(log.created_at)}</Td>
                <Td>
                  <span className="codetag">
                    {log.origin} -&gt; {log.destination}
                  </span>
                </Td>
                <Td className="whitespace-nowrap">
                  {formatDisplayDate(log.depart_date)}
                </Td>
                <Td>
                  <StatusBadge log={log} />
                </Td>
                <Td align="right">
                  {log.cheapest_price != null ? (
                    <span className="font-semibold text-[var(--ink)]">
                      {formatLogPrice(
                        log.cheapest_price,
                        log.requested_currency ?? log.detected_currency,
                      )}
                    </span>
                  ) : (
                    <span className="text-[var(--muted)]">-</span>
                  )}
                </Td>
                <Td align="right">
                  {log.credits_used != null ? (
                    <span className="mono text-xs text-[var(--text-soft)]">
                      {log.credits_used} cr
                    </span>
                  ) : (
                    <span className="text-[var(--muted)]">-</span>
                  )}
                </Td>
                <Td align="right">
                  <DurationCell ms={log.duration_ms} />
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Th({
  children,
  align = "left",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <th
      className={`px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 ${
        align === "right" ? "text-right" : "text-left"
      }`}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  muted,
  align = "left",
  className = "",
}: {
  children: React.ReactNode;
  muted?: boolean;
  align?: "left" | "right";
  className?: string;
}) {
  return (
    <td
      className={`px-4 py-3 ${muted ? "text-slate-500" : ""} ${
        align === "right" ? "text-right" : "text-left"
      } ${className}`}
    >
      {children}
    </td>
  );
}

function StatusBadge({
  log,
}: {
  log: ScrapeLogEntry;
}) {
  const { status, result_reason } = log;
  if (status === "success") {
    return (
      <Badge
        icon={<CheckCircle2 className="h-3.5 w-3.5" />}
        text="Success"
        cls="bg-emerald-50 text-emerald-700"
      />
    );
  }

  if (status === "no_results") {
    const text =
      result_reason === "filtered_out"
        ? "Filtered out"
        : result_reason === "market_mismatch"
          ? "Market mismatch"
          : result_reason === "extract_failed"
            ? "Extract failed"
            : "No fare on page";
    const details = [];
    if (log.filtered_by_stop_count > 0) details.push(`${log.filtered_by_stop_count} stop`);
    if (log.filtered_by_same_airline > 0) details.push(`${log.filtered_by_same_airline} airline`);
    if (log.filtered_by_duration > 0) details.push(`${log.filtered_by_duration} duration`);
    return (
      <div className="space-y-1">
        <Badge
          icon={<MinusCircle className="h-3.5 w-3.5" />}
          text={text}
          cls="bg-amber-50 text-amber-700"
        />
        <div className="text-[11px] text-slate-500">
          {log.eligible_offers_found > 0
            ? `${log.eligible_offers_found} eligible`
            : `${log.raw_offers_found} raw`}
          {details.length ? ` | filtered ${details.join(" | ")}` : ""}
        </div>
      </div>
    );
  }

  if (status === "rate_limited") {
    return <ErrorStatusBadge log={log} icon={<AlertCircle className="h-3.5 w-3.5" />} text="Slowing Down" cls="bg-orange-50 text-orange-700" />;
  }

  if (status === "quota_exhausted") {
    return <ErrorStatusBadge log={log} icon={<Ban className="h-3.5 w-3.5" />} text="Out of Credits" cls="bg-amber-50 text-amber-700" />;
  }

  if (status === "auth_error") {
    return <ErrorStatusBadge log={log} icon={<KeyRound className="h-3.5 w-3.5" />} text="API Key Error" cls="bg-rose-50 text-rose-700" />;
  }

  if (status === "parse_error") {
    return <ErrorStatusBadge log={log} icon={<AlertCircle className="h-3.5 w-3.5" />} text="Unreadable Data" cls="bg-orange-50 text-orange-700" />;
  }

  if (status === "provider_error") {
    return <ErrorStatusBadge log={log} icon={<XCircle className="h-3.5 w-3.5" />} text="Connection Issue" cls="bg-red-50 text-red-700" />;
  }

  if (status === "stopped") {
    return (
      <Badge
        icon={<Square className="h-3.5 w-3.5" />}
        text="Stopped"
        cls="bg-slate-100 text-slate-700"
      />
    );
  }

  return <ErrorStatusBadge log={log} icon={<XCircle className="h-3.5 w-3.5" />} text="Error" cls="bg-red-50 text-red-700" />;
}

function ErrorStatusBadge({
  log,
  icon,
  text,
  cls,
}: {
  log: ScrapeLogEntry;
  icon: React.ReactNode;
  text: string;
  cls: string;
}) {
  const friendly = formatScrapeError(log.error_message);
  return (
    <div className="space-y-1">
      <Badge icon={icon} text={text} cls={cls} />
      {friendly ? <div className="max-w-[280px] text-[11px] leading-snug text-slate-500">{friendly}</div> : null}
    </div>
  );
}

function Badge({
  icon,
  text,
  cls,
}: {
  icon: React.ReactNode;
  text: string;
  cls: string;
}) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium ${cls}`}>
      {icon}
      {text}
    </span>
  );
}

function DurationCell({ ms }: { ms: number | null }) {
  if (ms == null) {
    return <span className="text-[var(--muted)]">-</span>;
  }

  const cls =
    ms < 60_000
      ? "text-emerald-600"
      : ms < 90_000
        ? "text-amber-600"
        : "text-red-600";

  const seconds = ms / 1000;
  const label = seconds < 60 ? `${seconds.toFixed(seconds < 10 ? 1 : 0)}s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;

  return <span className={`font-medium ${cls}`}>{label}</span>;
}
