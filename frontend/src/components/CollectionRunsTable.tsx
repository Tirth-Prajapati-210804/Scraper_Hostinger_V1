import {
  AlertTriangle,
  History,
  Square,
} from "lucide-react";
import { useState } from "react";

// Pill-style status badge per run status.
const STATUS_STYLES: Record<string, { label: string; cls: string }> = {
  completed: { label: "Completed", cls: "bg-emerald-50 text-emerald-700" },
  partial: { label: "Partial", cls: "bg-amber-50 text-amber-700" },
  stopped: { label: "Stopped", cls: "bg-slate-100 text-slate-600" },
  failed: { label: "Failed", cls: "bg-red-50 text-red-600" },
  running: { label: "Running", cls: "bg-brand-50 text-brand-700" },
};

function StatusPill({ status }: { status: string }) {
  const s = STATUS_STYLES[status] ?? { label: status, cls: "bg-slate-100 text-slate-600" };
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-[3px] text-xs font-medium ${s.cls}`}>
      {status === "running" ? <span className="h-[5px] w-[5px] animate-pulse rounded-full bg-brand-500" /> : null}
      {s.label}
    </span>
  );
}
import type { CollectionRun } from "../types/price";
import { formatRunError, getVisibleRunErrors } from "../utils/errors";
import { formatRelativeTime } from "../utils/format";
import { Skeleton } from "./ui/Skeleton";

function formatDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return "-";
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  const totalSec = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

interface CollectionRunsTableProps {
  runs: CollectionRun[];
  isLoading: boolean;
  onStop?: () => void;
  stopping?: boolean;
}

export function CollectionRunsTable({
  runs,
  isLoading,
  onStop,
  stopping,
}: CollectionRunsTableProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (isLoading) {
    return <Skeleton className="h-48 rounded-xl" />;
  }

  if (!runs.length) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-slate-400">
        <History className="h-8 w-8 text-slate-300" />
        <p className="text-sm font-medium">No collection runs yet</p>
        <p className="text-xs">Trigger a collection from the dashboard to get started.</p>
      </div>
    );
  }

  const hasRunning = runs.some((run) => run.status === "running");

  return (
    <div className="overflow-hidden rounded-[12px] border border-[var(--border)]">
      <div className="overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>Started</th>
              <th>Duration</th>
              <th>Status</th>
              <th style={{ textAlign: "right" }}>Successful</th>
              <th style={{ textAlign: "right" }}>Credits</th>
              <th style={{ textAlign: "right" }}>Missing / Errors</th>
              {hasRunning && onStop ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => {
              const visibleErrors = run.status === "running" ? [] : getVisibleRunErrors(run.errors);
              const hasErrorDetail = visibleErrors.length > 0;
              const failed = run.routes_failed || (hasErrorDetail ? visibleErrors.length : 0);
              const expanded = expandedId === run.id;
              return (
                <tr key={run.id} className="align-top">
                  <td>{formatRelativeTime(run.started_at)}</td>
                  <td>{formatDuration(run.started_at, run.finished_at)}</td>
                  <td>
                    <StatusPill status={run.status} />
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <span className="font-semibold text-emerald-700">
                      {run.routes_success.toLocaleString()}
                    </span>
                    <span className="text-[var(--muted)]"> / {run.routes_total.toLocaleString()}</span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <span className="mono text-xs text-[var(--text-soft)]">
                      {Math.round(run.credits_used ?? 0).toLocaleString()} cr
                    </span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {failed > 0 || hasErrorDetail ? (
                      <div className="inline-flex flex-col items-end">
                        <button
                          onClick={() => setExpandedId(expanded ? null : run.id)}
                          aria-expanded={expanded}
                          disabled={!hasErrorDetail}
                          className={`inline-flex items-center gap-1 font-semibold text-red-600 ${
                            hasErrorDetail ? "hover:text-red-800" : "cursor-default"
                          }`}
                        >
                          {hasErrorDetail ? <AlertTriangle className="h-3.5 w-3.5" /> : null}
                          {failed.toLocaleString()}
                        </button>
                        {expanded && hasErrorDetail ? (
                          <ul className="mt-1 space-y-0.5 text-right">
                            {visibleErrors.map((error, errorIndex) => {
                              const { label, detail } = formatRunError(error);
                              return (
                                <li
                                  key={errorIndex}
                                  title={detail}
                                  className="text-xs font-normal text-red-700"
                                >
                                  {label}
                                </li>
                              );
                            })}
                          </ul>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-[var(--muted)]">0</span>
                    )}
                  </td>
                  {hasRunning && onStop ? (
                    <td style={{ textAlign: "right" }}>
                      {run.status === "running" ? (
                        <button
                          onClick={onStop}
                          disabled={stopping}
                          className="btn btn--danger btn--sm"
                        >
                          <Square className="h-3 w-3" />
                          {stopping ? "Stopping..." : "Stop"}
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
