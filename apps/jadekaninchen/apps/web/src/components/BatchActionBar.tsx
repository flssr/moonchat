import type { BatchProgress } from "../lib/batch-runner.js";
import { Btn, Spinner, type Translator } from "./ui.js";

function firstLine(message: string): string {
  return message.split("\n")[0];
}

export function BatchActionBar({
  t,
  selectedCount,
  progress,
  running,
  onStart,
  onStop,
  onClear,
  onDismissFailures,
  onOpenLogs,
}: {
  t: Translator;
  selectedCount: number;
  progress: BatchProgress | null;
  running: boolean;
  onStart: () => void;
  onStop: () => void;
  onClear: () => void;
  onDismissFailures: () => void;
  onOpenLogs: () => void;
}) {
  const failures = progress?.failures ?? [];
  const label = (() => {
    if (!progress) return null;
    if (running) {
      return t(
        progress.action === "start" ? "batchStarting" : "batchStopping",
        {
          done: progress.done,
          total: progress.total,
        },
      );
    }
    return t("batchDone", { done: progress.done, total: progress.total });
  })();

  return (
    <div className="jk-batch-wrap">
      {failures.length > 0 ? (
        <section
          className="jk-batch-failures"
          role="alert"
          aria-label={t("batchFailuresTitle", { count: failures.length })}
        >
          <div className="jk-batch-failures-head">
            <strong>
              {t("batchFailuresTitle", { count: failures.length })}
            </strong>
            <div className="jk-actions">
              <Btn small disabled={running} onClick={onOpenLogs}>
                {t("errorLogs")}
              </Btn>
              <Btn small disabled={running} onClick={onDismissFailures}>
                {t("batchCloseFailures")}
              </Btn>
            </div>
          </div>
          <ul>
            {failures.map((failure) => (
              <li key={failure.id}>
                <details className="jk-batch-failure" open>
                  <summary>
                    <strong>{failure.label}</strong>
                    <span>{firstLine(failure.error)}</span>
                  </summary>
                  {failure.error !== firstLine(failure.error) ? (
                    <pre>{failure.error}</pre>
                  ) : null}
                </details>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div
        className="jk-batch-bar"
        role="region"
        aria-label={t("batchBarLabel")}
      >
        <span className="jk-batch-count">
          {t("batchSelected", { count: selectedCount })}
        </span>
        {label ? (
          <span className="jk-num jk-batch-progress">
            {running ? <Spinner size={11} label={t("busy")} /> : null}
            {label}
          </span>
        ) : null}
        <div className="jk-batch-actions">
          <Btn
            small
            kind="primary"
            disabled={running || selectedCount === 0}
            onClick={onStart}
          >
            {t("batchStart", { count: selectedCount })}
          </Btn>
          <Btn small disabled={running || selectedCount === 0} onClick={onStop}>
            {t("batchStop", { count: selectedCount })}
          </Btn>
          <Btn small disabled={running} onClick={onClear}>
            {t("batchCancel")}
          </Btn>
        </div>
      </div>
    </div>
  );
}
