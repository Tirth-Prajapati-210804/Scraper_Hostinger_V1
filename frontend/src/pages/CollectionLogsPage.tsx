import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useMemo, useState } from "react";

import {
  fetchCollectionRuns,
  fetchScrapeLogs,
  getCollectionStatus,
  stopCollection,
} from "../api/collection";
import { listRouteGroups } from "../api/route-groups";
import { CollectionRunsTable } from "../components/CollectionRunsTable";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ScrapeLogsTable } from "../components/ScrapeLogsTable";
import {
  Banner,
  Btn,
  Card,
  Icon,
  PageHeader,
  SectionHead,
  StatusChip,
} from "../components/ds";
import { Select } from "../components/ui/Select";
import { useToast } from "../context/ToastContext";
import type { ScrapeLogEntry } from "../types/price";
import { formatRunError, getVisibleRunErrors } from "../utils/errors";
import { usePageTitle } from "../utils/usePageTitle";

export function CollectionLogsPage() {
  usePageTitle("Collection Logs");

  const qc = useQueryClient();
  const { showToast } = useToast();

  const [filterGroupId, setFilterGroupId] = useState("");
  const [filterProvider, setFilterProvider] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [visibleRuns, setVisibleRuns] = useState(5);
  const [visibleLogs, setVisibleLogs] = useState(25);

  const groupsQuery = useQuery({
    queryKey: ["route-groups"],
    queryFn: listRouteGroups,
  });

  const statusQuery = useQuery({
    queryKey: ["collection-status"],
    queryFn: getCollectionStatus,
    refetchInterval: (query) => (query.state.data?.is_collecting ? 3_000 : 15_000),
  });

  const runsQuery = useQuery({
    queryKey: ["collection-runs"],
    queryFn: () => fetchCollectionRuns(100),
    refetchInterval: statusQuery.data?.is_collecting ? 5_000 : 30_000,
  });

  const logsQuery = useQuery({
    queryKey: ["scrape-logs", filterGroupId],
    queryFn: () =>
      fetchScrapeLogs({
        route_group_id: filterGroupId || undefined,
        limit: 100,
      }),
    refetchInterval: 30_000,
  });

  const stopMut = useMutation({
    mutationFn: stopCollection,
    onSuccess: (data) => {
      if (data.status === "stop_requested") {
        showToast("Stop signal sent.", "success");
      } else {
        showToast("No collection is running", "info");
      }

      qc.invalidateQueries({ queryKey: ["collection-status"] });
      qc.invalidateQueries({ queryKey: ["collection-runs"] });
    },
    onError: () => showToast("Failed to stop collection", "error"),
  });

  const filteredLogs = useMemo<ScrapeLogEntry[]>(() => {
    let logs = logsQuery.data ?? [];

    if (filterProvider) {
      logs = logs.filter((log) => log.provider === filterProvider);
    }

    if (filterStatus) {
      logs = logs.filter((log) => log.status === filterStatus || log.result_reason === filterStatus);
    }

    return logs;
  }, [filterProvider, filterStatus, logsQuery.data]);

  const providers = useMemo(() => {
    const set = new Set((logsQuery.data ?? []).map((log) => log.provider));
    return [...set].sort();
  }, [logsQuery.data]);

  const isCollecting = statusQuery.data?.is_collecting ?? false;
  const last = runsQuery.data?.[0];
  const lastIsPartial = last?.status === "partial";
  const lastVisibleErrors = useMemo(
    () => (last?.status === "running" ? [] : getVisibleRunErrors(last?.errors)),
    [last?.status, last?.errors],
  );

  // Hide "did nothing" runs: a scheduler tick with no active groups / nothing to
  // scrape produces a 0/0 run with no errors -- noise.
  const meaningfulRuns = useMemo(
    () =>
      (runsQuery.data ?? []).filter(
        (run) =>
          run.routes_total > 0 ||
          getVisibleRunErrors(run.errors).length > 0 ||
          run.status === "running",
      ),
    [runsQuery.data],
  );
  const visibleRunRows = meaningfulRuns.slice(0, visibleRuns);
  const visibleLogRows = filteredLogs.slice(0, visibleLogs);

  return (
    <ErrorBoundary>
      <div className="stack-6">
        <PageHeader
          eyebrow="Operations"
          title="Collection Logs"
          subtitle="Review collection runs, credit consumption, failures, and scrape activity."
        >
          {isCollecting ? (
            <>
              <StatusChip tone="info" dot>
                Running
              </StatusChip>
              <Btn
                variant="danger"
                size="sm"
                icon="square"
                onClick={() => stopMut.mutate()}
                loading={stopMut.isPending}
              >
                Stop
              </Btn>
            </>
          ) : (
            <StatusChip tone="ok" dot>
              Idle
            </StatusChip>
          )}
        </PageHeader>

        {statusQuery.isError ? (
          <Banner tone="danger" title="Status unavailable">
            Failed to load collection status.
          </Banner>
        ) : null}

        {runsQuery.isError ? (
          <Banner tone="danger" title="Runs unavailable">
            Failed to load collection runs.
          </Banner>
        ) : null}

        {logsQuery.isError ? (
          <Banner tone="danger" title="Logs unavailable">
            Failed to load scrape logs.
          </Banner>
        ) : null}

        {lastVisibleErrors.length ? (
          <Banner
            tone={lastIsPartial ? "warn" : "danger"}
            title={
              lastIsPartial
                ? "Some dates still need flights"
                : `Collection ran into ${lastVisibleErrors.length} issue(s)`
            }
          >
            <ul style={{ marginTop: 4, paddingLeft: 16, listStyle: "disc" }}>
              {lastVisibleErrors.slice(0, 5).map((error, index) => {
                const { label, detail } = formatRunError(error);
                return (
                  <li key={index} title={detail}>
                    {label}
                  </li>
                );
              })}
            </ul>
          </Banner>
        ) : null}

        <Card>
          <SectionHead
            title={
              <span className="ds-row ds-gap-2">
                <Icon name="activity" size={16} />
                Collection Runs
              </span>
            }
            sub={`${visibleRunRows.length} of ${meaningfulRuns.length} runs shown`}
          />
          <CollectionRunsTable
            runs={visibleRunRows}
            isLoading={runsQuery.isLoading}
            onStop={() => stopMut.mutate()}
            stopping={stopMut.isPending}
          />
          {meaningfulRuns.length > 5 ? (
            <div className="ds-row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
              {visibleRuns < meaningfulRuns.length ? (
                <Btn
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setVisibleRuns((current) => current + 5)}
                >
                  <ChevronDown className="h-4 w-4" />
                  Show more
                </Btn>
              ) : (
                <Btn
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setVisibleRuns(5)}
                >
                  <ChevronUp className="h-4 w-4" />
                  Show less
                </Btn>
              )}
            </div>
          ) : null}
        </Card>

        <Card pad0 className="overflow-hidden">
          <div style={{ borderBottom: "1px solid var(--border)", padding: "18px 20px" }}>
            <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
              <div className="min-w-0">
                <h2 style={{ fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>
                  Recent Scrape Logs
                </h2>
                <p style={{ marginTop: 2, fontSize: 12.5, color: "var(--muted)" }}>
                  Showing {Math.min(visibleLogRows.length, filteredLogs.length)} of {filteredLogs.length} entries
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 xl:w-[560px]">
                <Select
                  value={filterGroupId}
                  onChange={(e) => {
                    setFilterGroupId(e.target.value);
                    setVisibleLogs(25);
                  }}
                >
                  <option value="">All groups</option>
                  {groupsQuery.data?.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </Select>

                <Select
                  value={filterProvider}
                  onChange={(e) => {
                    setFilterProvider(e.target.value);
                    setVisibleLogs(25);
                  }}
                >
                  <option value="">All providers</option>
                  {providers.map((provider) => (
                    <option key={provider} value={provider}>
                      {provider}
                    </option>
                  ))}
                </Select>

                <Select
                  value={filterStatus}
                  onChange={(e) => {
                    setFilterStatus(e.target.value);
                    setVisibleLogs(25);
                  }}
                >
                  <option value="">All statuses</option>
                  <option value="success">Success</option>
                  <option value="page_empty">No fare on page</option>
                  <option value="extract_failed">Extract failed</option>
                  <option value="filtered_out">Filtered out</option>
                  <option value="market_mismatch">Market mismatch</option>
                  <option value="rate_limited">Slowing down (rate limit)</option>
                  <option value="quota_exhausted">Out of credits</option>
                  <option value="auth_error">API key error</option>
                  <option value="parse_error">Unreadable data</option>
                  <option value="provider_error">Connection issue</option>
                  <option value="stopped">Stopped</option>
                </Select>
              </div>
            </div>

            {(logsQuery.data?.length ?? 0) !== filteredLogs.length ? (
              <p style={{ marginTop: 10, fontSize: 12, color: "var(--muted)" }}>
                {filteredLogs.length} / {logsQuery.data?.length ?? 0} shown
              </p>
            ) : null}
          </div>

          <div style={{ padding: "18px 20px" }}>
            <ScrapeLogsTable logs={visibleLogRows} isLoading={logsQuery.isLoading} />

            {filteredLogs.length > 25 ? (
              <div className="ds-row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
                {visibleLogs < filteredLogs.length ? (
                  <Btn
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setVisibleLogs((current) => current + 25)}
                  >
                    <ChevronDown className="h-4 w-4" />
                    Show more
                  </Btn>
                ) : (
                  <Btn
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setVisibleLogs(25)}
                  >
                    <ChevronUp className="h-4 w-4" />
                    Show less
                  </Btn>
                )}
              </div>
            ) : null}
          </div>
        </Card>
      </div>
    </ErrorBoundary>
  );
}
