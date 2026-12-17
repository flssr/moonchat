import { Btn, Spinner, type Translator } from "./ui.js";

/**
 * 32px status strip that sits directly under the top bar. It never overlays the
 * top bar controls and only renders when the current account (or the daemon)
 * reports an error.
 */
export function ErrorBanner({
  t,
  title,
  detail,
  retrying,
  onDetails,
  onLogs,
  onRetry,
}: {
  t: Translator;
  title: string;
  detail?: string;
  retrying?: boolean;
  onDetails?: () => void;
  onLogs: () => void;
  onRetry: () => void;
}) {
  return (
    <div className="jk-error-banner" role="alert">
      <span className="jk-error-banner-dot" aria-hidden="true" />
      <span className="jk-error-banner-title" title={detail || title}>
        {title}
      </span>
      <div className="jk-error-banner-actions">
        {onDetails ? (
          <Btn small onClick={onDetails}>
            {t("errorDetails")}
          </Btn>
        ) : null}
        <Btn small onClick={onLogs}>
          {t("errorLogs")}
        </Btn>
        <Btn small disabled={retrying} onClick={onRetry}>
          {retrying ? (
            <>
              <Spinner size={11} label={t("busy")} />
              {t("errorRetry")}
            </>
          ) : (
            t("errorRetry")
          )}
        </Btn>
      </div>
    </div>
  );
}
