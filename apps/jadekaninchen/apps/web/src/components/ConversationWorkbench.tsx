import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { apiRequest } from "../api.js";
import {
  ellipsizeKey,
  isMemoryDirty,
  mergeConversations,
} from "../lib/memory-model.js";
import { formatShortcutLabel, type PlatformKind } from "../lib/shortcuts.js";
import {
  formatNumber,
  formatRelativeTimeByLocale,
  type LocaleCode,
} from "../locale/index.js";
import type {
  ConversationItem,
  MemoryFilesResponse,
  MoodResponse,
} from "../types.js";
import { MemoryTabs } from "./MemoryTabs.js";
import { MoodPopover } from "./MoodPopover.js";
import {
  Btn,
  CopyBtn,
  cx,
  InlineConfirm,
  Skeleton,
  Spinner,
  type ToastAction,
  type Translator,
} from "./ui.js";

interface Baseline {
  memoryMd: string;
  summaryMd: string;
}

export function ConversationWorkbench({
  t,
  locale,
  platform,
  accountId,
  conversations,
  memoryConversations,
  requestedConvKey,
  onClearRequested,
  pendingLeave,
  onDirtyChange,
  onDiscardLeave,
  onStay,
  onRefresh,
  onOpenLogs,
  onToast,
  moodData,
  onSaveMood,
}: {
  t: Translator;
  locale: LocaleCode;
  platform: PlatformKind;
  accountId: string;
  conversations: ConversationItem[];
  memoryConversations: string[];
  requestedConvKey: string;
  onClearRequested: () => void;
  /** A view/account switch is held by App until the draft is discarded. */
  pendingLeave: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onDiscardLeave: () => void;
  onStay: () => void;
  onRefresh: () => void;
  onOpenLogs: () => void;
  onToast: (
    message: string,
    tone?: "info" | "error",
    action?: ToastAction,
  ) => void;
  moodData: MoodResponse | null;
  onSaveMood: (value: number, reason: string) => Promise<void>;
}) {
  const merged = useMemo(
    () => mergeConversations(conversations, memoryConversations),
    [conversations, memoryConversations],
  );

  const [selectedKey, setSelectedKey] = useState(() => {
    const requested = requestedConvKey.trim();
    return requested || merged[0]?.key || "";
  });
  const [files, setFiles] = useState<MemoryFilesResponse | null>(null);
  const [memoryMd, setMemoryMd] = useState("");
  const [summaryMd, setSummaryMd] = useState("");
  const [baseline, setBaseline] = useState<Baseline | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [customKey, setCustomKey] = useState("");
  const [listCollapsed, setListCollapsed] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const loadSeqRef = useRef(0);
  const listRef = useRef<HTMLUListElement | null>(null);

  const dirty = baseline
    ? isMemoryDirty({ memoryMd, summaryMd }, baseline)
    : false;
  const selected = merged.find((row) => row.key === selectedKey) ?? null;
  const firstKey = merged[0]?.key ?? "";

  const reportDraft = useCallback(
    (nextMemory: string, nextSummary: string) => {
      if (!baseline) {
        onDirtyChange(false);
        return;
      }
      onDirtyChange(
        isMemoryDirty(
          { memoryMd: nextMemory, summaryMd: nextSummary },
          baseline,
        ),
      );
    },
    [baseline, onDirtyChange],
  );

  const openConversation = useCallback(
    (key: string) => {
      const clean = key.trim();
      if (!clean || clean === selectedKey) return;
      if (pendingSwitch || pendingLeave) return;
      if (dirty) {
        setPendingSwitch(clean);
        return;
      }
      setSaveError("");
      setSelectedKey(clean);
    },
    [dirty, pendingLeave, pendingSwitch, selectedKey],
  );

  // The overview's "recent conversation" row lands here with a key to select.
  useEffect(() => {
    const requested = requestedConvKey.trim();
    if (!requested) return;
    onClearRequested();
    if (requested === selectedKey) return;
    if (dirty) {
      setPendingSwitch(requested);
      return;
    }
    setSelectedKey(requested);
  }, [requestedConvKey]);

  // Data may arrive after the first render (account detail poll); pick the first row once.
  useEffect(() => {
    if (selectedKey || !firstKey) return;
    setSelectedKey(firstKey);
  }, [firstKey, selectedKey]);

  // Load only when the selected key changes. Parent polling updates list metadata
  // in place and must never overwrite the draft being edited.
  useEffect(() => {
    if (!selectedKey) return;
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setLoading(true);
    setLoadError("");
    setSaveError("");
    setFiles(null);
    setMemoryMd("");
    setSummaryMd("");
    setBaseline(null);
    onDirtyChange(false);

    apiRequest<MemoryFilesResponse>(
      `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(selectedKey)}`,
    )
      .then((res) => {
        if (seq !== loadSeqRef.current) return;
        const nextFiles: MemoryFilesResponse = {
          conversationKey: res.conversationKey ?? selectedKey,
          memoryMd: res.memoryMd ?? "",
          summaryMd: res.summaryMd ?? "",
          archiveMd: res.archiveMd ?? "",
          topics: res.topics ?? {},
          rawCount: res.rawCount ?? 0,
        };
        setFiles(nextFiles);
        setMemoryMd(nextFiles.memoryMd);
        setSummaryMd(nextFiles.summaryMd);
        setBaseline({
          memoryMd: nextFiles.memoryMd,
          summaryMd: nextFiles.summaryMd,
        });
        onDirtyChange(false);
      })
      .catch((err) => {
        if (seq !== loadSeqRef.current) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === loadSeqRef.current) setLoading(false);
      });
  }, [accountId, onDirtyChange, reloadNonce, selectedKey]);

  const handleSave = useCallback(async () => {
    if (!selectedKey || !dirty || saving) return;
    setSaving(true);
    setSaveError("");
    try {
      const saved = await apiRequest<MemoryFilesResponse>(
        `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(selectedKey)}`,
        { method: "PUT", body: { memoryMd, summaryMd } },
      );
      const nextFiles: MemoryFilesResponse = {
        conversationKey: saved.conversationKey ?? selectedKey,
        memoryMd: saved.memoryMd ?? memoryMd,
        summaryMd: saved.summaryMd ?? summaryMd,
        archiveMd: saved.archiveMd ?? files?.archiveMd ?? "",
        topics: saved.topics ?? files?.topics ?? {},
        rawCount: saved.rawCount ?? files?.rawCount ?? 0,
      };
      setFiles(nextFiles);
      setMemoryMd(nextFiles.memoryMd);
      setSummaryMd(nextFiles.summaryMd);
      setBaseline({
        memoryMd: nextFiles.memoryMd,
        summaryMd: nextFiles.summaryMd,
      });
      setPendingSwitch(null);
      onDirtyChange(false);
      onToast(t("memorySaved"));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveError(message);
      onToast(message, "error", { label: t("errorLogs"), onClick: onOpenLogs });
    } finally {
      setSaving(false);
    }
  }, [
    accountId,
    dirty,
    files,
    memoryMd,
    onDirtyChange,
    onOpenLogs,
    onToast,
    saving,
    selectedKey,
    summaryMd,
    t,
  ]);

  const confirmDiscard = () => {
    if (pendingLeave) {
      onDiscardLeave();
      return;
    }
    const target = pendingSwitch;
    setPendingSwitch(null);
    if (target) {
      setSaveError("");
      setSelectedKey(target);
    }
  };

  const confirmStay = () => {
    if (pendingLeave) {
      onStay();
      return;
    }
    setPendingSwitch(null);
  };

  const relativeLabel = (ts: string | null): string =>
    formatRelativeTimeByLocale(ts, locale);

  const rawCount = files?.rawCount ?? selected?.rawCount ?? 0;
  const seqMeta = selected
    ? t("convSeqMeta", {
        read: selected.lastReadSeq,
        latest: selected.latestSeq,
        raw: rawCount,
      })
    : rawCount > 0
      ? t("convSeqMetaRaw", { raw: rawCount })
      : "";

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>(".jk-conv-row") ??
        [],
    );
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === "ArrowDown"
        ? Math.min(rows.length - 1, index + 1)
        : Math.max(0, index - 1);
    rows[next]?.focus();
  };

  return (
    <div className={cx("jk-workbench", listCollapsed && "is-list-collapsed")}>
      <aside className="jk-conv-list" aria-label={t("convListTitle")}>
        <div className="jk-conv-list-head">
          <span className="jk-conv-list-title">{t("convListTitle")}</span>
          <span className="jk-badge jk-num">
            {formatNumber(merged.length, locale)}
          </span>
          <span className="jk-spacer" />
          <Btn
            small
            title={t("refresh")}
            ariaLabel={t("refresh")}
            onClick={onRefresh}
          >
            ↻
          </Btn>
          <Btn
            small
            title={t("convListCollapse")}
            ariaLabel={t("convListCollapse")}
            onClick={() => setListCollapsed(true)}
          >
            «
          </Btn>
        </div>

        {merged.length === 0 ? (
          <div className="jk-conv-empty">
            <span>{t("convListEmpty")}</span>
            <Btn small onClick={onRefresh}>
              {t("refresh")}
            </Btn>
          </div>
        ) : (
          <ul className="jk-conv-rows" ref={listRef} onKeyDown={onListKeyDown}>
            {merged.map((row) => {
              const active = row.key === selectedKey;
              return (
                <li key={row.key}>
                  <button
                    type="button"
                    className={cx("jk-conv-row", active && "is-active")}
                    aria-current={active ? "true" : undefined}
                    title={row.key}
                    onClick={() => openConversation(row.key)}
                  >
                    <span className="jk-conv-row-top">
                      <span
                        className={cx(
                          "jk-badge",
                          row.type === "room" && "ready",
                        )}
                      >
                        {row.type === "room"
                          ? t("convTypeRoom")
                          : t("convTypeDm")}
                      </span>
                      <code className="jk-conv-key jk-mono">
                        {ellipsizeKey(row.key)}
                      </code>
                    </span>
                    <span className="jk-conv-row-bottom">
                      <time
                        className="jk-conv-time jk-num"
                        dateTime={row.lastActivityAt ?? undefined}
                      >
                        {relativeLabel(row.lastActivityAt)}
                      </time>
                      <span className="jk-conv-badges">
                        {row.unreadCount > 0 ? (
                          <span
                            className="jk-badge ready jk-num"
                            title={t("convUnread", {
                              count: formatNumber(row.unreadCount, locale),
                            })}
                          >
                            {formatNumber(row.unreadCount, locale)}
                          </span>
                        ) : null}
                        {row.inFlight ? (
                          <span className="jk-badge live">
                            {t("convInFlightShort")}
                          </span>
                        ) : null}
                        {row.isBacklog ? (
                          <span className="jk-badge warn">
                            {t("convBacklogShort")}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <form
          className="jk-conv-custom"
          onSubmit={(event) => {
            event.preventDefault();
            const key = customKey.trim();
            if (!key) return;
            setCustomKey("");
            openConversation(key);
          }}
        >
          <input
            className="jk-input"
            value={customKey}
            aria-label={t("convCustomPlaceholder")}
            placeholder={t("convCustomPlaceholder")}
            onChange={(event) => setCustomKey(event.target.value)}
          />
          <Btn type="submit" small disabled={!customKey.trim()}>
            {t("convCustomOpen")}
          </Btn>
        </form>
      </aside>

      <section className="jk-conv-detail">
        <header className="jk-conv-detail-head">
          {listCollapsed ? (
            <Btn
              small
              title={t("convListExpand")}
              ariaLabel={t("convListExpand")}
              onClick={() => setListCollapsed(false)}
            >
              »
            </Btn>
          ) : null}
          <code className="jk-conv-detail-key jk-mono" title={selectedKey}>
            {selectedKey || "—"}
          </code>
          {seqMeta ? (
            <span className="jk-conv-detail-meta jk-num">{seqMeta}</span>
          ) : null}
          {selected?.acpSessionId ? (
            <CopyBtn
              text={selected.acpSessionId}
              label={ellipsizeKey(selected.acpSessionId, 10)}
              copiedLabel={t("copied")}
              title={`${t("convSessionCopy")}: ${selected.acpSessionId}`}
            />
          ) : null}
          <div className="jk-conv-head-actions" data-slot="mood">
            <MoodPopover
              t={t}
              locale={locale}
              moodData={moodData}
              onSaveMood={onSaveMood}
            />
            {dirty ? (
              <span
                className="jk-dirty-dot"
                title={t("settingsUnsaved")}
                aria-label={t("settingsUnsaved")}
              />
            ) : null}
            <Btn
              small
              kind="primary"
              disabled={!selectedKey || !dirty || saving || loading}
              title={`${t("memorySave")} (${formatShortcutLabel("s", platform)})`}
              onClick={() => void handleSave()}
            >
              {saving ? <Spinner size={11} label={t("busy")} /> : null}
              {t("memorySave")}
            </Btn>
          </div>
        </header>

        {pendingLeave || pendingSwitch ? (
          <InlineConfirm
            message={t("workbenchDirtyConfirm")}
            confirmLabel={t("workbenchDiscard")}
            cancelLabel={t("workbenchStay")}
            focusCancel
            onConfirm={confirmDiscard}
            onCancel={confirmStay}
          />
        ) : null}

        {saveError ? (
          <p className="jk-error" role="alert">
            {saveError}
          </p>
        ) : null}

        {loading ? (
          <div
            className="jk-editor-skeleton"
            role="status"
            aria-label={t("workbenchLoading")}
          >
            <Skeleton height={16} width="38%" />
            <Skeleton height={14} width="96%" />
            <Skeleton height={14} width="88%" />
            <Skeleton height={14} width="93%" />
            <Skeleton height={14} width="72%" />
            <Skeleton height={14} width="84%" />
          </div>
        ) : loadError ? (
          <div className="jk-empty jk-conv-load-error" role="alert">
            <span>{t("workbenchLoadFailed", { message: loadError })}</span>
            <Btn small onClick={() => setReloadNonce((prev) => prev + 1)}>
              {t("retry")}
            </Btn>
          </div>
        ) : files ? (
          <MemoryTabs
            key={selectedKey}
            t={t}
            platform={platform}
            accountId={accountId}
            convKey={selectedKey}
            files={files}
            memoryMd={memoryMd}
            summaryMd={summaryMd}
            dirty={dirty}
            saving={saving}
            onMemoryChange={(value) => {
              setMemoryMd(value);
              reportDraft(value, summaryMd);
            }}
            onSummaryChange={(value) => {
              setSummaryMd(value);
              reportDraft(memoryMd, value);
            }}
            onSave={() => void handleSave()}
          />
        ) : (
          <div className="jk-empty">{t("workbenchNoSelection")}</div>
        )}
      </section>
    </div>
  );
}
