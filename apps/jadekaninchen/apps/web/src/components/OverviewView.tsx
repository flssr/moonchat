import { useState } from "react";
import type { DetailAnchor } from "../lib/account-detail-model.js";
import { formatNumber, type LocaleCode } from "../locale/index.js";
import type {
  AccountItem,
  ConversationItem,
  CostSummary,
  MoodResponse,
  PersonasResponse,
  PresetItem,
  ProactiveResponse,
} from "../types.js";
import { ActivationChecklist } from "./ActivationChecklist.js";
import {
  runConnectionAction,
  type ConnectionAction,
} from "./ConnectionDrawer.js";
import { MoodPopover } from "./MoodPopover.js";
import {
  Btn,
  Card,
  cx,
  formatClock,
  formatTime,
  Spinner,
  StateBadge,
  StateMachineBar,
  type Translator,
} from "./ui.js";

function activityMs(item: ConversationItem): number {
  const parsed = item.lastActivityAt
    ? Date.parse(item.lastActivityAt)
    : Number.NaN;
  if (!Number.isNaN(parsed)) return parsed;
  const seq = Number(item.latestSeq);
  return Number.isNaN(seq) ? 0 : seq;
}

export function OverviewView({
  t,
  locale,
  account,
  presets,
  personasData,
  conversations,
  totalUnread,
  cost,
  proactiveData,
  startError,
  retrying,
  batchRunning,
  moodData,
  onSaveMood,
  onChanged,
  onRetry,
  onOpenLogs,
  onOpenDetail,
  onOpenConnectionDrawer,
  onOpenConversation,
  onRefresh,
  onActionError,
}: {
  t: Translator;
  locale: LocaleCode;
  account: AccountItem;
  presets: PresetItem[];
  personasData: PersonasResponse | null;
  conversations: ConversationItem[];
  totalUnread: number;
  cost: CostSummary | null;
  proactiveData: ProactiveResponse | null;
  startError?: { title?: string; raw?: string } | null;
  retrying: boolean;
  batchRunning: boolean;
  moodData: MoodResponse | null;
  onSaveMood: (value: number, reason: string) => Promise<void>;
  onChanged: () => Promise<void>;
  onRetry: () => void;
  onOpenLogs: () => void;
  onOpenDetail: (anchor?: DetailAnchor) => void;
  onOpenConnectionDrawer: () => void;
  onOpenConversation: (convKey: string) => void;
  onRefresh: () => void;
  onActionError: (message: string) => void;
}) {
  const [busy, setBusy] = useState<ConnectionAction | "">("");
  const [error, setError] = useState("");

  const runtime = account.runtime;
  const stats = runtime.stats;
  const preset = presets.find((item) => item.id === account.presetId) ?? null;
  const workMode =
    preset?.type === "direct-llm" ? t("overviewModeLlm") : t("overviewModeAcp");
  const personaId = account.persona || "default";
  const activePersona = personasData?.personas.find(
    (item) => item.id === personaId,
  );
  const persona = activePersona?.name || personaId;

  const run = async (action: ConnectionAction) => {
    setBusy(action);
    setError("");
    try {
      await runConnectionAction(account.id, runtime.running, action);
      await onChanged();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      onActionError(message);
    } finally {
      setBusy("");
    }
  };

  const policy = account.groupPolicy;
  const whitelist = policy?.allowedRoomIds ?? [];
  const requireMention = policy?.requireMentionOrReply !== false;
  const maxReplies = policy?.maxConsecutiveAutoReplies ?? 3;
  const cooldownMin = Math.round((policy?.cooldownMs ?? 300_000) / 60_000);

  const proactive = proactiveData?.config ?? null;
  const tracked = Object.keys(
    proactiveData?.proactive?.conversations ?? {},
  ).length;
  const reminders = Object.values(
    proactiveData?.proactive?.conversations ?? {},
  ).reduce(
    (sum, conv) =>
      sum +
      (conv.reminders ?? []).filter((reminder) => !reminder.firedAt).length,
    0,
  );

  const recent = [...conversations]
    .sort((a, b) => activityMs(b) - activityMs(a))
    .slice(0, 5);

  return (
    <div className="jk-overview">
      <header className="jk-page-head jk-overview-head">
        <div className="jk-overview-title">
          <h1>{account.label}</h1>
          <div className="jk-config-chips">
            <span className="jk-badge" title={account.presetId}>
              {t("overviewChipPreset", {
                name: preset?.name ?? account.presetId,
              })}
            </span>
            <span className="jk-badge">
              {t("overviewChipMode", { name: workMode })}
            </span>
            <span className="jk-badge">
              {t("overviewChipPersona", { name: persona })}
            </span>
          </div>
        </div>
        <div className="jk-spacer" />
        <MoodPopover
          key={account.id}
          t={t}
          locale={locale}
          moodData={moodData}
          onSaveMood={onSaveMood}
        />
        <Btn small kind="primary" onClick={() => onOpenDetail()}>
          {t("overviewManage")}
        </Btn>
      </header>

      <ActivationChecklist
        key={account.id}
        t={t}
        locale={locale}
        account={account}
        conversations={conversations}
        retrying={retrying}
        startError={startError}
        onRetry={onRetry}
        onOpenLogs={onOpenLogs}
        onEditConfig={() => onOpenDetail()}
      />

      <div className="jk-stats">
        <div className="jk-stat">
          <b className="jk-num">{formatNumber(conversations.length, locale)}</b>
          <span>{t("statsConversations")}</span>
        </div>
        <div className="jk-stat">
          <b className="jk-num">{formatNumber(totalUnread, locale)}</b>
          <span>{t("statsUnread")}</span>
        </div>
        <div className="jk-stat">
          <b className="jk-num">
            {stats
              ? `${formatNumber(stats.inboundReceived, locale)} / ${formatNumber(stats.outboundSent, locale)}`
              : `${formatNumber(0, locale)} / ${formatNumber(0, locale)}`}
          </b>
          <span>{t("statsMessages")}</span>
        </div>
        <div className="jk-stat">
          <b className="jk-num">
            {cost
              ? `${formatNumber(cost.calls, locale)} / ${formatNumber(cost.dailyCallCap, locale)}`
              : formatNumber(0, locale)}
          </b>
          <span>{t("statsCost")}</span>
        </div>
      </div>

      <Card
        title={t("overviewConnectionTitle")}
        right={<StateBadge state={runtime.syncState} />}
        className="jk-connection-summary"
      >
        <StateMachineBar state={runtime.syncState} t={t} />
        <div className="jk-kv">
          <span>{t("apiAddress")}</span>
          <code className="jk-mono">{account.apiBase}</code>
        </div>
        <div className="jk-actions">
          <Btn
            kind="primary"
            small
            disabled={busy !== "" || batchRunning || runtime.running}
            onClick={() => void run("start")}
          >
            {busy === "start" ? <Spinner size={11} label={t("busy")} /> : null}
            {t("start")}
          </Btn>
          <Btn
            small
            disabled={busy !== "" || batchRunning || !runtime.running}
            onClick={() => void run("stop")}
          >
            {busy === "stop" ? <Spinner size={11} label={t("busy")} /> : null}
            {t("stop")}
          </Btn>
          <Btn
            small
            disabled={busy !== "" || batchRunning || !runtime.running}
            onClick={() => void run("restart")}
          >
            {busy === "restart" ? (
              <Spinner size={11} label={t("busy")} />
            ) : null}
            {t("restart")}
          </Btn>
          <Btn small onClick={onOpenConnectionDrawer}>
            {t("connectionDetails")}
          </Btn>
        </div>
        {error ? <p className="jk-error">{error}</p> : null}
      </Card>

      <div className="jk-overview-grid">
        <section className="jk-card jk-summary-card">
          <div className="jk-card-head">
            <h2>{t("chatTitle")}</h2>
            <div className="jk-spacer" />
            <Btn small onClick={() => onOpenDetail("policy")}>
              {t("overviewConfigure")}
            </Btn>
          </div>
          <p className="jk-summary-line">
            {requireMention
              ? t("overviewPolicyMentionOn")
              : t("overviewPolicyMentionOff")}
          </p>
          <p className="jk-summary-line">
            {whitelist.length > 0
              ? t("overviewPolicyRooms", {
                  count: formatNumber(whitelist.length, locale),
                })
              : t("overviewPolicyAllRooms")}
          </p>
          <p className="jk-summary-line jk-num">
            {t("overviewPolicyBreaker", {
              max: formatNumber(maxReplies, locale),
              minutes: formatNumber(cooldownMin, locale),
            })}
          </p>
        </section>

        <section className="jk-card jk-summary-card">
          <div className="jk-card-head">
            <h2>{t("proactiveTitle")}</h2>
            <div className="jk-spacer" />
            <Btn small onClick={() => onOpenDetail("policy")}>
              {t("overviewConfigure")}
            </Btn>
          </div>
          <p className="jk-summary-line">
            {proactive?.enabled === false
              ? t("overviewProactiveOff")
              : t("overviewProactiveOn", {
                  idle:
                    proactive?.idleMinutes !== undefined
                      ? formatNumber(proactive.idleMinutes, locale)
                      : "—",
                  quiet: proactive?.quietHours || "—",
                })}
          </p>
          <p className="jk-summary-line jk-num">
            {t("overviewProactiveTracked", {
              count: formatNumber(tracked, locale),
              reminders: formatNumber(reminders, locale),
            })}
          </p>
        </section>
      </div>

      <Card
        title={t("recentConversationsTitle")}
        right={
          <span className="jk-badge jk-num">
            {formatNumber(conversations.length, locale)}
          </span>
        }
        className="jk-recent-convs"
      >
        {recent.length === 0 ? (
          <div className="jk-recent-empty">
            <span>{t("recentConversationsEmpty")}</span>
            <Btn small onClick={onRefresh}>
              {t("refresh")}
            </Btn>
          </div>
        ) : (
          <div className="jk-recent-list">
            {recent.map((item) => (
              <button
                key={item.conversationKey}
                type="button"
                className="jk-recent-row"
                title={item.conversationKey}
                onClick={() => onOpenConversation(item.conversationKey)}
              >
                <span
                  className={cx(
                    "jk-badge",
                    item.conversationType === "room" && "ready",
                  )}
                >
                  {item.conversationType === "room"
                    ? t("convTypeRoom")
                    : t("convTypeDm")}
                </span>
                <span className="jk-recent-key jk-mono">
                  {item.conversationKey}
                </span>
                <time
                  className="jk-note jk-num"
                  title={formatTime(item.lastActivityAt, locale)}
                  dateTime={item.lastActivityAt ?? undefined}
                >
                  {formatClock(item.lastActivityAt, locale)}
                </time>
                {item.unreadCount > 0 ? (
                  <span className="jk-badge ready jk-num">
                    {t("convUnread", {
                      count: formatNumber(item.unreadCount, locale),
                    })}
                  </span>
                ) : (
                  <span />
                )}
                <span className="jk-recent-open">{t("recentOpen")}</span>
              </button>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
