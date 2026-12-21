import {
  focusManager,
  MutationCache,
  QueryCache,
  QueryClient,
} from "@tanstack/react-query";
import { AuthRequiredError } from "../api.ts";
import { queryKeys } from "./keys.ts";

export function isAuthRequiredError(
  error: unknown,
): error is AuthRequiredError {
  return error instanceof AuthRequiredError;
}

export function shouldRetryQuery(
  failureCount: number,
  error: unknown,
): boolean {
  // Auth failures must lock the UI immediately instead of retrying with a bad token.
  if (isAuthRequiredError(error)) return false;
  return failureCount < 1;
}

function isNonDesktopQuery(query: { queryKey: readonly unknown[] }): boolean {
  return query.queryKey[0] !== "desktop";
}

/** Cancels and evicts authenticated data while keeping Electron desktop metadata. */
export function clearAuthenticatedQueries(queryClient: QueryClient): void {
  void queryClient.cancelQueries({ predicate: isNonDesktopQuery });
  queryClient.removeQueries({ predicate: isNonDesktopQuery });
}

/** Refreshes core, account, and log caches after a successful unlock. */
export function invalidateAuthenticatedQueries(
  queryClient: QueryClient,
): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.presets }),
    queryClient.invalidateQueries({ queryKey: queryKeys.config }),
    queryClient.invalidateQueries({ queryKey: queryKeys.personas.samples }),
    queryClient.invalidateQueries({ queryKey: ["accounts"] }),
    queryClient.invalidateQueries({ queryKey: ["logs"] }),
  ]).then(() => undefined);
}

export function createAppQueryClient(onAuthRequired: () => void): QueryClient {
  const handleError = (error: unknown) => {
    if (isAuthRequiredError(error)) {
      onAuthRequired();
    }
  };

  return new QueryClient({
    queryCache: new QueryCache({ onError: handleError }),
    mutationCache: new MutationCache({ onError: handleError }),
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
        refetchOnWindowFocus: true,
        staleTime: 2_000,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

let visibilityRefCount = 0;
let activeVisibilityHandler: (() => void) | null = null;

/**
 * Mirrors document visibility into TanStack Query focus state so background
 * tabs pause window-focus refetches. Reference-counted so repeated calls share
 * one listener and final cleanup restores default focus behavior.
 */
export function bindVisibilityFocus(): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }
  if (visibilityRefCount === 0) {
    const sync = () => {
      focusManager.setFocused(document.visibilityState === "visible");
    };
    activeVisibilityHandler = sync;
    sync();
    document.addEventListener("visibilitychange", sync);
  }
  visibilityRefCount += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    visibilityRefCount = Math.max(0, visibilityRefCount - 1);
    if (visibilityRefCount === 0 && activeVisibilityHandler) {
      document.removeEventListener("visibilitychange", activeVisibilityHandler);
      activeVisibilityHandler = null;
      focusManager.setFocused(undefined);
    }
  };
}
