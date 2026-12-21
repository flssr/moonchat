import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { apiRequest } from "../api.ts";
import { buildOptimisticMood, clampMood } from "../lib/mood-model.ts";
import type { GlobalConfig, MoodResponse } from "../types.ts";
import { isAuthRequiredError } from "./client.ts";
import { queryKeys } from "./keys.ts";

export interface SaveMoodVariables {
  accountId: string;
  value: number;
  reason: string;
}

export interface SaveMoodContext {
  previous: MoodResponse | null;
  key: ReturnType<typeof queryKeys.accounts.detail>;
  seq: number;
}

interface AccountMoodGuard {
  seq: number;
  inFlight: number;
  baseline: MoodResponse | null;
  hasBaseline: boolean;
}

const moodGuards = new WeakMap<QueryClient, Map<string, AccountMoodGuard>>();

function getAccountMoodGuard(
  queryClient: QueryClient,
  accountId: string,
): AccountMoodGuard {
  let byAccount = moodGuards.get(queryClient);
  if (!byAccount) {
    byAccount = new Map();
    moodGuards.set(queryClient, byAccount);
  }
  let guard = byAccount.get(accountId);
  if (!guard) {
    guard = { seq: 0, inFlight: 0, baseline: null, hasBaseline: false };
    byAccount.set(accountId, guard);
  }
  return guard;
}

export function getMoodSaveSeq(
  queryClient: QueryClient,
  accountId: string,
): number {
  return moodGuards.get(queryClient)?.get(accountId)?.seq ?? 0;
}

export function isMoodSaveInFlight(
  queryClient: QueryClient,
  accountId: string,
): boolean {
  return (moodGuards.get(queryClient)?.get(accountId)?.inFlight ?? 0) > 0;
}

export function createSaveMoodMutationOptions(
  queryClient: QueryClient,
  request: (variables: SaveMoodVariables) => Promise<unknown>,
) {
  return {
    mutationFn: (variables: SaveMoodVariables) =>
      request({ ...variables, value: clampMood(variables.value) }),
    onMutate: async (
      variables: SaveMoodVariables,
    ): Promise<SaveMoodContext> => {
      const key = queryKeys.accounts.detail(variables.accountId, "mood");
      const guard = getAccountMoodGuard(queryClient, variables.accountId);
      // Capture pre-burst baseline before any concurrent save writes an optimistic snapshot.
      if (guard.inFlight === 0 && !guard.hasBaseline) {
        guard.baseline = queryClient.getQueryData<MoodResponse>(key) ?? null;
        guard.hasBaseline = true;
      }
      // Advance sequence synchronously so overlapping saves and polls can detect staleness before any await.
      const seq = guard.seq + 1;
      guard.seq = seq;
      guard.inFlight += 1;

      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MoodResponse>(key) ?? null;
      if (guard.seq === seq) {
        const optimistic = buildOptimisticMood(
          previous,
          variables.value,
          variables.reason,
        );
        queryClient.setQueryData<MoodResponse>(key, optimistic);
      }
      return { previous, key, seq };
    },
    onError: (
      error: unknown,
      variables: SaveMoodVariables,
      context: SaveMoodContext | undefined,
    ) => {
      if (!context) return;
      // MutationCache.onError already locked and evicted authenticated caches on 401.
      if (isAuthRequiredError(error)) return;
      const guard = getAccountMoodGuard(queryClient, variables.accountId);
      // Only the newest save may roll back so a failed earlier request cannot clobber a newer optimistic value.
      if (guard.seq !== context.seq) return;
      const rollback = guard.hasBaseline ? guard.baseline : context.previous;
      if (rollback !== null) {
        queryClient.setQueryData(context.key, rollback);
      } else {
        queryClient.removeQueries({ queryKey: context.key, exact: true });
      }
    },
    onSettled: (
      _data: unknown,
      error: unknown,
      variables: SaveMoodVariables,
    ) => {
      const guard = getAccountMoodGuard(queryClient, variables.accountId);
      guard.inFlight = Math.max(0, guard.inFlight - 1);
      if (guard.inFlight === 0) {
        guard.hasBaseline = false;
        guard.baseline = null;
      }
      // Defer refetch until the last concurrent save settles, and skip after 401 eviction.
      if (isAuthRequiredError(error) || guard.inFlight > 0) return;
      return queryClient.invalidateQueries({
        queryKey: queryKeys.accounts.detail(variables.accountId, "mood"),
      });
    },
  };
}

export function useSaveMoodMutation() {
  const queryClient = useQueryClient();
  return useMutation(
    createSaveMoodMutationOptions(queryClient, (variables) =>
      apiRequest(
        `/api/accounts/${encodeURIComponent(variables.accountId)}/mood`,
        {
          method: "POST",
          body: { value: variables.value, reason: variables.reason },
        },
      ),
    ),
  );
}

export function createUpdateConfigLanguageMutationOptions(
  queryClient: QueryClient,
  request: (language: string) => Promise<unknown>,
) {
  return {
    mutationFn: request,
    onMutate: async (language: string) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.config });
      const previous = queryClient.getQueryData<GlobalConfig | null>(
        queryKeys.config,
      );
      if (previous) {
        queryClient.setQueryData<GlobalConfig>(queryKeys.config, {
          ...previous,
          language,
        });
      }
      return { previous };
    },
    onError: (
      error: unknown,
      _language: string,
      context: { previous?: GlobalConfig | null } | undefined,
    ) => {
      // MutationCache.onError already locked and evicted authenticated caches on 401.
      if (isAuthRequiredError(error)) return;
      if (context?.previous !== undefined) {
        queryClient.setQueryData(queryKeys.config, context.previous);
      }
    },
    onSettled: (_data: unknown, error: unknown) => {
      if (isAuthRequiredError(error)) return;
      return queryClient.invalidateQueries({ queryKey: queryKeys.config });
    },
  };
}

export function useUpdateConfigLanguageMutation() {
  const queryClient = useQueryClient();
  return useMutation(
    createUpdateConfigLanguageMutationOptions(queryClient, (language) =>
      apiRequest("/api/config", {
        method: "PUT",
        body: { language },
      }),
    ),
  );
}
