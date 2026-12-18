import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { apiRequest } from "../api.ts";
import { buildOptimisticMood, clampMood } from "../lib/mood-model.ts";
import type { GlobalConfig, MoodResponse } from "../types.ts";
import { queryKeys } from "./keys.ts";

export interface SaveMoodVariables {
  accountId: string;
  value: number;
  reason: string;
}

export interface SaveMoodContext {
  previous: MoodResponse | null;
  key: ReturnType<typeof queryKeys.accounts.detail>;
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
      // Cancel in-flight polls so an older snapshot cannot overwrite the optimistic mood.
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MoodResponse>(key) ?? null;
      const optimistic = buildOptimisticMood(
        previous,
        variables.value,
        variables.reason,
      );
      queryClient.setQueryData<MoodResponse>(key, optimistic);
      return { previous, key };
    },
    onError: (
      _error: unknown,
      _variables: SaveMoodVariables,
      context: SaveMoodContext | undefined,
    ) => {
      if (!context) return;
      if (context.previous !== null) {
        queryClient.setQueryData(context.key, context.previous);
      } else {
        queryClient.removeQueries({ queryKey: context.key, exact: true });
      }
    },
    onSettled: (
      _data: unknown,
      _error: unknown,
      variables: SaveMoodVariables,
    ) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.accounts.detail(variables.accountId, "mood"),
      }),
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
      _error: unknown,
      _language: string,
      context: { previous?: GlobalConfig | null } | undefined,
    ) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(queryKeys.config, context.previous);
      }
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.config }),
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
