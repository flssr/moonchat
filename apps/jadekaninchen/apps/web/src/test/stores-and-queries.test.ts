import assert from "node:assert/strict";
import test from "node:test";
import { focusManager } from "@tanstack/react-query";
import { AuthRequiredError } from "../api.ts";
import {
  RAIL_STORAGE_KEY,
  VIEW_STORAGE_KEY,
  type StorageLike,
} from "../lib/navigation.ts";
import {
  bindVisibilityFocus,
  createAppQueryClient,
  queryKeys,
  shouldRetryQuery,
} from "../queries/index.ts";
import {
  ACCOUNT_STORAGE_KEY,
  createAuthStore,
  createLogsDrawerStore,
  createNavigationGuardStore,
  createToastDispatcher,
  createToastStore,
  createWorkspaceStore,
  LOCALE_STORAGE_KEY,
  MAX_VISIBLE_TOASTS,
  navigationGuardStore,
  setDetailDirty,
  setSettingsDirty,
  setWorkbenchDirty,
} from "../stores/index.ts";

function createMemoryStorage(
  initial: Record<string, string> = {},
): StorageLike & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

const throwingStorage: StorageLike = {
  getItem() {
    throw new Error("storage disabled");
  },
  setItem() {
    throw new Error("storage disabled");
  },
};

test("auth-store transitions between locked and authenticated states", () => {
  const store = createAuthStore();
  assert.equal(store.getState().authNeeded, false);
  assert.equal(store.getState().authError, "");

  store.getState().lock("bad token");
  assert.equal(store.getState().authNeeded, true);
  assert.equal(store.getState().authError, "bad token");

  store.getState().setAuthError("expired");
  assert.equal(store.getState().authError, "expired");

  store.getState().markAuthenticated();
  assert.equal(store.getState().authNeeded, false);
  assert.equal(store.getState().authError, "");
});

test("workspace-store hydrates from storage and persists transitions", () => {
  const storage = createMemoryStorage({
    [LOCALE_STORAGE_KEY]: "ja",
    [VIEW_STORAGE_KEY]: "presets",
    [RAIL_STORAGE_KEY]: "1",
    [ACCOUNT_STORAGE_KEY]: "acc-1",
  });
  const store = createWorkspaceStore({
    storage,
    allowHash: true,
    hash: "#/settings",
    systemLocales: ["en-US"],
  });

  assert.equal(store.getState().locale, "ja");
  assert.equal(store.getState().userPickedLocale, true);
  assert.equal(store.getState().view, "settings");
  assert.equal(store.getState().railCollapsed, true);
  assert.equal(store.getState().selectedAccountId, "acc-1");

  // Auto-detected config locale must not override an explicit user choice.
  store.getState().setLocale("de", false);
  assert.equal(store.getState().locale, "ja");

  store.getState().setLocale("zh");
  assert.equal(store.getState().locale, "zh");
  assert.equal(storage.data.get(LOCALE_STORAGE_KEY), "zh");

  store.getState().toggleRail();
  assert.equal(store.getState().railCollapsed, false);
  assert.equal(storage.data.get(RAIL_STORAGE_KEY), "0");

  store.getState().applyView("overview");
  assert.equal(storage.data.get(VIEW_STORAGE_KEY), "overview");

  store.getState().openDetail("policy");
  assert.equal(store.getState().overviewSubView, "detail");
  assert.equal(store.getState().detailAnchor, "policy");

  store.getState().openQuickAdd();
  assert.equal(store.getState().overviewSubView, "summary");
  assert.equal(store.getState().detailAnchor, "base");
  assert.equal(store.getState().addMode, "quick-add");
  assert.equal(store.getState().forceOnboarding, true);

  store.getState().setGlobalError("boom");
  store.getState().openConversation("dm:alice");
  assert.equal(store.getState().view, "conversations");
  assert.equal(store.getState().requestedMemoryConv, "dm:alice");

  store.getState().selectAccount("acc-2");
  assert.equal(store.getState().selectedAccountId, "acc-2");
  assert.equal(store.getState().requestedMemoryConv, "");
  assert.equal(store.getState().globalError, "");
  assert.equal(storage.data.get(ACCOUNT_STORAGE_KEY), "acc-2");
});

test("workspace-store handles batch selection, pruning, auth reset, and throwing storage", () => {
  const store = createWorkspaceStore({
    storage: throwingStorage,
    preferCollapsedRail: true,
  });
  assert.equal(store.getState().railCollapsed, true);

  store.getState().toggleCheckedAccount("a");
  store.getState().toggleCheckedAccount("b");
  const unchangedRef = store.getState().checkedAccountIds;
  store.getState().pruneCheckedAccounts(["a", "b", "c"]);
  assert.equal(store.getState().checkedAccountIds, unchangedRef);

  store.getState().pruneCheckedAccounts(["b"]);
  assert.deepEqual([...store.getState().checkedAccountIds], ["b"]);

  store.getState().setBatchState(true, {
    action: "start",
    done: 0,
    total: 1,
    failures: [],
  });
  store.getState().setCommandOpen(true);
  store.getState().setConnectionDrawerOpen(true);
  store.getState().setGlobalError("err");

  store.getState().resetForAuthLock();
  assert.equal(store.getState().batchRunning, false);
  assert.equal(store.getState().batchProgress, null);
  assert.equal(store.getState().checkedAccountIds.size, 0);
  assert.equal(store.getState().commandOpen, false);
  assert.equal(store.getState().connectionDrawerOpen, false);
  assert.equal(store.getState().globalError, "");
});

test("navigation-guard-store intercepts, keeps, discards, and auto-clears pending actions", () => {
  const store = createNavigationGuardStore();
  let calls = 0;
  const run = () => {
    calls += 1;
  };

  assert.equal(store.getState().guard(run), true);
  assert.equal(calls, 1);

  store.getState().setDirty("settings", true);
  assert.equal(store.getState().guard(run, "detail"), true);
  assert.equal(calls, 2);

  assert.equal(store.getState().guard(run), false);
  assert.equal(store.getState().pending?.scope, "settings");
  assert.equal(calls, 2);

  // Staying keeps the dirty flag so future navigation stays guarded.
  store.getState().resolve(false);
  assert.equal(store.getState().pending, null);
  assert.equal(store.getState().dirty.settings, true);
  assert.equal(calls, 2);

  assert.equal(store.getState().guard(run), false);
  store.getState().resolve(true);
  assert.equal(store.getState().pending, null);
  assert.equal(store.getState().dirty.settings, false);
  assert.equal(calls, 3);

  store.getState().setDirty("workbench", true);
  assert.equal(store.getState().guard(run), false);
  store.getState().setDirty("workbench", false);
  assert.equal(store.getState().pending, null);
});

test("logs-drawer-store supports toggling, error deep-links, and partial filters", () => {
  const store = createLogsDrawerStore();
  assert.equal(store.getState().open, false);
  assert.equal(store.getState().level, "all");

  store.getState().openDrawer();
  assert.equal(store.getState().open, true);
  store.getState().toggleDrawer();
  assert.equal(store.getState().open, false);

  store.getState().openForError("acc-err");
  assert.equal(store.getState().open, true);
  assert.equal(store.getState().level, "error");
  assert.equal(store.getState().accountFilter, "acc-err");
  assert.equal(store.getState().presetSeq, 1);

  store.getState().setFilter({ level: "warn" });
  assert.equal(store.getState().level, "warn");
  assert.equal(store.getState().accountFilter, "acc-err");

  store.getState().closeDrawer();
  assert.equal(store.getState().open, false);
});

test("toast-store caps visible toasts, dismisses by id, and clears all", () => {
  const store = createToastStore();
  const action = { label: "Logs", onClick: () => {} };
  const ids = [
    store.getState().push("one"),
    store.getState().push("two", "error", action),
    store.getState().push("three"),
    store.getState().push("four"),
  ];

  assert.deepEqual(ids, [1, 2, 3, 4]);
  assert.equal(store.getState().toasts.length, MAX_VISIBLE_TOASTS);
  assert.deepEqual(
    store.getState().toasts.map((item) => item.id),
    [2, 3, 4],
  );
  assert.equal(store.getState().toasts[0].tone, "error");
  assert.equal(store.getState().toasts[0].action?.label, "Logs");

  store.getState().dismiss(3);
  assert.deepEqual(
    store.getState().toasts.map((item) => item.id),
    [2, 4],
  );

  store.getState().clearAll();
  assert.deepEqual(store.getState().toasts, []);
});

test("queryKeys match canonical cache key shapes", () => {
  assert.deepEqual(queryKeys.status, ["status"]);
  assert.deepEqual(queryKeys.personas.samples, ["personas", "samples"]);
  assert.deepEqual(queryKeys.desktop.meta, ["desktop", "meta"]);
  assert.deepEqual(queryKeys.logs("acc-1"), [
    "logs",
    { accountFilter: "acc-1" },
  ]);
  assert.deepEqual(queryKeys.accounts.detail("acc-1", "mood"), [
    "accounts",
    "acc-1",
    "mood",
  ]);
  assert.deepEqual(queryKeys.accounts.memoryFiles("acc-1", "dm:bob"), [
    "accounts",
    "acc-1",
    "memoryFiles",
    "dm:bob",
  ]);
});

test("createAppQueryClient intercepts AuthRequiredError without retrying", async () => {
  let authEvents = 0;
  const client = createAppQueryClient(() => {
    authEvents += 1;
  });

  assert.equal(shouldRetryQuery(0, new AuthRequiredError()), false);
  assert.equal(shouldRetryQuery(0, new Error("network")), true);
  assert.equal(shouldRetryQuery(1, new Error("network")), false);

  await assert.rejects(
    client.fetchQuery({
      queryKey: queryKeys.status,
      queryFn: async () => {
        throw new AuthRequiredError("HTTP 401");
      },
    }),
    AuthRequiredError,
  );
  assert.equal(authEvents, 1);

  await assert.rejects(
    client.fetchQuery({
      queryKey: queryKeys.presets,
      retry: false,
      queryFn: async () => {
        throw new Error("HTTP 500");
      },
    }),
    /HTTP 500/,
  );
  assert.equal(authEvents, 1);

  const mutation = client.getMutationCache().build(client, {
    mutationFn: async () => {
      throw new AuthRequiredError("expired");
    },
  });
  await assert.rejects(mutation.execute(undefined), AuthRequiredError);
  assert.equal(authEvents, 2);

  // Node has no document global, so bindVisibilityFocus must stay a safe no-op.
  assert.doesNotThrow(() => bindVisibilityFocus()());
});

test("navigation-guard-store resolve is a no-op when empty and notifies once otherwise", () => {
  const store = createNavigationGuardStore();
  let notifications = 0;
  store.subscribe(() => {
    notifications += 1;
  });

  store.getState().resolve(true);
  store.getState().resolve(false);
  assert.equal(notifications, 0);

  let runs = 0;
  store.getState().setDirty("settings", true);
  store.getState().guard(() => {
    runs += 1;
  });
  notifications = 0;

  store.getState().resolve(true);
  assert.equal(notifications, 1);
  assert.equal(runs, 1);
  assert.equal(store.getState().pending, null);
  assert.equal(store.getState().dirty.settings, false);
});

test("bindVisibilityFocus deduplicates listeners and resets focusManager on final cleanup", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const listeners = new Set<() => void>();
  const fakeDocument = {
    visibilityState: "hidden",
    addEventListener(type: string, cb: () => void) {
      if (type === "visibilitychange") listeners.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      if (type === "visibilitychange") listeners.delete(cb);
    },
  };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: fakeDocument,
  });

  try {
    const releaseA = bindVisibilityFocus();
    const releaseB = bindVisibilityFocus();
    assert.equal(listeners.size, 1);
    assert.equal(focusManager.isFocused(), false);

    // Unsubscribing one handle or repeating the same release keeps the listener alive.
    releaseA();
    releaseA();
    assert.equal(listeners.size, 1);

    // Flip visibility without firing visibilitychange; pinned focus stays false until final cleanup.
    fakeDocument.visibilityState = "visible";
    assert.equal(focusManager.isFocused(), false);

    releaseB();
    assert.equal(listeners.size, 0);
    // Resetting focusManager to undefined makes it fall back to document.visibilityState.
    assert.equal(focusManager.isFocused(), true);
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, "document", descriptor);
    } else {
      Reflect.deleteProperty(globalThis, "document");
    }
    focusManager.setFocused(undefined);
  }
});

test("workspace-store hydrates browser hash and matchMedia safely when omitted", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { hash: "#/presets" },
      matchMedia: (query: string) => ({
        matches: query.includes("max-width: 1059px"),
      }),
      localStorage: createMemoryStorage(),
    },
  });

  try {
    const hydrated = createWorkspaceStore({ systemLocales: ["en-US"] });
    assert.equal(hydrated.getState().view, "presets");
    assert.equal(hydrated.getState().railCollapsed, true);
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, "window", descriptor);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
  }
});

test("workspace-store keeps auto-locale unpersisted and resets detail substate on view/account changes", () => {
  const storage = createMemoryStorage();
  const store = createWorkspaceStore({ storage, systemLocales: ["en-US"] });

  assert.equal(store.getState().userPickedLocale, false);
  store.getState().setLocale("de", false);
  assert.equal(store.getState().locale, "de");
  assert.equal(store.getState().userPickedLocale, false);
  assert.equal(storage.data.get(LOCALE_STORAGE_KEY), undefined);

  store.getState().setLocale("ja", true);
  assert.equal(store.getState().userPickedLocale, true);
  assert.equal(storage.data.get(LOCALE_STORAGE_KEY), "ja");

  store.getState().openDetail("policy");
  store.getState().applyView("presets");
  assert.equal(store.getState().overviewSubView, "summary");
  assert.equal(store.getState().detailAnchor, "base");

  store.getState().openDetail("credentials");
  store.getState().selectAccount("acc-2");
  assert.equal(store.getState().overviewSubView, "summary");
  assert.equal(store.getState().detailAnchor, "base");
});

test("toastDispatcher cancels evicted, dismissed, and cleared auto-dismiss timers", () => {
  const store = createToastStore();
  let nextHandle = 1;
  const scheduled = new Map<number, () => void>();
  const cancelled: number[] = [];

  const dispatcher = createToastDispatcher<number>(store, {
    durationMs: 4_000,
    scheduler: {
      schedule: (cb) => {
        const handle = nextHandle++;
        scheduled.set(handle, () => {
          scheduled.delete(handle);
          cb();
        });
        return handle;
      },
      cancel: (handle) => {
        cancelled.push(handle);
        scheduled.delete(handle);
      },
    },
  });

  const id1 = dispatcher.push("one");
  const id2 = dispatcher.push("two");
  const id3 = dispatcher.push("three");
  const id4 = dispatcher.push("four");
  assert.equal(id1, 1);
  // Pushing the fourth toast evicts id1 and cancels its timer.
  assert.deepEqual(cancelled, [1]);
  assert.equal(scheduled.size, 3);

  dispatcher.dismiss(id2);
  assert.deepEqual(cancelled, [1, 2]);
  assert.equal(scheduled.size, 2);

  // Triggering an active timer dismisses its toast automatically.
  const cb3 = scheduled.get(3);
  assert.ok(cb3);
  cb3();
  assert.deepEqual(
    store.getState().toasts.map((item) => item.id),
    [id4],
  );

  dispatcher.clearAll();
  assert.deepEqual(cancelled, [1, 2, 4]);
  assert.equal(scheduled.size, 0);
  assert.deepEqual(store.getState().toasts, []);
  assert.ok(id3 > 0);
});

test("navigationGuardStore dirty setters are no-ops when unchanged and isolate pending prompts", () => {
  navigationGuardStore.getState().reset();
  try {
    assert.equal(typeof setDetailDirty, "function");
    assert.equal(typeof setWorkbenchDirty, "function");
    assert.equal(typeof setSettingsDirty, "function");

    let notifications = 0;
    const unsubscribe = navigationGuardStore.subscribe(() => {
      notifications += 1;
    });
    try {
      const initialDirty = navigationGuardStore.getState().dirty;
      setDetailDirty(false);
      assert.equal(navigationGuardStore.getState().dirty, initialDirty);
      assert.equal(notifications, 0);

      setDetailDirty(true);
      assert.equal(notifications, 1);
      const dirtyRef = navigationGuardStore.getState().dirty;
      setDetailDirty(true);
      assert.equal(navigationGuardStore.getState().dirty, dirtyRef);
      assert.equal(notifications, 1);

      let ran = false;
      assert.equal(
        navigationGuardStore.getState().guard(() => {
          ran = true;
        }, "detail"),
        false,
      );
      assert.equal(ran, false);
      assert.equal(navigationGuardStore.getState().pending?.scope, "detail");

      // Clearing an unrelated scope must not dismiss an active leave prompt.
      setSettingsDirty(false);
      setWorkbenchDirty(false);
      assert.equal(navigationGuardStore.getState().pending?.scope, "detail");
    } finally {
      unsubscribe();
    }
  } finally {
    navigationGuardStore.getState().reset();
  }
});
