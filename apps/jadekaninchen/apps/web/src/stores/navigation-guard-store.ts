import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export type GuardScope = "settings" | "detail" | "workbench";

export const GUARD_SCOPES: readonly GuardScope[] = [
  "settings",
  "detail",
  "workbench",
];

export type DirtyFlags = Record<GuardScope, boolean>;

export interface PendingNavigation {
  scope: GuardScope;
  action: () => void;
}

export interface NavigationGuardState {
  dirty: DirtyFlags;
  pending: PendingNavigation | null;
}

export interface NavigationGuardActions {
  setDirty: (scope: GuardScope, dirty: boolean) => void;
  guard: (action: () => void, scope?: GuardScope) => boolean;
  resolve: (discard: boolean) => void;
  reset: () => void;
}

export type NavigationGuardStore = NavigationGuardState &
  NavigationGuardActions;

const INITIAL_DIRTY: DirtyFlags = {
  settings: false,
  detail: false,
  workbench: false,
};

export function createNavigationGuardStore() {
  return createStore<NavigationGuardStore>()((set, get) => ({
    dirty: { ...INITIAL_DIRTY },
    pending: null,

    setDirty: (scope, dirty) =>
      set((state) => {
        const nextPending =
          !dirty && state.pending?.scope === scope ? null : state.pending;
        if (state.dirty[scope] === dirty && nextPending === state.pending) {
          return state;
        }
        return {
          dirty: { ...state.dirty, [scope]: dirty },
          // Clearing dirtiness removes the reason for a pending leave prompt.
          pending: nextPending,
        };
      }),

    guard: (action, scope) => {
      const { dirty } = get();
      const blockingScope = scope
        ? dirty[scope]
          ? scope
          : null
        : (GUARD_SCOPES.find((item) => dirty[item]) ?? null);
      if (!blockingScope) {
        action();
        return true;
      }
      set({ pending: { scope: blockingScope, action } });
      return false;
    },

    resolve: (discard) => {
      const pending = get().pending;
      if (!pending) return;
      set((state) => ({
        pending: null,
        dirty: discard
          ? { ...state.dirty, [pending.scope]: false }
          : state.dirty,
      }));
      if (discard) pending.action();
    },

    reset: () => set({ dirty: { ...INITIAL_DIRTY }, pending: null }),
  }));
}

export const navigationGuardStore = createNavigationGuardStore();

// Referentially stable callbacks so child effects never re-run or clear leave prompts on rerender.
export const setSettingsDirty = (dirty: boolean) =>
  navigationGuardStore.getState().setDirty("settings", dirty);
export const setDetailDirty = (dirty: boolean) =>
  navigationGuardStore.getState().setDirty("detail", dirty);
export const setWorkbenchDirty = (dirty: boolean) =>
  navigationGuardStore.getState().setDirty("workbench", dirty);

export function useNavigationGuardStore<T>(
  selector: (state: NavigationGuardStore) => T,
): T {
  return useStore(navigationGuardStore, selector);
}
