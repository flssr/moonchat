import {
  focusManager,
  MutationCache,
  QueryCache,
  QueryClient,
} from "@tanstack/react-query";
import { AuthRequiredError } from "../api.ts";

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
