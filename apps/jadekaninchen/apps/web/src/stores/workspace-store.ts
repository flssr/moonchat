import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { isElectronBridge } from "../api.ts";
import type { DetailAnchor } from "../lib/account-detail-model.ts";
import type { BatchProgress } from "../lib/batch-runner.ts";
import {
  RAIL_STORAGE_KEY,
  readStoredView,
  resolveInitialView,
  type StorageLike,
  type ViewKey,
  viewToHash,
  writeRailCollapsed,
  writeStoredView,
} from "../lib/navigation.ts";
import {
  detectSystemLocales,
  normalizeLocale,
  resolveLocale,
} from "../locale/format.ts";
import type { LocaleCode } from "../locale/types.ts";
import type { HumanError } from "../types.ts";

export const ACCOUNT_STORAGE_KEY = "jadekaninchen.account";
export const LOCALE_STORAGE_KEY = "jadekaninchen.locale";

export type AddMode = "onboarding" | "quick-add";
export type OverviewSubView = "summary" | "detail";

export interface CreatedStartError {
  accountId: string;
  error: HumanError;
}

export interface WorkspaceState {
  locale: LocaleCode;
  userPickedLocale: boolean;
  view: ViewKey;
  railCollapsed: boolean;
  selectedAccountId: string;
  requestedMemoryConv: string;
  forceOnboarding: boolean;
  addMode: AddMode;
  overviewSubView: OverviewSubView;
  detailAnchor: DetailAnchor;
  checkedAccountIds: ReadonlySet<string>;
  batchProgress: BatchProgress | null;
  batchRunning: boolean;
  createdStartError: CreatedStartError | null;
  globalError: string;
  commandOpen: boolean;
  connectionDrawerOpen: boolean;
}

export interface WorkspaceActions {
  setLocale: (next: LocaleCode, userPicked?: boolean) => void;
  applyView: (next: ViewKey) => void;
  setRailCollapsed: (collapsed: boolean, persist?: boolean) => void;
  toggleRail: () => void;
  selectAccount: (id: string) => void;
  setRequestedMemoryConv: (convKey: string) => void;
  openConversation: (convKey: string) => void;
  openDetail: (anchor?: DetailAnchor) => void;
  backToSummary: () => void;
  openQuickAdd: () => void;
  setForceOnboarding: (force: boolean) => void;
  setAddMode: (mode: AddMode) => void;
  toggleCheckedAccount: (id: string) => void;
  clearCheckedAccounts: () => void;
  pruneCheckedAccounts: (validIds: readonly string[]) => void;
  setBatchState: (running: boolean, progress: BatchProgress | null) => void;
  setBatchProgress: (progress: BatchProgress | null) => void;
  setCreatedStartError: (error: CreatedStartError | null) => void;
  setGlobalError: (message: string) => void;
  setCommandOpen: (open: boolean) => void;
  setConnectionDrawerOpen: (open: boolean) => void;
  resetForAuthLock: () => void;
}

export type WorkspaceStore = WorkspaceState & WorkspaceActions;

export interface CreateWorkspaceStoreOptions {
  storage?: StorageLike | null;
  allowHash?: boolean;
  hash?: string | null;
  systemLocales?: readonly string[] | string | null;
  preferCollapsedRail?: boolean;
}

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    // Private mode or restricted sandboxes throw on localStorage access.
    return null;
  }
}

function safeGet(storage: StorageLike | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    // Storage access may fail at runtime without invalidating in-memory state.
    return null;
  }
}

function safeSet(
  storage: StorageLike | null,
  key: string,
  value: string,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Storage quota or privacy errors must not block UI updates.
  }
}

function defaultAllowHash(): boolean {
  return typeof window !== "undefined" && !isElectronBridge();
}

function defaultHash(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.location.hash;
  } catch {
    return null;
  }
}

function defaultPreferCollapsedRail(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  try {
    return window.matchMedia("(max-width: 1059px)").matches;
  } catch {
    return false;
  }
}

function resolveInitialRail(
  storage: StorageLike | null,
  preferCollapsed: boolean,
): boolean {
  const stored = safeGet(storage, RAIL_STORAGE_KEY);
  if (stored === "1") return true;
  if (stored === "0") return false;
  return preferCollapsed;
}

function replaceViewHash(view: ViewKey, allowHash: boolean): void {
  if (!allowHash || typeof window === "undefined") return;
  if (typeof window.history?.replaceState !== "function") return;
  const nextHash = viewToHash(view);
  if (window.location.hash !== nextHash) {
    window.history.replaceState(null, "", nextHash);
  }
}

export function createWorkspaceStore(
  options: CreateWorkspaceStoreOptions = {},
) {
  const storage =
    options.storage !== undefined ? options.storage : defaultStorage();
  const allowHash = options.allowHash ?? defaultAllowHash();
  const initialStoredLocale = normalizeLocale(
    safeGet(storage, LOCALE_STORAGE_KEY),
  );
  const initialLocale = resolveLocale({
    userChoice: initialStoredLocale,
    systemLocales: options.systemLocales ?? detectSystemLocales(),
  });
  const initialView = resolveInitialView({
    hash: options.hash !== undefined ? options.hash : defaultHash(),
    stored: readStoredView(storage),
    allowHash,
  });
  const initialRailCollapsed = resolveInitialRail(
    storage,
    options.preferCollapsedRail ?? defaultPreferCollapsedRail(),
  );
  const initialAccountId = safeGet(storage, ACCOUNT_STORAGE_KEY) || "";

  return createStore<WorkspaceStore>()((set, get) => ({
    locale: initialLocale,
    userPickedLocale: initialStoredLocale !== null,
    view: initialView,
    railCollapsed: initialRailCollapsed,
    selectedAccountId: initialAccountId,
    requestedMemoryConv: "",
    forceOnboarding: false,
    addMode: "onboarding",
    overviewSubView: "summary",
    detailAnchor: "base",
    checkedAccountIds: new Set<string>(),
    batchProgress: null,
    batchRunning: false,
    createdStartError: null,
    globalError: "",
    commandOpen: false,
    connectionDrawerOpen: false,

    setLocale: (next, userPicked = true) => {
      if (!userPicked && get().userPickedLocale) return;
      if (userPicked) {
        safeSet(storage, LOCALE_STORAGE_KEY, next);
      }
      set({
        locale: next,
        userPickedLocale: userPicked ? true : get().userPickedLocale,
      });
    },

    applyView: (next) => {
      writeStoredView(storage, next);
      replaceViewHash(next, allowHash);
      set(
        next === "overview"
          ? { view: next }
          : { view: next, overviewSubView: "summary", detailAnchor: "base" },
      );
    },

    setRailCollapsed: (collapsed, persist = true) => {
      if (persist) writeRailCollapsed(storage, collapsed);
      set({ railCollapsed: collapsed });
    },

    toggleRail: () => {
      const next = !get().railCollapsed;
      writeRailCollapsed(storage, next);
      set({ railCollapsed: next });
    },

    selectAccount: (id) => {
      if (id === get().selectedAccountId) return;
      if (id) safeSet(storage, ACCOUNT_STORAGE_KEY, id);
      set({
        selectedAccountId: id,
        overviewSubView: "summary",
        detailAnchor: "base",
        requestedMemoryConv: "",
        globalError: "",
      });
    },

    setRequestedMemoryConv: (convKey) => set({ requestedMemoryConv: convKey }),

    openConversation: (convKey) => {
      writeStoredView(storage, "conversations");
      replaceViewHash("conversations", allowHash);
      set({
        requestedMemoryConv: convKey,
        view: "conversations",
        overviewSubView: "summary",
        detailAnchor: "base",
      });
    },

    openDetail: (anchor = "base") =>
      set({ detailAnchor: anchor, overviewSubView: "detail" }),

    backToSummary: () =>
      set({ overviewSubView: "summary", detailAnchor: "base" }),

    openQuickAdd: () =>
      set({
        overviewSubView: "summary",
        detailAnchor: "base",
        addMode: "quick-add",
        forceOnboarding: true,
        globalError: "",
      }),

    setForceOnboarding: (forceOnboarding) => set({ forceOnboarding }),

    setAddMode: (addMode) => set({ addMode }),

    toggleCheckedAccount: (id) =>
      set((state) => {
        const next = new Set(state.checkedAccountIds);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return { checkedAccountIds: next };
      }),

    clearCheckedAccounts: () =>
      set({ checkedAccountIds: new Set<string>(), batchProgress: null }),

    pruneCheckedAccounts: (validIds) =>
      set((state) => {
        if (state.checkedAccountIds.size === 0) return state;
        const allowed = new Set(validIds);
        const next = new Set(
          [...state.checkedAccountIds].filter((id) => allowed.has(id)),
        );
        // Preserve the existing Set reference when nothing changed to avoid rerenders.
        return next.size === state.checkedAccountIds.size
          ? state
          : { checkedAccountIds: next };
      }),

    setBatchState: (batchRunning, batchProgress) =>
      set({ batchRunning, batchProgress }),

    setBatchProgress: (batchProgress) => set({ batchProgress }),

    setCreatedStartError: (createdStartError) => set({ createdStartError }),

    setGlobalError: (globalError) => set({ globalError }),

    setCommandOpen: (commandOpen) => set({ commandOpen }),

    setConnectionDrawerOpen: (connectionDrawerOpen) =>
      set({ connectionDrawerOpen }),

    resetForAuthLock: () =>
      set({
        globalError: "",
        commandOpen: false,
        connectionDrawerOpen: false,
        batchRunning: false,
        batchProgress: null,
        checkedAccountIds: new Set<string>(),
      }),
  }));
}

export const workspaceStore = createWorkspaceStore();

export function useWorkspaceStore<T>(
  selector: (state: WorkspaceStore) => T,
): T {
  return useStore(workspaceStore, selector);
}
