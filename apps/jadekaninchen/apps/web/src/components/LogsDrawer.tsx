import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  assignLogKeys,
  buildLogExport,
  countLogLevels,
  filterKeyedLogs,
  LOG_FILTER_LEVELS,
  LOG_PAGE_SIZE,
  pageLogEntries,
  type LogLevelFilter,
} from "../lib/log-filter.js";
import { isEditableTarget } from "../lib/shortcuts.js";
import type { AccountItem, LogEntry } from "../types.js";
import { LogRow } from "./LogRow.js";
import { Btn, cx, Skeleton, type Translator } from "./ui.js";

function heightBounds(): { min: number; max: number } {
  const viewport = typeof window === "undefined" ? 600 : window.innerHeight;
  const cap = viewport * 0.45;
  return { min: Math.min(240, cap), max: Math.min(520, cap) };
}

/**
 * Bottom logs drawer. It is deliberately non-modal: the main column behind it
 * stays visible and scrollable, and it owns only the Esc / `/` keys that belong
 * to its own content. Data fetching and the 4s polling stay in App.
 */
export function LogsDrawer({
  t,
  open,
  accounts,
  logs,
  error,
  accountFilter,
  presetLevel,
  presetSeq,
  onAccountFilterChange,
  onRefresh,
  onClose,
  onCopied,
}: {
  t: Translator;
  open: boolean;
  accounts: AccountItem[];
  logs: LogEntry[] | null;
  error: string;
  accountFilter: string;
  presetLevel: LogLevelFilter;
  presetSeq: number;
  onAccountFilterChange: (id: string) => void;
  onRefresh: () => void;
  onClose: () => void;
  onCopied: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const scrollAnchorRef = useRef<number | null>(null);

  const [level, setLevel] = useState<LogLevelFilter>("all");
  const [keyword, setKeyword] = useState("");
  const [following, setFollowing] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [height, setHeight] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [limit, setLimit] = useState(LOG_PAGE_SIZE);

  const counts = useMemo(() => countLogLevels(logs ?? []), [logs]);
  const keyed = useMemo(() => assignLogKeys(logs ?? []), [logs]);
  const visible = useMemo(
    () => filterKeyedLogs(keyed, { level, keyword }),
    [keyed, level, keyword],
  );
  const page = useMemo(() => pageLogEntries(visible, limit), [visible, limit]);

  const toggleRow = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const copyLine = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        onCopied();
      } catch {
        // Clipboard permission denied: leave the raw block visible for manual copy.
      }
    },
    [onCopied],
  );

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    setFollowing(true);
    // Focus the drawer container, not the keyword box: stealing focus into an
    // input would blur whichever field the user was editing behind the drawer.
    panelRef.current?.focus();
    return () => {
      returnFocusRef.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open || presetSeq === 0) return;
    setLevel(presetLevel);
    // Only an explicit deep link (new presetSeq) overrides the user's filter.
  }, [open, presetLevel, presetSeq]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        if (document.activeElement === searchRef.current) {
          event.preventDefault();
          event.stopPropagation();
          searchRef.current?.blur();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === "/" && !isEditableTarget(event.target)) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !following) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [open, following, page.shown.length]);

  useEffect(() => {
    setLimit(LOG_PAGE_SIZE);
  }, [level, keyword, accountFilter]);

  // Loading an earlier page prepends rows; keep the viewport on the same line.
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    const el = listRef.current;
    if (anchor === null || !el) return;
    el.scrollTop += el.scrollHeight - anchor;
    scrollAnchorRef.current = null;
  }, [limit]);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const { min, max } = heightBounds();
      const next = drag.startHeight + (drag.startY - event.clientY);
      setHeight(Math.max(min, Math.min(max, next)));
    };
    const onUp = () => {
      dragRef.current = null;
      setDragging(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dragging]);

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    if (!panel) return;
    event.preventDefault();
    dragRef.current = {
      startY: event.clientY,
      startHeight: panel.getBoundingClientRect().height,
    };
    setDragging(true);
  };

  const onListScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setFollowing(distance <= 24);
  };

  const clearFilters = () => {
    setLevel("all");
    setKeyword("");
    if (accountFilter) onAccountFilterChange("");
  };

  const loadOlder = () => {
    const el = listRef.current;
    if (el) scrollAnchorRef.current = el.scrollHeight;
    setLimit((prev) => prev + LOG_PAGE_SIZE);
  };

  const exportLogs = () => {
    if (visible.length === 0) return;
    const text = buildLogExport(visible.map((item) => item.entry));
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `jadekaninchen-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.log`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (!open) return null;

  const levelLabel = (filter: LogLevelFilter): string =>
    filter === "all" ? t("logAllLevels") : filter.toUpperCase();

  return (
    <div
      ref={panelRef}
      className={cx("jk-logs-drawer", dragging && "is-resizing")}
      style={height === null ? undefined : { height }}
      role="dialog"
      aria-modal="false"
      aria-label={t("logTitle")}
      tabIndex={-1}
    >
      <div
        className="jk-logs-grip"
        title={t("logResize")}
        aria-hidden="true"
        onPointerDown={startResize}
      />

      <div className="jk-log-toolbar">
        <h2 className="jk-logs-title">{t("logTitle")}</h2>

        <div
          className="jk-segmented"
          role="group"
          aria-label={t("logLevelFilter")}
        >
          {LOG_FILTER_LEVELS.map((filter) => (
            <button
              key={filter}
              type="button"
              className={cx("jk-seg", level === filter && "is-active")}
              aria-pressed={level === filter}
              disabled={filter !== "all" && counts[filter] === 0}
              onClick={() => setLevel(filter)}
            >
              {levelLabel(filter)}
              <span className="jk-num">{counts[filter]}</span>
            </button>
          ))}
        </div>

        <select
          className="jk-select"
          aria-label={t("logAccountFilter")}
          value={accountFilter}
          onChange={(event) => onAccountFilterChange(event.target.value)}
        >
          <option value="">{t("logAllAccounts")}</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.label}
            </option>
          ))}
        </select>

        <input
          ref={searchRef}
          className="jk-input"
          type="search"
          value={keyword}
          placeholder={t("logSearchPlaceholder")}
          aria-label={t("logSearchPlaceholder")}
          onChange={(event) => setKeyword(event.target.value)}
        />

        <div className="jk-log-toolbar-spacer" />

        <Btn small onClick={() => setFollowing(true)}>
          {following ? t("logFollowOn") : t("logFollowOff")}
        </Btn>
        <Btn small disabled={visible.length === 0} onClick={exportLogs}>
          {t("logExport")}
        </Btn>
        <Btn small onClick={onRefresh}>
          {t("refresh")}
        </Btn>
        <Btn small ariaLabel={t("closeDrawer")} onClick={onClose}>
          {t("closeDrawer")}
        </Btn>
      </div>

      <div className="jk-log-list" ref={listRef} onScroll={onListScroll}>
        {error ? (
          <div className="jk-log-state" role="alert">
            <span>{t("logLoadFailed", { message: error })}</span>
            <Btn small onClick={onRefresh}>
              {t("retry")}
            </Btn>
          </div>
        ) : logs === null ? (
          <div
            className="jk-log-skeleton"
            role="status"
            aria-label={t("logLoading")}
          >
            {[0, 1, 2, 3, 4].map((row) => (
              <Skeleton key={row} height={27} />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <div className="jk-log-state">
            <span>
              {counts.all === 0 ? t("logEmptyAll") : t("logEmptyFiltered")}
            </span>
            {counts.all > 0 ? (
              <Btn small onClick={clearFilters}>
                {t("logClearFilters")}
              </Btn>
            ) : null}
          </div>
        ) : (
          <>
            {page.hidden > 0 ? (
              <button type="button" className="jk-log-more" onClick={loadOlder}>
                {t("logLoadOlder", { count: page.hidden })}
              </button>
            ) : null}
            {page.shown.map((item) => (
              <LogRow
                key={item.key}
                t={t}
                rowKey={item.key}
                entry={item.entry}
                expanded={expanded.has(item.key)}
                onToggle={toggleRow}
                onCopy={copyLine}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}
