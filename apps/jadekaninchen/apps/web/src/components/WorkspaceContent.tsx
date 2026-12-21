import { useQueryClient } from "@tanstack/react-query";
import type { ViewKey } from "../lib/navigation.js";
import type { PlatformKind } from "../lib/shortcuts.js";
import type { LocaleCode } from "../locale/index.js";
import { invalidateCoreQueries, queryKeys } from "../queries/index.js";
import {
  navigationGuardStore,
  useNavigationGuardStore,
  useWorkspaceStore,
  workspaceStore,
  type ToastAction,
} from "../stores/index.js";
import type {
  AccountItem,
  ConversationItem,
  CostSummary,
  DesktopAppMeta,
  GlobalConfig,
  HumanError,
  MoodResponse,
  PersonaItem,
  PersonasResponse,
  PresetItem,
  ProactiveResponse,
  StatusResponse,
} from "../types.js";
import { AccountDetailView } from "./AccountDetailView.js";
import { ConversationWorkbench } from "./ConversationWorkbench.js";
import { OnboardingWizard } from "./OnboardingWizard.js";
import { OverviewView } from "./OverviewView.js";
import { PresetListView } from "./PresetListView.js";
import { SettingsView } from "./SettingsView.js";
import { Btn, Card, type Translator } from "./ui.js";

export interface WorkspaceContentProps {
  t: Translator;
  locale: LocaleCode;
  platform: PlatformKind;
  viewLabel: Record<ViewKey, string>;
  status: StatusResponse | null;
  globalConfig: GlobalConfig | null;
  presets: PresetItem[];
  samplePersonas: Record<LocaleCode, PersonaItem> | null;
  appMeta: DesktopAppMeta | null;
  accounts: AccountItem[];
  currentAccount: AccountItem | null;
  conversations: ConversationItem[];
  memoryConversations: string[];
  personasData: PersonasResponse | null;
  proactiveData: ProactiveResponse | null;
  costData: CostSummary | null;
  moodData: MoodResponse | null;
  totalUnread: number;
  localizedStartError: HumanError | null;
  globalError: string;
  showOnboarding: boolean;
  retryBusy: boolean;
  onSelectLocale: (locale: LocaleCode) => void;
  onApplyView: (view: ViewKey) => void;
  onRefreshAll: (nextSelectedId?: string) => Promise<void>;
  onRefresh: () => void;
  onRetryConnection: () => void;
  onSaveMood: (value: number, reason: string) => Promise<void>;
  onOpenLogsForError: () => void;
  onOpenConversation: (convKey: string) => void;
  onToast: (
    message: string,
    tone?: "info" | "error",
    action?: ToastAction,
  ) => void;
}

/** Wires the active workspace route to Zustand UI state and query data. */
export function WorkspaceContent(props: WorkspaceContentProps) {
  const {
    t,
    locale,
    platform,
    viewLabel,
    status,
    globalConfig,
    presets,
    samplePersonas,
    appMeta,
    accounts,
    currentAccount,
    conversations,
    memoryConversations,
    personasData,
    proactiveData,
    costData,
    moodData,
    totalUnread,
    localizedStartError,
    globalError,
    showOnboarding,
    retryBusy,
    onSelectLocale,
    onApplyView,
    onRefreshAll,
    onRefresh,
    onRetryConnection,
    onSaveMood,
    onOpenLogsForError,
    onOpenConversation,
    onToast,
  } = props;

  const queryClient = useQueryClient();
  const view = useWorkspaceStore((state) => state.view);
  const addMode = useWorkspaceStore((state) => state.addMode);
  const overviewSubView = useWorkspaceStore((state) => state.overviewSubView);
  const detailAnchor = useWorkspaceStore((state) => state.detailAnchor);
  const requestedMemoryConv = useWorkspaceStore(
    (state) => state.requestedMemoryConv,
  );
  const batchRunning = useWorkspaceStore((state) => state.batchRunning);
  const pendingGuard = useNavigationGuardStore((state) => state.pending);

  const wizardMode = accounts.length === 0 ? "onboarding" : addMode;

  const toastWithLogs = (message: string) =>
    onToast(message, "error", {
      label: t("errorLogs"),
      onClick: onOpenLogsForError,
    });

  const handleDetailBack = () => {
    navigationGuardStore.getState().guard(() => {
      workspaceStore.getState().backToSummary();
      navigationGuardStore.getState().setDirty("detail", false);
    }, "detail");
  };

  const renderOverview = () => {
    if (showOnboarding) {
      return (
        <OnboardingWizard
          t={t}
          locale={locale}
          onSelectLocale={onSelectLocale}
          mode={wizardMode}
          presets={presets}
          defaultApiBase={
            globalConfig?.defaultApiBase ?? "https://api.mondchat.com"
          }
          defaultWorkspaceRoot={globalConfig?.workspaceRoot ?? ""}
          canDismiss={accounts.length > 0}
          onDismiss={() => workspaceStore.getState().setForceOnboarding(false)}
          onCreated={async (accId, startError) => {
            const ws = workspaceStore.getState();
            ws.setForceOnboarding(false);
            ws.backToSummary();
            navigationGuardStore.getState().setDirty("detail", false);
            ws.setCreatedStartError(
              startError ? { accountId: accId, error: startError } : null,
            );
            ws.selectAccount(accId);
            onApplyView("overview");
            onToast(t("accountCreatedConnecting"));
            await onRefreshAll(accId);
          }}
        />
      );
    }

    if (status === null) {
      return (
        <div className="jk-empty-state" role="alert">
          <div className="jk-empty-icon" aria-hidden="true">
            !
          </div>
          <h2>{t("unavailableTitle")}</h2>
          <p>{globalError || t("daemonDisconnected")}</p>
          <Btn kind="primary" onClick={onRefresh}>
            {t("retry")}
          </Btn>
        </div>
      );
    }

    if (!currentAccount) return null;

    if (overviewSubView === "detail") {
      return (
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
          pendingLeave={pendingGuard?.scope === "detail"}
          onDirtyChange={(dirty) =>
            navigationGuardStore.getState().setDirty("detail", dirty)
          }
          onDiscardLeave={() => navigationGuardStore.getState().resolve(true)}
          onStay={() => navigationGuardStore.getState().resolve(false)}
          onBack={handleDetailBack}
          onChanged={(nextId) => onRefreshAll(nextId)}
          onRemoved={async () => {
            workspaceStore.getState().backToSummary();
            navigationGuardStore.getState().setDirty("detail", false);
            await onRefreshAll();
            onToast(t("accountRemoved"));
          }}
          onToast={onToast}
          onSaveError={toastWithLogs}
        />
      );
    }

    return (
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
        onSaveMood={onSaveMood}
        onChanged={() => onRefreshAll()}
        onRetry={onRetryConnection}
        onOpenLogs={onOpenLogsForError}
        onOpenDetail={(anchor) => workspaceStore.getState().openDetail(anchor)}
        onOpenConnectionDrawer={() =>
          workspaceStore.getState().setConnectionDrawerOpen(true)
        }
        onOpenConversation={onOpenConversation}
        onRefresh={onRefresh}
        onActionError={toastWithLogs}
      />
    );
  };

  const renderConversations = () => {
    if (!currentAccount) {
      return (
        <Card title={viewLabel[view]} desc={t("viewEmptyNoAccount")}>
          <div className="jk-actions">
            <Btn kind="primary" small onClick={() => onApplyView("overview")}>
              {t("goConnect")}
            </Btn>
          </div>
        </Card>
      );
    }
    return (
      <ConversationWorkbench
        key={currentAccount.id}
        t={t}
        locale={locale}
        platform={platform}
        accountId={currentAccount.id}
        conversations={conversations}
        memoryConversations={memoryConversations}
        requestedConvKey={requestedMemoryConv}
        onClearRequested={() =>
          workspaceStore.getState().setRequestedMemoryConv("")
        }
        pendingLeave={pendingGuard?.scope === "workbench"}
        onDirtyChange={(dirty) =>
          navigationGuardStore.getState().setDirty("workbench", dirty)
        }
        onDiscardLeave={() => navigationGuardStore.getState().resolve(true)}
        onStay={() => navigationGuardStore.getState().resolve(false)}
        onRefresh={onRefresh}
        onOpenLogs={onOpenLogsForError}
        onToast={onToast}
        moodData={moodData}
        onSaveMood={onSaveMood}
      />
    );
  };

  const renderContent = () => {
    if (view === "overview") return renderOverview();
    if (view === "conversations") return renderConversations();
    if (view === "presets") {
      return (
        <PresetListView
          t={t}
          locale={locale}
          platform={platform}
          presets={presets}
          accounts={accounts}
          onChanged={() => onRefreshAll()}
          onToast={onToast}
        />
      );
    }
    return (
      <SettingsView
        t={t}
        locale={locale}
        onSelectLocale={onSelectLocale}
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
        pendingLeave={pendingGuard?.scope === "settings"}
        onDirtyChange={(dirty) =>
          navigationGuardStore.getState().setDirty("settings", dirty)
        }
        onDiscardLeave={() => navigationGuardStore.getState().resolve(true)}
        onStay={() => navigationGuardStore.getState().resolve(false)}
        onAppMetaChange={(next) =>
          queryClient.setQueryData(queryKeys.desktop.meta, next)
        }
        onSaved={() => invalidateCoreQueries(queryClient)}
        onSaveError={toastWithLogs}
      />
    );
  };

  return (
    <>
      {view === "conversations" ? (
        <div className="jk-page-head">
          <h1>{viewLabel[view]}</h1>
        </div>
      ) : null}
      {renderContent()}
    </>
  );
}
