import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "../api.ts";
import type { LogEntry } from "../types.ts";
import { queryKeys } from "./keys.ts";

export const LOGS_POLL_MS = 4_000;

export function buildLogsPath(accountFilter: string): string {
  const query = accountFilter
    ? `?limit=200&accountId=${encodeURIComponent(accountFilter)}`
    : "?limit=200";
  return `/api/logs${query}`;
}

export async function fetchLogs(
  accountFilter: string,
  options?: { signal?: AbortSignal },
): Promise<LogEntry[]> {
  const res = await apiRequest<{ logs: LogEntry[] }>(
    buildLogsPath(accountFilter),
    { signal: options?.signal },
  );
  return res.logs ?? [];
}

export function useLogsQuery(
  accountFilter: string,
  logsOpen: boolean,
  authNeeded: boolean,
) {
  return useQuery({
    queryKey: queryKeys.logs(accountFilter),
    queryFn: ({ signal }) => fetchLogs(accountFilter, { signal }),
    enabled: logsOpen && !authNeeded,
    refetchInterval: LOGS_POLL_MS,
  });
}
