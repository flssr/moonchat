import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { apiRequest, isElectronBridge } from "./api.js";
import { AppShell } from "./components/AppShell.js";
import { AuthGate } from "./components/AuthGate.js";
import { BatchActionBar } from "./components/BatchActionBar.js";
import {
  CommandPalette,
  type PaletteCommand,
} from "./components/CommandPalette.js";
import {
  ConnectionDrawer,
  runConnectionAction,
} from "./components/ConnectionDrawer.js";
import { LogsDrawer } from "./components/LogsDrawer.js";
import { localizeHumanError } from "./components/ui.js";
import { WorkspaceContent } from "./components/WorkspaceContent.js";
import { runBatch, type BatchAction } from "./lib/batch-runner.js";
import { RAIL_STORAGE_KEY, VIEW_KEYS, type ViewKey } from "./lib/navigation.js";
import {
  detectPlatform,
  formatShortcutLabel,
  type PlatformKind,
} from "./lib/shortcuts.js";
import { useDocumentLocale } from "./lib/use-document-locale.js";
import { useGlobalShortcuts } from "./lib/use-global-shortcuts.js";
import { useHashSync } from "./lib/use-hash-sync.js";
import { useMediaQueryChange } from "./lib/use-media-query.js";
import {
  createTranslator,
  normalizeLocale,
  SUPPORTED_LOCALES,
  type LocaleCode,
} from "./locale/index.js";
import {
  invalidateAccountQueries,
  invalidateCoreQueries,
  mergeMemoryConversations,
  useAccountConversationsQuery,
  useAccountCostQuery,
  useAccountMemoryQuery,
  useAccountMoodQuery,
  useAccountPersonasQuery,
  useAccountProactiveQuery,
  useDesktopAppMetaQuery,
  useGlobalConfigQuery,
  useLogsQuery,
  usePresetsQuery,
  useSamplePersonasQuery,
  useSaveMoodMutation,
  useStatusQuery,
  useUpdateConfigLanguageMutation,
} from "./queries/index.js";
import {
  logsDrawerStore,
  navigationGuardStore,
  toastDispatcher,
  useAuthStore,
  useLogsDrawerStore,
  useToastStore,
  useWorkspaceStore,
  workspaceStore,
  type GuardScope,
  type ToastAction,
} from "./stores/index.js";

const pushAppToast = (
  message: string,
  tone?: "info" | "error",
  action?: ToastAction,
) => {
  toastDispatcher.push(message, tone, action);
};
const closeConnectionDrawer = () =>
  workspaceStore.getState().setConnectionDrawerOpen(false);
const closeLogsDrawer = () => logsDrawerStore.getState().closeDrawer();
const closeCommandPalette = () =>
  workspaceStore.getState().setCommandOpen(false);

function clearInactiveGuards(next: ViewKey): void {
  const guards = navigationGuardStore.getState();
  if (next !== "settings") guards.setDirty("settings", false);
  if (next !== "overview") guards.setDirty("detail", false);
  if (next !== "conversations") guards.setDirty("workbench", false);
}

function activeGuardScope(
  view: ViewKey,
  overviewSubView: "summary" | "detail",
): GuardScope | undefined {
  if (view === "settings") return "settings";
  if (view === "conversations") return "workbench";
  if (view === "overview" && overviewSubView === "detail") return "detail";
  return undefined;
}

function splitKeywords(raw: string): string[] {
  return raw.split(/\s+/).filter(Boolean);
}

export function App({ onLock }: { onLock: () => void }) {
  const platform = useMemo<PlatformKind>(
    () =>
      detectPlatform(
        typeof navigator === "undefined" ? "" : navigator.userAgent,
      ),
    [],
  );
  const queryClient = useQueryClient();

  const authNeeded = useAuthStore((state) => state.authNeeded);
  const storedLocale = useWorkspaceStore((state) => state.locale);
  const userPickedLocale = useWorkspaceStore((state) => state.userPickedLocale);
  const view = useWorkspaceStore((state) => state.view);
  const railCollapsed = useWorkspaceStore((state) => state.railCollapsed);
  const selectedAccountId = useWorkspaceStore(
    (state) => state.selectedAccountId,
  );
  const forceOnboarding = useWorkspaceStore((state) => state.forceOnboarding);
  const checkedAccountIds = useWorkspaceStore(
    (state) => state.checkedAccountIds,
  );
  const batchProgress = useWorkspaceStore((state) => state.batchProgress);
  const batchRunning = useWorkspaceStore((state) => state.batchRunning);
  const createdStartError = useWorkspaceStore(
    (state) => state.createdStartError,
  );
  const commandOpen = useWorkspaceStore((state) => state.commandOpen);
  const connectionDrawerOpen = useWorkspaceStore(
    (state) => state.connectionDrawerOpen,
  );
  const logsOpen = useLogsDrawerStore((state) => state.open);
  const logsAccountFilter = useLogsDrawerStore((state) => state.accountFilter);
  const logsPresetLevel = useLogsDrawerStore((state) => state.level);
  const logsPresetSeq = useLogsDrawerStore((state) => state.presetSeq);
  const toasts = useToastStore((state) => state.toasts);

  const [refreshing, setRefreshing] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);

  const statusQuery = useStatusQuery(authNeeded);
  const presetsQuery = usePresetsQuery(authNeeded);
  const configQuery = useGlobalConfigQuery(authNeeded);
  const samplesQuery = useSamplePersonasQuery(authNeeded);
  const appMetaQuery = useDesktopAppMetaQuery();

  const status = statusQuery.data ?? null;
  const presets = presetsQuery.data ?? [];
  const globalConfig = configQuery.data ?? null;
  const samplePersonas = samplesQuery.data ?? null;
  const appMeta = appMetaQuery.data ?? null;
  const lastUpdatedAt =
    statusQuery.dataUpdatedAt > 0 ? statusQuery.dataUpdatedAt : null;
  const coreError =
    statusQuery.error ?? configQuery.error ?? presetsQuery.error ?? null;
  const globalError =
    authNeeded || !coreError
      ? ""
      : coreError instanceof Error
        ? coreError.message
        : String(coreError);

  const locale = userPickedLocale
    ? storedLocale
    : (normalizeLocale(globalConfig?.language) ?? storedLocale);
  const t = useMemo(() => createTranslator(locale), [locale]);

  const accounts = status?.accounts ?? [];
  const currentAccount =
    accounts.find((account) => account.id === selectedAccountId) ??
    accounts[0] ??
    null;
  const activeAccountId = currentAccount?.id ?? "";

  const conversationsQuery = useAccountConversationsQuery(
    activeAccountId,
    authNeeded,
  );
  const memoryQuery = useAccountMemoryQuery(activeAccountId, authNeeded);
  const personasQuery = useAccountPersonasQuery(activeAccountId, authNeeded);
  const proactiveQuery = useAccountProactiveQuery(activeAccountId, authNeeded);
  const costQuery = useAccountCostQuery(activeAccountId, authNeeded);
  const moodQuery = useAccountMoodQuery(activeAccountId, authNeeded);
  const logsQuery = useLogsQuery(logsAccountFilter, logsOpen, authNeeded);
  const { mutateAsync: saveMood } = useSaveMoodMutation();
  const { mutate: updateConfigLanguage } = useUpdateConfigLanguageMutation();

  const conversations = conversationsQuery.data ?? [];
  const memoryConversations = useMemo(
    () => mergeMemoryConversations(memoryQuery.data ?? [], conversations),
    [memoryQuery.data, conversations],
  );
  const personasData = personasQuery.data ?? null;
  const proactiveData = proactiveQuery.data ?? null;
  const costData = costQuery.data ?? null;
  const moodData = moodQuery.data ?? null;
  const logs = logsQuery.data ?? null;
  const logsError = logsQuery.error
    ? logsQuery.error instanceof Error
      ? logsQuery.error.message
      : String(logsQuery.error)
    : "";

  // Derive visible checked ids against live accounts so deleted rows never appear selected.
  const activeCheckedIds = useMemo(() => {
    if (checkedAccountIds.size === 0) return checkedAccountIds;
    const valid = new Set(
      accounts
        .filter((account) => checkedAccountIds.has(account.id))
        .map((account) => account.id),
    );
    return valid.size === checkedAccountIds.size ? checkedAccountIds : valid;
  }, [accounts, checkedAccountIds]);

  const showOnboarding =
    forceOnboarding || (status !== null && accounts.length === 0);

  const applyView = useCallback((next: ViewKey) => {
    workspaceStore.getState().applyView(next);
    clearInactiveGuards(next);
  }, []);

  const requestView = useCallback(
    (next: ViewKey) => {
      const ws = workspaceStore.getState();
      if (next === ws.view) return;
      const scope = activeGuardScope(ws.view, ws.overviewSubView);
      const run = () => applyView(next);
      if (!scope) {
        run();
        return;
      }
      navigationGuardStore.getState().guard(run, scope);
    },
    [applyView],
  );

  const handleOpenLogs = useCallback(() => {
    logsDrawerStore.getState().openDrawer();
  }, []);

  const handleOpenLogsForError = useCallback(() => {
    logsDrawerStore.getState().openForError(activeAccountId);
  }, [activeAccountId]);

  const handleSelectLocale = useCallback(
    (next: LocaleCode) => {
      workspaceStore.getState().setLocale(next, true);
      updateConfigLanguage(next);
    },
    [updateConfigLanguage],
  );

  const handleSaveMood = useCallback(
    async (value: number, reason: string) => {
      if (!activeAccountId) return;
      const cleanReason = reason.trim() || t("moodReasonManual");
      try {
        await saveMood({
          accountId: activeAccountId,
          value,
          reason: cleanReason,
        });
      } catch (err) {
        toastDispatcher.push(
          t("moodUpdateFailed", {
            message: err instanceof Error ? err.message : String(err),
          }),
          "error",
          { label: t("errorLogs"), onClick: handleOpenLogsForError },
        );
        throw err;
      }
    },
    [activeAccountId, handleOpenLogsForError, saveMood, t],
  );

  const refreshAll = useCallback(
    async (nextSelectedId?: string) => {
      if (nextSelectedId !== undefined) {
        workspaceStore.getState().selectAccount(nextSelectedId);
      }
      const targetId =
        nextSelectedId !== undefined ? nextSelectedId : activeAccountId;
      await invalidateCoreQueries(queryClient);
      if (targetId) {
        await invalidateAccountQueries(queryClient, targetId);
      }
    },
    [activeAccountId, queryClient],
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshAll();
    } finally {
      setRefreshing(false);
    }
  }, [refreshAll]);

  const handleSelectAccount = useCallback(
    (id: string) => {
      if (id === activeAccountId) return;
      const ws = workspaceStore.getState();
      const scope =
        ws.view === "overview" && ws.overviewSubView === "detail"
          ? "detail"
          : ws.view === "conversations"
            ? "workbench"
            : undefined;
      const run = () => {
        workspaceStore.getState().selectAccount(id);
        const guards = navigationGuardStore.getState();
        guards.setDirty("detail", false);
        guards.setDirty("workbench", false);
      };
      if (!scope) {
        run();
        return;
      }
      navigationGuardStore.getState().guard(run, scope);
    },
    [activeAccountId],
  );

  const handleAddAccount = useCallback(() => {
    const ws = workspaceStore.getState();
    const scope = activeGuardScope(ws.view, ws.overviewSubView);
    const run = () => {
      workspaceStore.getState().applyView("overview");
      workspaceStore.getState().openQuickAdd();
      clearInactiveGuards("overview");
      navigationGuardStore.getState().setDirty("detail", false);
    };
    if (!scope) {
      run();
      return;
    }
    navigationGuardStore.getState().guard(run, scope);
  }, []);

  const handleBatchAction = useCallback(
    async (action: BatchAction) => {
      const ws = workspaceStore.getState();
      if (ws.batchRunning) return;
      const targets = accounts
        .filter((account) => activeCheckedIds.has(account.id))
        .map((account) => ({ id: account.id, label: account.label }));
      if (targets.length === 0) return;

      ws.setBatchState(true, {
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
              { method: "POST" },
            );
          },
          (progress) => workspaceStore.getState().setBatchProgress(progress),
        );
        workspaceStore.getState().setBatchProgress(result);
        if (result.failures.length === 0) {
          workspaceStore.getState().clearCheckedAccounts();
          toastDispatcher.push(
            t(action === "start" ? "batchStartDone" : "batchStopDone", {
              count: targets.length,
            }),
          );
        }
      } finally {
        workspaceStore
          .getState()
          .setBatchState(false, workspaceStore.getState().batchProgress);
        await refreshAll();
      }
    },
    [accounts, activeCheckedIds, refreshAll, t],
  );

  const handleOpenConversation = useCallback(
    (convKey: string) => {
      workspaceStore.getState().setRequestedMemoryConv(convKey);
      requestView("conversations");
    },
    [requestView],
  );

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
      workspaceStore.getState().setCreatedStartError(null);
      await refreshAll();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      workspaceStore.getState().setCreatedStartError({
        accountId: currentAccount.id,
        error: {
          category: "connection",
          title: message.split("\n")[0],
          suggestion: "",
          raw: message,
        },
      });
      toastDispatcher.push(message, "error", {
        label: t("errorLogs"),
        onClick: handleOpenLogsForError,
      });
    } finally {
      setRetryBusy(false);
    }
  }, [
    currentAccount,
    globalError,
    handleOpenLogsForError,
    handleRefresh,
    refreshAll,
    t,
  ]);

  useHashSync(applyView, !isElectronBridge());
  useMediaQueryChange("(max-width: 1059px)", (matches) => {
    try {
      // Only auto-fit when the user has not persisted an explicit rail choice.
      if (window.localStorage.getItem(RAIL_STORAGE_KEY) !== null) return;
    } catch {
      // Storage errors leave the current rail state intact.
      return;
    }
    workspaceStore.getState().setRailCollapsed(matches, false);
  });
  useDocumentLocale(locale, t("title"));
  useGlobalShortcuts({
    platform,
    showOnboarding,
    checkedCount: activeCheckedIds.size,
    onRequestView: requestView,
  });

  if (authNeeded) {
    return <AuthGate t={t} />;
  }

  const totalUnread = conversations.reduce(
    (sum, item) => sum + (item.unreadCount || 0),
    0,
  );
  const pendingStartError =
    createdStartError && createdStartError.accountId === activeAccountId
      ? createdStartError.error
      : null;
  const loading = status === null && !globalError;
  const viewLabel: Record<ViewKey, string> = {
    overview: t("navOverview"),
    conversations: t("navConversations"),
    presets: t("navPresets"),
    settings: t("navSettings"),
  };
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
      hint: account.id === activeAccountId ? t("commandCurrent") : undefined,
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
        onDetails: () =>
          workspaceStore.getState().setConnectionDrawerOpen(true),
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
          onDetails: () =>
            workspaceStore.getState().setConnectionDrawerOpen(true),
          onLogs: handleOpenLogsForError,
          onRetry: () => void handleRetryConnection(),
        }
      : null;

  return (
    <>
      <AppShell
        t={t}
        locale={locale}
        onSelectLocale={handleSelectLocale}
        accounts={accounts}
        selectedAccountId={activeAccountId}
        currentState={currentAccount?.runtime.syncState ?? null}
        onSelectAccount={handleSelectAccount}
        onAddAccount={handleAddAccount}
        checkedAccountIds={activeCheckedIds}
        onToggleAccountChecked={(id) =>
          workspaceStore.getState().toggleCheckedAccount(id)
        }
        batchBar={
          activeCheckedIds.size > 0 ? (
            <BatchActionBar
              t={t}
              selectedCount={activeCheckedIds.size}
              progress={batchProgress}
              running={batchRunning}
              onStart={() => void handleBatchAction("start")}
              onStop={() => void handleBatchAction("stop")}
              onClear={() => workspaceStore.getState().clearCheckedAccounts()}
              onDismissFailures={() =>
                workspaceStore.getState().setBatchProgress(null)
              }
              onOpenLogs={handleOpenLogsForError}
            />
          ) : undefined
        }
        view={view}
        onViewChange={requestView}
        railCollapsed={railCollapsed}
        onToggleRail={() => workspaceStore.getState().toggleRail()}
        lastUpdatedAt={lastUpdatedAt}
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
        showLock={!isElectronBridge()}
        onLock={onLock}
        loading={loading}
        banner={banner}
        shortcutLabel={formatShortcutLabel("k", platform)}
        onOpenCommandPalette={() =>
          workspaceStore.getState().setCommandOpen(true)
        }
        onOpenConnectionDrawer={() =>
          workspaceStore.getState().setConnectionDrawerOpen(true)
        }
        onOpenLogs={handleOpenLogs}
        logsShortcutLabel={formatShortcutLabel("j", platform)}
        toasts={toasts}
        onDismissToast={(id) => toastDispatcher.dismiss(id)}
      >
        {loading ? null : (
          <WorkspaceContent
            t={t}
            locale={locale}
            platform={platform}
            viewLabel={viewLabel}
            status={status}
            globalConfig={globalConfig}
            presets={presets}
            samplePersonas={samplePersonas}
            appMeta={appMeta}
            accounts={accounts}
            currentAccount={currentAccount}
            conversations={conversations}
            memoryConversations={memoryConversations}
            personasData={personasData}
            proactiveData={proactiveData}
            costData={costData}
            moodData={moodData}
            totalUnread={totalUnread}
            localizedStartError={localizedStartError}
            globalError={globalError}
            showOnboarding={showOnboarding}
            retryBusy={retryBusy}
            onSelectLocale={handleSelectLocale}
            onApplyView={applyView}
            onRefreshAll={refreshAll}
            onRefresh={() => void handleRefresh()}
            onRetryConnection={() => void handleRetryConnection()}
            onSaveMood={handleSaveMood}
            onOpenLogsForError={handleOpenLogsForError}
            onOpenConversation={handleOpenConversation}
            onToast={pushAppToast}
          />
        )}
      </AppShell>

      <ConnectionDrawer
        t={t}
        locale={locale}
        open={connectionDrawerOpen}
        account={currentAccount}
        globalError={globalError}
        onClose={closeConnectionDrawer}
        onChanged={() => refreshAll()}
        onOpenLogs={handleOpenLogsForError}
      />

      <LogsDrawer
        t={t}
        open={logsOpen}
        accounts={accounts}
        logs={logs}
        error={logsError}
        accountFilter={logsAccountFilter}
        presetLevel={logsPresetLevel}
        presetSeq={logsPresetSeq}
        onAccountFilterChange={(id) =>
          logsDrawerStore.getState().setFilter({ accountFilter: id })
        }
        onRefresh={() => void logsQuery.refetch()}
        onClose={closeLogsDrawer}
        onCopied={() => toastDispatcher.push(t("logCopied"))}
      />

      <CommandPalette
        t={t}
        open={commandOpen}
        commands={paletteCommands}
        onClose={closeCommandPalette}
      />
    </>
  );
}
