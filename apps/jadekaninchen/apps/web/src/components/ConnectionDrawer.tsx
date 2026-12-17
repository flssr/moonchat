import { useState } from "react";
import { apiRequest } from "../api.js";
import type { LocaleCode } from "../locale/index.js";
import type { AccountItem } from "../types.js";
import {
  Btn,
  Drawer,
  formatTime,
  localizeHumanError,
  Spinner,
  StateBadge,
  StateMachineBar,
  type Translator,
} from "./ui.js";

export type ConnectionAction = "start" | "stop" | "restart";

/** Shared by the drawer buttons and the top error banner retry action. */
export async function runConnectionAction(
  accountId: string,
  running: boolean,
  action: ConnectionAction,
): Promise<void> {
  const encoded = encodeURIComponent(accountId);
  if (action === "restart") {
    if (running) {
      await apiRequest(`/api/accounts/${encoded}/stop`, { method: "POST" });
    }
    await apiRequest(`/api/accounts/${encoded}/start`, { method: "POST" });
    return;
  }
  await apiRequest(`/api/accounts/${encoded}/${action}`, { method: "POST" });
}

export function ConnectionDrawer({
  t,
  locale,
  open,
  account,
  globalError,
  onClose,
  onChanged,
  onOpenLogs,
}: {
  t: Translator;
  locale: LocaleCode;
  open: boolean;
  account: AccountItem | null;
  globalError?: string;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onOpenLogs: () => void;
}) {
  const [busy, setBusy] = useState<ConnectionAction | "">("");
  const [error, setError] = useState("");
  const [retrying, setRetrying] = useState(false);

  const runtime = account?.runtime;
  const human = localizeHumanError(runtime?.humanError, t);

  const run = async (action: ConnectionAction) => {
    if (!account) return;
    setBusy(action);
    setError("");
    try {
      await runConnectionAction(account.id, runtime?.running ?? false, action);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const retryDaemon = async () => {
    setRetrying(true);
    setError("");
    try {
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <Drawer
      open={open}
      title={t("connectionDetails")}
      width={320}
      onClose={onClose}
      closeLabel={t("closeDrawer")}
      footer={
        account ? (
          <div className="jk-actions">
            <Btn
              kind="primary"
              disabled={busy !== "" || runtime?.running === true}
              onClick={() => void run("start")}
            >
              {busy === "start" ? (
                <>
                  <Spinner size={11} label={t("busy")} />
                  {t("start")}
                </>
              ) : (
                t("start")
              )}
            </Btn>
            <Btn
              disabled={busy !== "" || runtime?.running !== true}
              onClick={() => void run("stop")}
            >
              {busy === "stop" ? (
                <>
                  <Spinner size={11} label={t("busy")} />
                  {t("stop")}
                </>
              ) : (
                t("stop")
              )}
            </Btn>
            <Btn
              disabled={busy !== "" || runtime?.running !== true}
              onClick={() => void run("restart")}
            >
              {busy === "restart" ? (
                <>
                  <Spinner size={11} label={t("busy")} />
                  {t("restart")}
                </>
              ) : (
                t("restart")
              )}
            </Btn>
            <Btn onClick={onOpenLogs}>{t("errorLogs")}</Btn>
          </div>
        ) : (
          <div className="jk-actions">
            <Btn
              kind="primary"
              disabled={retrying}
              onClick={() => void retryDaemon()}
            >
              {retrying ? (
                <>
                  <Spinner size={11} label={t("busy")} />
                  {t("retry")}
                </>
              ) : (
                t("retry")
              )}
            </Btn>
            <Btn onClick={onOpenLogs}>{t("errorLogs")}</Btn>
          </div>
        )
      }
    >
      {account && runtime ? (
        <>
          <div className="jk-drawer-status">
            <StateBadge state={runtime.syncState} />
            <span className="jk-note">
              {runtime.running ? t("running") : t("stopped")}
            </span>
          </div>
          <StateMachineBar state={runtime.syncState} t={t} />

          {human ? (
            <div className="jk-error-box" role="alert">
              <strong>
                [{human.category}] {human.title}
              </strong>
              <div>{human.suggestion}</div>
              <div className="raw">{human.raw}</div>
              {runtime.lastErrorAt ? (
                <span className="jk-note">
                  {formatTime(runtime.lastErrorAt, locale)}
                </span>
              ) : null}
            </div>
          ) : runtime.lastError ? (
            <div className="jk-error-box" role="alert">
              <strong>{t("lastError")}</strong>
              <div className="raw">{runtime.lastError}</div>
            </div>
          ) : (
            <p className="jk-note">{t("connectionNoError")}</p>
          )}

          <div className="jk-kv">
            <span>{t("apiAddress")}</span>
            <code className="jk-mono">{account.apiBase}</code>
          </div>
          <div className="jk-kv">
            <span>{t("platformId")}</span>
            <code className="jk-mono">
              {runtime.platformAccountId || "—"}
              {runtime.displayName ? ` (${runtime.displayName})` : ""}
            </code>
          </div>
          <div className="jk-kv">
            <span>{t("startedAt")}</span>
            <span className="jk-mono">
              {formatTime(runtime.startedAt, locale)}
            </span>
          </div>
          <div className="jk-kv">
            <span>{t("lastErrorAt")}</span>
            <span className="jk-mono">
              {formatTime(runtime.lastErrorAt, locale)}
            </span>
          </div>

          {error ? <p className="jk-error">{error}</p> : null}
        </>
      ) : (
        <>
          <div className="jk-error-box" role="alert">
            <strong>{t("daemonDisconnected")}</strong>
            {globalError ? <div className="raw">{globalError}</div> : null}
          </div>
          <div className="jk-kv">
            <span>{t("serviceAddress")}</span>
            <code className="jk-mono">{window.location.origin}</code>
          </div>
          <p className="jk-note">{t("daemonDisconnectedHint")}</p>
          {error ? <p className="jk-error">{error}</p> : null}
        </>
      )}
    </Drawer>
  );
}
