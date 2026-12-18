import { useQuery, type QueryClient } from "@tanstack/react-query";
import { apiRequest } from "../api.ts";
import type {
  ConversationItem,
  CostSummary,
  MoodResponse,
  PersonasResponse,
  ProactiveResponse,
} from "../types.ts";
import { queryKeys } from "./keys.ts";

export const ACCOUNT_POLL_MS = 5_000;

function accountBasePath(accountId: string): string {
  return `/api/accounts/${encodeURIComponent(accountId)}`;
}

export function mergeMemoryConversations(
  memoryKeys: readonly string[],
  conversations: readonly ConversationItem[],
): string[] {
  const merged = new Set<string>([
    ...memoryKeys,
    ...conversations.map((item) => item.conversationKey),
  ]);
  return [...merged].sort();
}

export function useAccountConversationsQuery(
  accountId: string,
  authNeeded: boolean,
) {
  return useQuery({
    queryKey: queryKeys.accounts.detail(accountId, "conversations"),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ conversations: ConversationItem[] }>(
        `${accountBasePath(accountId)}/conversations`,
        { signal },
      );
      return res.conversations ?? [];
    },
    enabled: !authNeeded && Boolean(accountId),
    refetchInterval: ACCOUNT_POLL_MS,
  });
}

export function useAccountMemoryQuery(accountId: string, authNeeded: boolean) {
  return useQuery({
    queryKey: queryKeys.accounts.detail(accountId, "memory"),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ conversations: string[] }>(
        `${accountBasePath(accountId)}/memory`,
        { signal },
      );
      return res.conversations ?? [];
    },
    enabled: !authNeeded && Boolean(accountId),
    refetchInterval: ACCOUNT_POLL_MS,
  });
}

export function useAccountPersonasQuery(
  accountId: string,
  authNeeded: boolean,
) {
  return useQuery({
    queryKey: queryKeys.accounts.detail(accountId, "personas"),
    queryFn: ({ signal }) =>
      apiRequest<PersonasResponse>(`${accountBasePath(accountId)}/personas`, {
        signal,
      }),
    enabled: !authNeeded && Boolean(accountId),
    refetchInterval: ACCOUNT_POLL_MS,
  });
}

export function useAccountProactiveQuery(
  accountId: string,
  authNeeded: boolean,
) {
  return useQuery({
    queryKey: queryKeys.accounts.detail(accountId, "proactive"),
    queryFn: ({ signal }) =>
      apiRequest<ProactiveResponse>(`${accountBasePath(accountId)}/proactive`, {
        signal,
      }),
    enabled: !authNeeded && Boolean(accountId),
    refetchInterval: ACCOUNT_POLL_MS,
  });
}

export function useAccountCostQuery(accountId: string, authNeeded: boolean) {
  return useQuery({
    queryKey: queryKeys.accounts.detail(accountId, "cost"),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ cost: CostSummary }>(
        `${accountBasePath(accountId)}/cost`,
        { signal },
      );
      return res.cost ?? null;
    },
    enabled: !authNeeded && Boolean(accountId),
    refetchInterval: ACCOUNT_POLL_MS,
  });
}

export function useAccountMoodQuery(accountId: string, authNeeded: boolean) {
  return useQuery({
    queryKey: queryKeys.accounts.detail(accountId, "mood"),
    queryFn: ({ signal }) =>
      apiRequest<MoodResponse>(`${accountBasePath(accountId)}/mood`, {
        signal,
      }),
    enabled: !authNeeded && Boolean(accountId),
    refetchInterval: ACCOUNT_POLL_MS,
  });
}

export function invalidateAccountQueries(
  queryClient: QueryClient,
  accountId: string,
): Promise<void> {
  if (!accountId) return Promise.resolve();
  return queryClient.invalidateQueries({
    queryKey: queryKeys.accounts.all(accountId),
  });
}
