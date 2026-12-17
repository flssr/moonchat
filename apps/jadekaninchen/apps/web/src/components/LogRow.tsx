import { memo } from "react";
import {
  formatLogLine,
  formatLogTime,
  redactSecrets,
} from "../lib/log-filter.js";
import type { LogEntry } from "../types.js";
import { Btn, cx, type Translator } from "./ui.js";

/**
 * One 28px log row. The entry object is rebuilt from JSON on every 4s poll, so
 * the memo comparator compares the content fingerprint (`rowKey`) instead of
 * object identity; unchanged rows skip rendering entirely.
 */
function LogRowBase({
  t,
  rowKey,
  entry,
  expanded,
  onToggle,
  onCopy,
}: {
  t: Translator;
  rowKey: string;
  entry: LogEntry;
  expanded: boolean;
  onToggle: (key: string) => void;
  onCopy: (text: string) => void;
}) {
  const line = formatLogLine(entry);
  return (
    <div
      className={cx(
        "jk-log-row",
        `is-${entry.level}`,
        expanded && "is-expanded",
      )}
    >
      <button
        type="button"
        className="jk-log-line"
        aria-expanded={expanded}
        title={line}
        onClick={() => onToggle(rowKey)}
      >
        <span className="jk-log-time jk-num">{formatLogTime(entry.ts)}</span>
        <span className="jk-log-level">{entry.level.toUpperCase()}</span>
        <span className="jk-log-scope" title={entry.scope}>
          {entry.scope}
        </span>
        <span className="jk-log-msg">{redactSecrets(entry.message)}</span>
      </button>
      {expanded ? (
        <div className="jk-log-raw">
          <pre>{line}</pre>
          <Btn small onClick={() => onCopy(line)}>
            {t("logCopyLine")}
          </Btn>
        </div>
      ) : null}
    </div>
  );
}

export const LogRow = memo(
  LogRowBase,
  (prev, next) =>
    prev.rowKey === next.rowKey &&
    prev.expanded === next.expanded &&
    prev.t === next.t &&
    prev.onToggle === next.onToggle &&
    prev.onCopy === next.onCopy,
);
