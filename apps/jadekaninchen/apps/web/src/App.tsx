import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apiRequest,
  AuthRequiredError,
  bootstrapControlToken,
  getDesktopAppMeta,
  isElectronBridge,
  setStoredToken,
} from "./api.js";
import { AppShell } from "./components/AppShell.js";
import { AccountDetailView } from "./components/AccountDetailView.js";
import { BatchActionBar } from "./components/BatchActionBar.js";
import {
  CommandPalette,
  type PaletteCommand,
} from "./components/CommandPalette.js";
import {
  ConnectionDrawer,
  runConnectionAction,
} from "./components/ConnectionDrawer.js";
import { ConversationWorkbench } from "./components/ConversationWorkbench.js";
import { OnboardingWizard } from "./components/OnboardingWizard.js";
import { OverviewView } from "./components/OverviewView.js";
import { PresetListView } from "./components/PresetListView.js";
import { SettingsView } from "./components/SettingsView.js";
import { LogsDrawer } from "./components/LogsDrawer.js";
import {
  Btn,
  Card,
  Field,
  localizeHumanError,
  type ToastAction,
  type ToastItem,
} from "./components/ui.js";
import {
  BCP47_LOCALE,
  createTranslator,
  detectSystemLocales,
  normalizeLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
  type LocaleCode,
} from "./locale/index.js";
import type { DetailAnchor } from "./lib/account-detail-model.js";
import {
  runBatch,
  type BatchAction,
  type BatchProgress,
} from "./lib/batch-runner.js";
import {
  closeLogsDrawer,
  INITIAL_LOGS_DRAWER_STATE,
  openLogsDrawerForError,
  toggleLogsDrawer,
  type LogsDrawerState,
} from "./lib/log-filter.js";
import {
  parseViewFromHash,
  RAIL_STORAGE_KEY,
  readStoredView,
  resolveInitialView,
  viewToHash,
  VIEW_KEYS,
  writeRailCollapsed,
  writeStoredView,
  type ViewKey,
} from "./lib/navigation.js";
import {
  detectPlatform,
  formatShortcutLabel,
  matchesShortcut,
  type PlatformKind,
} from "./lib/shortcuts.js";
import { useVisibilityPoll } from "./lib/use-visibility-poll.js";
import { runOptimisticMoodUpdate } from "./lib/mood-model.js";
import type {
  ConversationItem,
  CostSummary,
  DesktopAppMeta,
  GlobalConfig,
  HumanError,
  LogEntry,
  MoodResponse,
  PersonaItem,
  PersonasResponse,
  PresetItem,
  ProactiveResponse,
  SamplePersonasResponse,
  StatusResponse,
} from "./types.js";

const ACCOUNT_STORAGE_KEY = "jadekaninchen.account";
const LOCALE_STORAGE_KEY = "jadekaninchen.locale";

/** A navigation request held while the account detail page still has edits. */
type DetailPending =
  | { kind: "view"; view: ViewKey }
  | { kind: "account"; id: string }
  | { kind: "summary" }
  | { kind: "add" };

/** A navigation request held while the conversation workbench has a memory draft. */
type WorkbenchPending =
  | { kind: "view"; view: ViewKey }
  | { kind: "account"; id: string }
  | { kind: "add" };

export function App() {
  const initialStoredLocale = useMemo<LocaleCode | null>(() => {
    try {
      return normalizeLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
    } catch {
      return null;
    }
  }, []);
  const userPickedLocaleRef = useRef<boolean>(initialStoredLocale !== null);
  const [locale, setLocale] = useState<LocaleCode>(() =>
    resolveLocale({
      userChoice: initialStoredLocale,
      systemLocales: detectSystemLocales(),
    }),
  );
  const t = useMemo(() => createTranslator(locale), [locale]);
  const platform = useMemo<PlatformKind>(
    () =>
      detectPlatform(
        typeof navigator === "undefined" ? "" : navigator.userAgent,
      ),
    [],
  );
  const commandShortcut = formatShortcutLabel("k", platform);

  const [authNeeded, setAuthNeeded] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [authError, setAuthError] = useState("");

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [appMeta, setAppMeta] = useState<DesktopAppMeta | null>(null);
  const [presets, setPresets] = useState<PresetItem[]>([]);
  const [globalConfig, setGlobalConfig] = useState<GlobalConfig | null>(null);
  const [logs, setLogs] = useState<LogEntry[] | null>(null);
  const [logsError, setLogsError] = useState("");
  const [logsDrawer, setLogsDrawer] = useState<LogsDrawerState>(
    INITIAL_LOGS_DRAWER_STATE,
  );

  const [view, setView] = useState<ViewKey>(() => {
    try {
      return resolveInitialView({
        hash: window.location.hash,
        stored: readStoredView(window.localStorage),
        allowHash: !isElectronBridge(),
      });
    } catch {
      return "overview";
    }
  });

  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try {
      const stored = window.localStorage.getItem(RAIL_STORAGE_KEY);
      if (stored === "1") return true;
      if (stored === "0") return false;
      return window.matchMedia("(max-width: 1059px)").matches;
    } catch {
      return false;
    }
  });

  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef<number[]>([]);
  const accountSeqRef = useRef(0);
  const logsSeqRef = useRef(0);
  // Polling must not repaint the pre-request value over an optimistic mood.
  const moodUpdatePendingRef = useRef(false);

  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(ACCOUNT_STORAGE_KEY) || "";
    } catch {
      return "";
    }
  });

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [memoryConversations, setMemoryConversations] = useState<string[]>([]);
  const [personasData, setPersonasData] = useState<PersonasResponse | null>(
    null,
  );
  const [samplePersonas, setSamplePersonas] = useState<Record<
    LocaleCode,
    PersonaItem
  > | null>(null);
  const [proactiveData, setProactiveData] = useState<ProactiveResponse | null>(
    null,
  );
  const [costData, setCostData] = useState<CostSummary | null>(null);
  const [moodData, setMoodData] = useState<MoodResponse | null>(null);
  const [requestedMemoryConv, setRequestedMemoryConv] = useState("");
  const [forceOnboarding, setForceOnboarding] = useState(false);
  // `quick-add` reuses the wizard's first two steps; the first-run flow keeps all three.
  const [addMode, setAddMode] = useState<"onboarding" | "quick-add">(
    "onboarding",
  );
  const [overviewSubView, setOverviewSubView] = useState<"summary" | "detail">(
    "summary",
  );
  const [detailAnchor, setDetailAnchor] = useState<DetailAnchor>("base");
  const [detailPending, setDetailPending] = useState<DetailPending | null>(
    null,
  );
  const [checkedAccountIds, setCheckedAccountIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(
    null,
  );
  const [batchRunning, setBatchRunning] = useState(false);
  // A failed auto-start is not kept by the daemon runtime map, so memory carries it
  // to the error banner and the activation checklist until a retry succeeds.
  const [createdStartError, setCreatedStartError] = useState<{
    accountId: string;
    error: HumanError;
  } | null>(null);
  const [globalError, setGlobalError] = useState("");
  const [commandOpen, setCommandOpen] = useState(false);
  const [connectionDrawerOpen, setConnectionDrawerOpen] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);
  // Settings drafts live inside SettingsView; App only needs to know whether a
  // view switch must be intercepted and where the user wanted to go.
  const settingsDirtyRef = useRef(false);
  const detailDirtyRef = useRef(false);
  const workbenchDirtyRef = useRef(false);
  const pendingAddAccountRef = useRef(false);
  const [pendingView, setPendingView] = useState<ViewKey | null>(null);
  const [workbenchPending, setWorkbenchPending] =
    useState<WorkbenchPending | null>(null);

  const accounts = status?.accounts ?? [];
  const currentAccount =
    accounts.find((a) => a.id === selectedAccountId) ?? null;
  const showOnboarding =
    forceOnboarding || (status !== null && accounts.length === 0);
  const wizardMode = accounts.length === 0 ? "onboarding" : addMode;
  const checkedAccounts = accounts.filter((account) =>
    checkedAccountIds.has(account.id),
  );

  const pushToast = useCallback(
    (
      message: string,
      tone: "info" | "error" = "info",
      action?: ToastAction,
    ) => {
      const id = toastSeqRef.current + 1;
      toastSeqRef.current = id;
      setToasts((prev) => [...prev.slice(-2), { id, message, tone, action }]);
      const timer = window.setTimeout(() => {
        setToasts((prev) => prev.filter((toast) => toast.id !== id));
        toastTimersRef.current = toastTimersRef.current.filter(
          (entry) => entry !== timer,
        );
      }, 4000);
      toastTimersRef.current.push(timer);
    },
    [],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  useEffect(() => {
    return () => {
      for (const timer of toastTimersRef.current) window.clearTimeout(timer);
    };
  }, []);

  const applyView = useCallback((next: ViewKey) => {
    setView(next);
    if (next !== "settings") settingsDirtyRef.current = false;
    try {
      writeStoredView(window.localStorage, next);
    } catch {
      // ignore storage errors
    }
    if (!isElectronBridge()) {
      const nextHash = viewToHash(next);
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, "", nextHash);
      }
    }
  }, []);

  const handleSettingsDirtyChange = useCallback((dirty: boolean) => {
    settingsDirtyRef.current = dirty;
  }, []);

  const handleStayOnSettings = useCallback(() => {
    pendingAddAccountRef.current = false;
    setPendingView(null);
  }, []);

  const handleDiscardSettings = useCallback(() => {
    const next = pendingView;
    const addAccount = pendingAddAccountRef.current;
    pendingAddAccountRef.current = false;
    setPendingView(null);
    if (next) applyView(next);
    if (addAccount) {
      setAddMode("quick-add");
      setForceOnboarding(true);
      setGlobalError("");
    }
  }, [applyView, pendingView]);

  const handleDetailDirtyChange = useCallback((dirty: boolean) => {
    detailDirtyRef.current = dirty;
    // Saving or reverting removes the reason for a pending leave prompt.
    if (!dirty) setDetailPending(null);
  }, []);

  const handleWorkbenchDirtyChange = useCallback((dirty: boolean) => {
    workbenchDirtyRef.current = dirty;
    if (!dirty) setWorkbenchPending(null);
  }, []);

  const openQuickAdd = useCallback(() => {
    setOverviewSubView("summary");
    setDetailAnchor("base");
    setAddMode("quick-add");
    setForceOnboarding(true);
    setGlobalError("");
  }, []);

  const resolveWorkbenchPending = useCallback(
    (discard: boolean) => {
      const pending = workbenchPending;
      setWorkbenchPending(null);
      if (!discard || !pending) return;
      if (pending.kind === "view") {
        applyView(pending.view);
        return;
      }
      if (pending.kind === "add") {
        applyView("overview");
        openQuickAdd();
        return;
      }
      setConversations([]);
      setMemoryConversations([]);
      setRequestedMemoryConv("");
      setSelectedAccountId(pending.id);
      setGlobalError("");
    },
    [applyView, openQuickAdd, workbenchPending],
  );

  /** Run or drop the navigation that the account detail page guarded. */
  const resolveDetailPending = useCallback(
    (discard: boolean) => {
      const pending = detailPending;
      setDetailPending(null);
      if (!discard || !pending) return;
      if (pending.kind === "view") {
        applyView(pending.view);
        return;
      }
      if (pending.kind === "account") {
        setSelectedAccountId(pending.id);
        setGlobalError("");
        return;
      }
      if (pending.kind === "add") {
        openQuickAdd();
        return;
      }
      setOverviewSubView("summary");
      setDetailAnchor("base");
    },
    [applyView, detailPending, openQuickAdd],
  );

  const handleDetailBack = useCallback(() => {
    if (detailDirtyRef.current) {
      setDetailPending({ kind: "summary" });
      return;
    }
    setOverviewSubView("summary");
    setDetailAnchor("base");
  }, []);

  const handleOpenDetail = useCallback((anchor?: DetailAnchor) => {
    setDetailAnchor(anchor ?? "base");
    setOverviewSubView("detail");
  }, []);

  /** Route every user-initiated view switch through the settings/details dirty guard. */
  const requestView = useCallback(
    (next: ViewKey) => {
      if (next === view) return;
      if (view === "settings" && settingsDirtyRef.current) {
        pendingAddAccountRef.current = false;
        setPendingView(next);
        return;
      }
      if (view === "conversations" && workbenchDirtyRef.current) {
        setWorkbenchPending({ kind: "view", view: next });
        return;
      }
      if (
        view === "overview" &&
        overviewSubView === "detail" &&
        detailDirtyRef.current
      ) {
        setDetailPending({ kind: "view", view: next });
        return;
      }
      applyView(next);
    },
    [applyView, overviewSubView, view],
  );

  const handleOpenLogs = useCallback(() => {
    setLogsDrawer((prev) => ({ ...prev, open: true }));
  }, []);

  const handleOpenLogsForError = useCallback(() => {
    setLogsDrawer((prev) => openLogsDrawerForError(prev, selectedAccountId));
  }, [selectedAccountId]);

  const handleCloseLogs = useCallback(() => {
    setLogsDrawer(closeLogsDrawer);
  }, []);

  useEffect(() => {
    if (isElectronBridge()) return;
    const onHashChange = () => {
      const parsed = parseViewFromHash(window.location.hash);
      if (!parsed) return;
      setView(parsed);
      try {
        writeStoredView(window.localStorage, parsed);
      } catch {
        // ignore storage errors
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    try {
      writeStoredView(window.localStorage, view);
    } catch {
      // ignore storage errors
    }
  }, [view]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 1059px)");
    const onChange = () => {
      try {
        // A stored 0/1 means the user chose a side explicitly; only auto-fit when absent.
        if (window.localStorage.getItem(RAIL_STORAGE_KEY) !== null) return;
      } catch {
        return;
      }
      setRailCollapsed(query.matches);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    bootstrapControlToken();
    if (isElectronBridge()) {
      void getDesktopAppMeta()
        .then((meta) => setAppMeta(meta))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = BCP47_LOCALE[locale];
    document.title = t("title");
  }, [locale, t]);

  const handleSelectLocale = useCallback((next: LocaleCode) => {
    userPickedLocaleRef.current = true;
    setLocale(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
    setGlobalConfig((prev) => (prev ? { ...prev, language: next } : prev));
    void apiRequest("/api/config", {
      method: "PUT",
      body: { language: next },
    }).catch(() => {});
  }, []);

  useEffect(() => {
    try {
      if (selectedAccountId) {
        window.localStorage.setItem(ACCOUNT_STORAGE_KEY, selectedAccountId);
      }
    } catch {
      // ignore
    }
  }, [selectedAccountId]);

  const refreshCore = useCallback(async () => {
    try {
      const [statusRes, presetsRes, configRes, samplesRes] = await Promise.all([
        apiRequest<StatusResponse>("/api/status"),
        apiRequest<{ presets: PresetItem[] }>("/api/presets"),
        apiRequest<{ config: GlobalConfig }>("/api/config"),
        apiRequest<SamplePersonasResponse>("/api/personas/samples").catch(
          () => null,
        ),
      ]);

      setAuthNeeded(false);
      setAuthError("");
      setGlobalError("");
      setStatus(statusRes);
      setPresets(presetsRes.presets ?? []);
      setGlobalConfig(configRes.config ?? null);
      if (samplesRes?.samples) {
        setSamplePersonas(samplesRes.samples);
      }
      if (!userPickedLocaleRef.current) {
        const fromConfig = normalizeLocale(configRes.config?.language);
        if (fromConfig) {
          userPickedLocaleRef.current = true;
          setLocale(fromConfig);
          try {
            window.localStorage.setItem(LOCALE_STORAGE_KEY, fromConfig);
          } catch {
            // ignore storage errors
          }
        }
      }
      setLastUpdatedAt(Date.now());

      const list = statusRes.accounts ?? [];
      setSelectedAccountId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        return list[0]?.id ?? "";
      });
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        setAuthNeeded(true);
        return;
      }
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const refreshAccountDetails = useCallback(async (accId: string) => {
    const seq = accountSeqRef.current + 1;
    accountSeqRef.current = seq;
    if (!accId) {
      setConversations([]);
      setMemoryConversations([]);
      setPersonasData(null);
      setProactiveData(null);
      setCostData(null);
      setMoodData(null);
      return;
    }
    try {
      const encoded = encodeURIComponent(accId);
      const [convRes, memRes, personaRes, proRes, costRes, moodRes] =
        await Promise.all([
          apiRequest<{ conversations: ConversationItem[] }>(
            `/api/accounts/${encoded}/conversations`,
          ),
          apiRequest<{ conversations: string[] }>(
            `/api/accounts/${encoded}/memory`,
          ).catch(() => ({
            conversations: [],
          })),
          apiRequest<PersonasResponse>(
            `/api/accounts/${encoded}/personas`,
          ).catch(() => null),
          apiRequest<ProactiveResponse>(
            `/api/accounts/${encoded}/proactive`,
          ).catch(() => null),
          apiRequest<{ cost: CostSummary }>(
            `/api/accounts/${encoded}/cost`,
          ).catch(() => null),
          apiRequest<MoodResponse>(`/api/accounts/${encoded}/mood`).catch(
            () => null,
          ),
        ]);
      if (seq !== accountSeqRef.current) return;
      setConversations(convRes.conversations ?? []);
      const memKeys = new Set<string>([
        ...(memRes.conversations ?? []),
        ...(convRes.conversations ?? []).map((c) => c.conversationKey),
      ]);
      setMemoryConversations([...memKeys].sort());
      setPersonasData(personaRes);
      setProactiveData(proRes);
      setCostData(costRes?.cost ?? null);
      if (moodRes && !moodUpdatePendingRef.current) setMoodData(moodRes);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        setAuthNeeded(true);
      }
    }
  }, []);

  const refreshLogs = useCallback(async () => {
    const seq = logsSeqRef.current + 1;
    logsSeqRef.current = seq;
    try {
      const query = logsDrawer.accountFilter
        ? `?limit=200&accountId=${encodeURIComponent(logsDrawer.accountFilter)}`
        : "?limit=200";
      const res = await apiRequest<{ logs: LogEntry[] }>(`/api/logs${query}`);
      if (seq !== logsSeqRef.current) return;
      setLogs(res.logs ?? []);
      setLogsError("");
    } catch (err) {
      if (seq !== logsSeqRef.current) return;
      if (err instanceof AuthRequiredError) {
        setAuthNeeded(true);
        return;
      }
      setLogsError(err instanceof Error ? err.message : String(err));
    }
  }, [logsDrawer.accountFilter]);

  const handleSaveMood = useCallback(
    async (value: number, reason: string) => {
      if (!selectedAccountId) return;
      const accountId = selectedAccountId;
      const cleanReason = reason.trim() || t("moodReasonManual");
      const previous = moodData;
      moodUpdatePendingRef.current = true;
      try {
        await runOptimisticMoodUpdate(previous, value, cleanReason, {
          request: (nextValue, nextReason) =>
            apiRequest(`/api/accounts/${encodeURIComponent(accountId)}/mood`, {
              method: "POST",
              body: { value: nextValue, reason: nextReason },
            }),
          onOptimistic: setMoodData,
          onRollback: setMoodData,
        });
        moodUpdatePendingRef.current = false;
        await refreshAccountDetails(accountId);
      } catch (err) {
        moodUpdatePendingRef.current = false;
        pushToast(
          t("moodUpdateFailed", {
            message: err instanceof Error ? err.message : String(err),
          }),
          "error",
          { label: t("errorLogs"), onClick: handleOpenLogsForError },
        );
        throw err;
      }
    },
    [
      handleOpenLogsForError,
      moodData,
      pushToast,
      refreshAccountDetails,
      selectedAccountId,
      t,
    ],
  );

  const refreshAll = useCallback(
    async (nextSelectedId?: string) => {
      if (nextSelectedId !== undefined) {
        if (nextSelectedId !== selectedAccountId) {
          setConversations([]);
          setMemoryConversations([]);
          setRequestedMemoryConv("");
        }
        setSelectedAccountId(nextSelectedId);
      }
      await refreshCore();
      const targetId =
        nextSelectedId !== undefined ? nextSelectedId : selectedAccountId;
      if (targetId) {
        await refreshAccountDetails(targetId);
      }
    },
    [refreshCore, refreshAccountDetails, selectedAccountId],
  );

  useEffect(() => {
    void refreshCore();
  }, [refreshCore]);

  useEffect(() => {
    if (authNeeded) return;
    void refreshAccountDetails(selectedAccountId);
  }, [authNeeded, selectedAccountId, refreshAccountDetails]);

  useVisibilityPoll(() => refreshCore(), 4000, { enabled: !authNeeded });

  useEffect(() => {
    if (!logsDrawer.open || authNeeded) return;
    void refreshLogs();
  }, [logsDrawer.open, authNeeded, refreshLogs]);

  // Logs are fetched only while the drawer is open; closing clears the timer.
  useVisibilityPoll(() => refreshLogs(), 4000, {
    enabled: logsDrawer.open && !authNeeded,
  });

  useVisibilityPoll(
    () =>
      selectedAccountId ? refreshAccountDetails(selectedAccountId) : undefined,
    5000,
    { enabled: !authNeeded && Boolean(selectedAccountId) },
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshAll();
    } finally {
      setRefreshing(false);
    }
  }, [refreshAll]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");
    setStoredToken(tokenInput);
    try {
      await refreshCore();
      setTokenInput("");
    } catch (err) {
      setAuthError(
        t("authInvalid", {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };

  const handleLock = () => {
    setStoredToken("");
    setAuthNeeded(true);
    setStatus(null);
  };

  const handleSelectAccount = (id: string) => {
    if (id === selectedAccountId) return;
    if (
      view === "overview" &&
      overviewSubView === "detail" &&
      detailDirtyRef.current
    ) {
      setDetailPending({ kind: "account", id });
      return;
    }
    if (view === "conversations" && workbenchDirtyRef.current) {
      setWorkbenchPending({ kind: "account", id });
      return;
    }
    // Never paint the previous account's list under the new account's workbench.
    setConversations([]);
    setMemoryConversations([]);
    setRequestedMemoryConv("");
    setSelectedAccountId(id);
    setGlobalError("");
  };

  const handleAddAccount = () => {
    if (view === "settings" && settingsDirtyRef.current) {
      pendingAddAccountRef.current = true;
      setPendingView("overview");
      return;
    }
    if (view === "conversations" && workbenchDirtyRef.current) {
      setWorkbenchPending({ kind: "add" });
      return;
    }
    if (
      view === "overview" &&
      overviewSubView === "detail" &&
      detailDirtyRef.current
    ) {
      setDetailPending({ kind: "add" });
      return;
    }
    applyView("overview");
    openQuickAdd();
  };

  const handleToggleRail = () => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        writeRailCollapsed(window.localStorage, next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleCheckedAccount = useCallback((id: string) => {
    setCheckedAccountIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const clearCheckedAccounts = useCallback(() => {
    setCheckedAccountIds(new Set());
    setBatchProgress(null);
  }, []);

  const handleBatchAction = useCallback(
    async (action: BatchAction) => {
      if (batchRunning) return;
      const targets = accounts
        .filter((account) => checkedAccountIds.has(account.id))
        .map((account) => ({ id: account.id, label: account.label }));
      if (targets.length === 0) return;

      setBatchRunning(true);
      setBatchProgress({
        action,
        done: 0,
        total: targets.length,
        failures: [],
      });
      try {
        const result = await runBatch(
          action,
          targets,
          async (target) => {
            await apiRequest(
              `/api/accounts/${encodeURIComponent(target.id)}/${action}`,
              {
                method: "POST",
              },
            );
          },
          setBatchProgress,
        );
        setBatchProgress(result);
        if (result.failures.length === 0) {
          setCheckedAccountIds(new Set());
          setBatchProgress(null);
          pushToast(
            t(action === "start" ? "batchStartDone" : "batchStopDone", {
              count: targets.length,
            }),
          );
        }
        // Partial failures stay in the batch bar with per-account reasons and a logs link;
        // a toast would cover that detail.
      } finally {
        setBatchRunning(false);
        await refreshAll();
      }
    },
    [accounts, batchRunning, checkedAccountIds, pushToast, refreshAll, t],
  );

  const handleOpenConversation = useCallback(
    (convKey: string) => {
      setRequestedMemoryConv(convKey);
      requestView("conversations");
    },
    [requestView],
  );

  // Removed accounts cannot stay checked; keep the same set object when nothing changed.
  useEffect(() => {
    setCheckedAccountIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(
        [...prev].filter((id) => accounts.some((account) => account.id === id)),
      );
      return next.size === prev.size ? prev : next;
    });
  }, [accounts]);

  useEffect(() => {
    if (view !== "overview") {
      setOverviewSubView("summary");
      setDetailAnchor("base");
      setDetailPending(null);
    }
    if (view !== "conversations") {
      workbenchDirtyRef.current = false;
      setWorkbenchPending(null);
    }
  }, [view]);

  useEffect(() => {
    setOverviewSubView("summary");
    setDetailAnchor("base");
    setDetailPending(null);
    workbenchDirtyRef.current = false;
    setWorkbenchPending(null);
    setRequestedMemoryConv("");
    setMoodData(null);
  }, [selectedAccountId]);

  const handleRetryConnection = useCallback(async () => {
    if (!currentAccount || globalError) {
      await handleRefresh();
      return;
    }
    setRetryBusy(true);
    try {
      await runConnectionAction(
        currentAccount.id,
        currentAccount.runtime.running,
        "restart",
      );
      setCreatedStartError(null);
      await refreshAll();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCreatedStartError({
        accountId: currentAccount.id,
        error: {
          category: "connection",
          title: message.split("\n")[0],
          suggestion: "",
          raw: message,
        },
      });
      pushToast(message, "error", {
        label: t("errorLogs"),
        onClick: handleOpenLogsForError,
      });
    } finally {
      setRetryBusy(false);
    }
  }, [
    currentAccount,
    globalError,
    handleRefresh,
    handleOpenLogsForError,
    pushToast,
    refreshAll,
    t,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (authNeeded) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        // Close only the top-most overlay; stop the event so lower layers stay open.
        if (commandOpen) {
          event.preventDefault();
          event.stopPropagation();
          setCommandOpen(false);
        } else if (connectionDrawerOpen) {
          event.preventDefault();
          event.stopPropagation();
          setConnectionDrawerOpen(false);
        } else if (
          !logsDrawer.open &&
          !showOnboarding &&
          !batchRunning &&
          checkedAccountIds.size > 0
        ) {
          // Never clear the selection while the logs drawer or a modal layer owns Esc.
          event.preventDefault();
          clearCheckedAccounts();
        }
        // The logs drawer handles its own Esc (search blur first, then close).
        return;
      }
      const hit = (key: string) =>
        matchesShortcut(event, { key, primary: true }, platform);
      if (hit("k")) {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      if (hit("1")) {
        event.preventDefault();
        requestView("overview");
        return;
      }
      if (hit("2")) {
        event.preventDefault();
        requestView("conversations");
        return;
      }
      if (hit("3")) {
        event.preventDefault();
        requestView("presets");
        return;
      }
      if (hit("4")) {
        event.preventDefault();
        requestView("settings");
        return;
      }
      if (hit(",")) {
        event.preventDefault();
        requestView("settings");
        return;
      }
      if (hit("b")) {
        event.preventDefault();
        handleToggleRail();
        return;
      }
      if (hit("j")) {
        event.preventDefault();
        setLogsDrawer(toggleLogsDrawer);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    applyView,
    authNeeded,
    batchRunning,
    checkedAccountIds.size,
    clearCheckedAccounts,
    commandOpen,
    connectionDrawerOpen,
    logsDrawer.open,
    platform,
    requestView,
    showOnboarding,
  ]);

  const totalUnread = conversations.reduce(
    (sum, c) => sum + (c.unreadCount || 0),
    0,
  );
  const pendingStartError =
    createdStartError && createdStartError.accountId === selectedAccountId
      ? createdStartError.error
      : null;
  const loading = status === null && !authNeeded && !globalError;
  const viewLabel: Record<ViewKey, string> = {
    overview: t("navOverview"),
    conversations: t("navConversations"),
    presets: t("navPresets"),
    settings: t("navSettings"),
  };
  const splitKeywords = (raw: string): string[] =>
    raw.split(/\s+/).filter(Boolean);
  const viewKeywords: Record<ViewKey, string[]> = {
    overview: splitKeywords(t("commandKeywordsOverview")),
    conversations: splitKeywords(t("commandKeywordsConversations")),
    presets: splitKeywords(t("commandKeywordsPresets")),
    settings: splitKeywords(t("commandKeywordsSettings")),
  };

  const paletteCommands: PaletteCommand[] = [
    ...accounts.map<PaletteCommand>((account) => ({
      id: `account:${account.id}`,
      label: t("commandSwitchAccount", { name: account.label }),
      group: t("commandGroupAccounts"),
      keywords: [
        account.label,
        account.id,
        ...splitKeywords(t("commandKeywordsAccount")),
      ],
      hint: account.id === selectedAccountId ? t("commandCurrent") : undefined,
      run: () => handleSelectAccount(account.id),
    })),
    ...VIEW_KEYS.map<PaletteCommand>((nextView, index) => ({
      id: `view:${nextView}`,
      label: t("commandGoView", { view: viewLabel[nextView] }),
      group: t("commandGroupNavigate"),
      keywords: [...viewKeywords[nextView], nextView, "view", "goto"],
      hint: formatShortcutLabel(String(index + 1), platform),
      run: () => requestView(nextView),
    })),
    {
      id: "action:add-account",
      label: t("commandAddAccount"),
      group: t("commandGroupActions"),
      keywords: splitKeywords(t("commandKeywordsAddAccount")),
      run: handleAddAccount,
    },
    {
      id: "action:refresh",
      label: t("commandRefresh"),
      group: t("commandGroupActions"),
      keywords: splitKeywords(t("commandKeywordsRefresh")),
      run: () => void handleRefresh(),
    },
    {
      id: "action:logs",
      label: t("commandOpenLogs"),
      group: t("commandGroupActions"),
      keywords: splitKeywords(t("commandKeywordsLogs")),
      hint: formatShortcutLabel("j", platform),
      run: handleOpenLogs,
    },
    ...SUPPORTED_LOCALES.map<PaletteCommand>((item) => ({
      id: `action:language:${item.code}`,
      label: t("commandToggleLanguage", { language: item.label }),
      group: t("commandGroupActions"),
      keywords: [
        item.code,
        item.label,
        ...splitKeywords(t("commandKeywordsLanguage")),
      ],
      hint: item.code === locale ? t("commandCurrent") : undefined,
      run: () => handleSelectLocale(item.code),
    })),
  ];

  const humanError = localizeHumanError(currentAccount?.runtime.humanError, t);
  const localizedStartError = localizeHumanError(pendingStartError, t);
  const accountErrorTitle =
    humanError?.title ??
    localizedStartError?.title ??
    currentAccount?.runtime.lastError?.split("\n")[0] ??
    "";
  const banner = globalError
    ? {
        title: t("daemonUnreachable", { message: globalError.split("\n")[0] }),
        detail: globalError,
        retrying: retryBusy,
        onDetails: () => setConnectionDrawerOpen(true),
        onLogs: handleOpenLogsForError,
        onRetry: () => void handleRetryConnection(),
      }
    : accountErrorTitle
      ? {
          title: accountErrorTitle,
          detail:
            humanError?.raw ??
            pendingStartError?.raw ??
            currentAccount?.runtime.lastError ??
            "",
          retrying: retryBusy,
          onDetails: () => setConnectionDrawerOpen(true),
          onLogs: handleOpenLogsForError,
          onRetry: () => void handleRetryConnection(),
        }
      : null;

  if (authNeeded) {
    return (
      <div className="jk-root">
        <div className="jk-auth-shell">
          <Card
            title={t("authTitle")}
            desc={t("authDesc")}
            highlight
            className="jk-auth-card"
          >
            <form
              id="authForm"
              className="jk-form"
              onSubmit={(e) => void handleUnlock(e)}
            >
              <Field label={t("authLabel")} wide>
                <input
                  className="jk-input"
                  type="password"
                  required
                  value={tokenInput}
                  placeholder={t("authPlaceholder")}
                  onChange={(e) => setTokenInput(e.target.value)}
                />
              </Field>
              <div className="jk-field wide jk-actions">
                <Btn type="submit" kind="primary">
                  {t("authUnlock")}
                </Btn>
              </div>
            </form>
            {authError ? <p className="jk-error">{authError}</p> : null}
          </Card>
        </div>
      </div>
    );
  }

  const emptyAccountHint =
    accounts.length === 0 ? (
      <Card title={viewLabel[view]} desc={t("viewEmptyNoAccount")}>
        <div className="jk-actions">
          <Btn kind="primary" small onClick={() => applyView("overview")}>
            {t("goConnect")}
          </Btn>
        </div>
      </Card>
    ) : null;

  const unavailableState = (
    <div className="jk-empty-state" role="alert">
      <div className="jk-empty-icon" aria-hidden="true">
        !
      </div>
      <h2>{t("unavailableTitle")}</h2>
      <p>{globalError || t("daemonDisconnected")}</p>
      <Btn kind="primary" onClick={() => void handleRefresh()}>
        {t("retry")}
      </Btn>
    </div>
  );

  const overviewContent = showOnboarding ? (
    <OnboardingWizard
      t={t}
      locale={locale}
      onSelectLocale={handleSelectLocale}
      mode={wizardMode}
      presets={presets}
      defaultApiBase={
        globalConfig?.defaultApiBase ?? "https://api.mondchat.com"
      }
      defaultWorkspaceRoot={globalConfig?.workspaceRoot ?? ""}
      canDismiss={accounts.length > 0}
      onDismiss={() => setForceOnboarding(false)}
      onCreated={async (accId, startError) => {
        setForceOnboarding(false);
        setOverviewSubView("summary");
        setDetailAnchor("base");
        setDetailPending(null);
        setCreatedStartError(
          startError ? { accountId: accId, error: startError } : null,
        );
        setSelectedAccountId(accId);
        applyView("overview");
        pushToast(t("accountCreatedConnecting"));
        await refreshAll(accId);
      }}
    />
  ) : status === null ? (
    unavailableState
  ) : currentAccount ? (
    overviewSubView === "detail" ? (
      <AccountDetailView
        key={currentAccount.id}
        t={t}
        locale={locale}
        platform={platform}
        account={currentAccount}
        presets={presets}
        personasData={personasData}
        samplePersonas={samplePersonas}
        proactiveData={proactiveData}
        anchor={detailAnchor}
        pendingLeave={detailPending !== null}
        onDirtyChange={handleDetailDirtyChange}
        onDiscardLeave={() => resolveDetailPending(true)}
        onStay={() => resolveDetailPending(false)}
        onBack={handleDetailBack}
        onChanged={(nextId) => refreshAll(nextId)}
        onRemoved={async () => {
          setOverviewSubView("summary");
          setDetailAnchor("base");
          detailDirtyRef.current = false;
          await refreshAll();
          pushToast(t("accountRemoved"));
        }}
        onToast={(message, tone, action) => pushToast(message, tone, action)}
        onSaveError={(message) =>
          pushToast(message, "error", {
            label: t("errorLogs"),
            onClick: handleOpenLogsForError,
          })
        }
      />
    ) : (
      <OverviewView
        t={t}
        locale={locale}
        account={currentAccount}
        presets={presets}
        personasData={personasData}
        conversations={conversations}
        totalUnread={totalUnread}
        cost={costData}
        proactiveData={proactiveData}
        startError={localizedStartError}
        retrying={retryBusy}
        batchRunning={batchRunning}
        moodData={moodData}
        onSaveMood={handleSaveMood}
        onChanged={() => refreshAll()}
        onRetry={() => void handleRetryConnection()}
        onOpenLogs={handleOpenLogsForError}
        onOpenDetail={handleOpenDetail}
        onOpenConnectionDrawer={() => setConnectionDrawerOpen(true)}
        onOpenConversation={handleOpenConversation}
        onRefresh={() => void handleRefresh()}
        onActionError={(message) =>
          pushToast(message, "error", {
            label: t("errorLogs"),
            onClick: handleOpenLogsForError,
          })
        }
      />
    )
  ) : null;

  const conversationsContent = currentAccount ? (
    <ConversationWorkbench
      key={currentAccount.id}
      t={t}
      locale={locale}
      platform={platform}
      accountId={currentAccount.id}
      conversations={conversations}
      memoryConversations={memoryConversations}
      requestedConvKey={requestedMemoryConv}
      onClearRequested={() => setRequestedMemoryConv("")}
      pendingLeave={workbenchPending !== null}
      onDirtyChange={handleWorkbenchDirtyChange}
      onDiscardLeave={() => resolveWorkbenchPending(true)}
      onStay={() => resolveWorkbenchPending(false)}
      onRefresh={() => void handleRefresh()}
      onOpenLogs={handleOpenLogsForError}
      onToast={pushToast}
      moodData={moodData}
      onSaveMood={handleSaveMood}
    />
  ) : (
    emptyAccountHint
  );

  const presetsContent = (
    <PresetListView
      t={t}
      locale={locale}
      platform={platform}
      presets={presets}
      accounts={accounts}
      onChanged={() => refreshAll()}
      onToast={pushToast}
    />
  );

  const settingsContent = (
    <SettingsView
      t={t}
      locale={locale}
      onSelectLocale={handleSelectLocale}
      platform={platform}
      config={globalConfig}
      cost={currentAccount ? costData : null}
      accountLabel={currentAccount?.label ?? null}
      appMeta={appMeta}
      runtimeInfo={
        status
          ? {
              pid: status.pid,
              homeDir: status.homeDir,
              uptimeSec: status.uptimeSec,
              version: status.version,
            }
          : null
      }
      pendingLeave={pendingView !== null}
      onDirtyChange={handleSettingsDirtyChange}
      onDiscardLeave={handleDiscardSettings}
      onStay={handleStayOnSettings}
      onAppMetaChange={setAppMeta}
      onSaved={() => refreshCore()}
      onSaveError={(message) =>
        pushToast(message, "error", {
          label: t("errorLogs"),
          onClick: handleOpenLogsForError,
        })
      }
    />
  );

  return (
    <>
      <AppShell
        t={t}
        locale={locale}
        onSelectLocale={handleSelectLocale}
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        currentState={currentAccount?.runtime.syncState ?? null}
        onSelectAccount={handleSelectAccount}
        onAddAccount={handleAddAccount}
        checkedAccountIds={checkedAccountIds}
        onToggleAccountChecked={toggleCheckedAccount}
        batchBar={
          checkedAccounts.length > 0 ? (
            <BatchActionBar
              t={t}
              selectedCount={checkedAccounts.length}
              progress={batchProgress}
              running={batchRunning}
              onStart={() => void handleBatchAction("start")}
              onStop={() => void handleBatchAction("stop")}
              onClear={clearCheckedAccounts}
              onDismissFailures={() => setBatchProgress(null)}
              onOpenLogs={handleOpenLogsForError}
            />
          ) : undefined
        }
        view={view}
        onViewChange={requestView}
        railCollapsed={railCollapsed}
        onToggleRail={handleToggleRail}
        lastUpdatedAt={lastUpdatedAt}
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
        showLock={!isElectronBridge()}
        onLock={handleLock}
        loading={loading}
        banner={banner}
        shortcutLabel={commandShortcut}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onOpenConnectionDrawer={() => setConnectionDrawerOpen(true)}
        onOpenLogs={handleOpenLogs}
        logsShortcutLabel={formatShortcutLabel("j", platform)}
        toasts={toasts}
        onDismissToast={dismissToast}
      >
        {loading ? null : (
          <>
            {view === "settings" ||
            view === "overview" ||
            view === "presets" ? null : (
              <div className="jk-page-head">
                <h1>{viewLabel[view]}</h1>
              </div>
            )}
            {view === "overview"
              ? overviewContent
              : view === "conversations"
                ? conversationsContent
                : view === "presets"
                  ? presetsContent
                  : settingsContent}
          </>
        )}
      </AppShell>

      <ConnectionDrawer
        t={t}
        locale={locale}
        open={connectionDrawerOpen}
        account={currentAccount}
        globalError={globalError}
        onClose={() => setConnectionDrawerOpen(false)}
        onChanged={() => refreshAll()}
        onOpenLogs={handleOpenLogsForError}
      />

      <LogsDrawer
        t={t}
        open={logsDrawer.open}
        accounts={accounts}
        logs={logs}
        error={logsError}
        accountFilter={logsDrawer.accountFilter}
        presetLevel={logsDrawer.levelPreset}
        presetSeq={logsDrawer.presetSeq}
        onAccountFilterChange={(id) =>
          setLogsDrawer((prev) => ({ ...prev, accountFilter: id }))
        }
        onRefresh={() => void refreshLogs()}
        onClose={handleCloseLogs}
        onCopied={() => pushToast(t("logCopied"))}
      />

      <CommandPalette
        t={t}
        open={commandOpen}
        commands={paletteCommands}
        onClose={() => setCommandOpen(false)}
      />
    </>
  );
}
