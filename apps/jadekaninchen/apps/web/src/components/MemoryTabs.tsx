import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { apiRequest } from "../api.js";
import { matchesShortcut, type PlatformKind } from "../lib/shortcuts.js";
import type { MemoryFilesResponse, MemorySnippet } from "../types.js";
import { Btn, cx, Spinner, type Translator } from "./ui.js";

export type MemoryTabKey = "memory" | "summary" | "topics" | "recall";

const TABS: MemoryTabKey[] = ["memory", "summary", "topics", "recall"];
const TAB_LABEL = {
  memory: "tabMemory",
  summary: "tabSummary",
  topics: "tabTopics",
  recall: "tabRecall",
} as const;

export function MemoryTabs({
  t,
  platform,
  accountId,
  convKey,
  files,
  memoryMd,
  summaryMd,
  dirty,
  saving,
  onMemoryChange,
  onSummaryChange,
  onSave,
}: {
  t: Translator;
  platform: PlatformKind;
  accountId: string;
  convKey: string;
  files: MemoryFilesResponse;
  memoryMd: string;
  summaryMd: string;
  dirty: boolean;
  saving: boolean;
  onMemoryChange: (value: string) => void;
  onSummaryChange: (value: string) => void;
  onSave: () => void;
}) {
  const [tab, setTab] = useState<MemoryTabKey>("memory");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MemorySnippet[] | null>(null);
  const [recalling, setRecalling] = useState(false);
  const [recallError, setRecallError] = useState("");
  const [openTopic, setOpenTopic] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const topics = Object.entries(files.topics ?? {});
  const archiveMd = (files.archiveMd ?? "").trim();
  const saveShortcut = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (!matchesShortcut(event, { key: "s", primary: true }, platform)) return;
    event.preventDefault();
    if (dirty && !saving) onSave();
  };

  const selectTab = (next: MemoryTabKey) => {
    setTab(next);
    const index = TABS.indexOf(next);
    tabRefs.current[index]?.focus();
  };

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const index = TABS.indexOf(tab);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft")
      next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    else return;
    event.preventDefault();
    selectTab(TABS[next]);
  };

  const runRecall = async (raw?: string) => {
    const q = (raw ?? query).trim();
    if (!q || recalling) return;
    setQuery(q);
    setRecalling(true);
    setRecallError("");
    try {
      const qs = new URLSearchParams({ q, limit: "8" });
      const res = await apiRequest<{ snippets: MemorySnippet[] }>(
        `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(convKey)}/recall?${qs.toString()}`,
      );
      setResults(res.snippets ?? []);
    } catch (err) {
      setResults([]);
      setRecallError(err instanceof Error ? err.message : String(err));
    } finally {
      setRecalling(false);
    }
  };

  const examples = (
    <div className="jk-recall-examples">
      <Btn small onClick={() => void runRecall(t("recallExampleCoffee"))}>
        {t("recallExampleCoffee")}
      </Btn>
      <Btn small onClick={() => void runRecall(t("recallExampleWork"))}>
        {t("recallExampleWork")}
      </Btn>
      <Btn small onClick={() => void runRecall(t("recallExampleBirthday"))}>
        {t("recallExampleBirthday")}
      </Btn>
    </div>
  );

  return (
    <div className="jk-memory-tabs">
      <nav
        className="jk-tabs"
        role="tablist"
        aria-label={t("memoryTabsLabel")}
        onKeyDown={onTabKeyDown}
      >
        {TABS.map((key, index) => {
          const active = key === tab;
          const label =
            key === "topics" && topics.length > 0
              ? `${t(TAB_LABEL[key])} (${topics.length})`
              : t(TAB_LABEL[key]);
          return (
            <button
              key={key}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              className={cx("jk-tab", active && "is-active")}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          );
        })}
      </nav>

      {tab === "memory" ? (
        <label className="jk-editor-field">
          <span className="jk-field-label">{t("memoryFactsLabel")}</span>
          <textarea
            className="jk-textarea jk-editor-area"
            value={memoryMd}
            placeholder={t("memoryFactsPlaceholder")}
            spellCheck={false}
            onChange={(event) => onMemoryChange(event.target.value)}
            onKeyDown={saveShortcut}
          />
        </label>
      ) : null}

      {tab === "summary" ? (
        <label className="jk-editor-field">
          <span className="jk-field-label">{t("memorySummaryLabel")}</span>
          <textarea
            className="jk-textarea jk-editor-area"
            value={summaryMd}
            placeholder={t("memorySummaryPlaceholder")}
            spellCheck={false}
            onChange={(event) => onSummaryChange(event.target.value)}
            onKeyDown={saveShortcut}
          />
        </label>
      ) : null}

      {tab === "topics" ? (
        <div className="jk-topic-list">
          {topics.length === 0 && !archiveMd ? (
            <div className="jk-empty">{t("topicsEmpty")}</div>
          ) : null}
          {topics.map(([name, content]) => {
            const open = openTopic === name;
            return (
              <div className="jk-topic" key={name}>
                <button
                  type="button"
                  className="jk-topic-row"
                  aria-expanded={open}
                  onClick={() => setOpenTopic(open ? null : name)}
                >
                  <span className="jk-topic-chevron" aria-hidden="true">
                    ›
                  </span>
                  <code className="jk-mono jk-topic-name">topics/{name}</code>
                </button>
                {open ? (
                  <textarea
                    className="jk-textarea sm jk-topic-body"
                    readOnly
                    value={content}
                    spellCheck={false}
                  />
                ) : null}
              </div>
            );
          })}
          {archiveMd ? (
            <div className="jk-topic">
              <button
                type="button"
                className="jk-topic-row"
                aria-expanded={archiveOpen}
                onClick={() => setArchiveOpen((prev) => !prev)}
              >
                <span className="jk-topic-chevron" aria-hidden="true">
                  ›
                </span>
                <code className="jk-mono jk-topic-name">archive.md</code>
                <span className="jk-badge jk-topic-flag">{t("readOnly")}</span>
              </button>
              {archiveOpen ? (
                <textarea
                  className="jk-textarea sm jk-topic-body"
                  readOnly
                  value={files.archiveMd}
                  spellCheck={false}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "recall" ? (
        <div className="jk-recall">
          <div className="jk-recall-bar">
            <input
              className="jk-input"
              type="search"
              value={query}
              placeholder={t("memoryRecallPlaceholder")}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter" ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229
                ) {
                  return;
                }
                event.preventDefault();
                void runRecall();
              }}
            />
            <Btn
              kind="primary"
              disabled={!query.trim() || recalling}
              onClick={() => void runRecall()}
            >
              {recalling ? <Spinner size={11} label={t("busy")} /> : null}
              {t("memoryRecallBtn")}
            </Btn>
          </div>

          {recallError ? <p className="jk-error">{recallError}</p> : null}

          {results === null ? (
            <div className="jk-recall-empty">
              <span>{t("recallIdle")}</span>
              {examples}
            </div>
          ) : results.length === 0 ? (
            <div className="jk-recall-empty">
              <span>{t("recallNoResults")}</span>
              {examples}
            </div>
          ) : (
            <div className="jk-recall-results">
              {results.map((snippet, index) => (
                <div
                  className="jk-recall-row"
                  key={`${snippet.source}-${index}`}
                >
                  <span
                    className={cx(
                      "jk-badge",
                      snippet.source === "summary" && "ready",
                    )}
                  >
                    {snippet.source}
                  </span>
                  <span className="jk-recall-text" title={snippet.text}>
                    {snippet.text}
                  </span>
                  {typeof snippet.score === "number" ? (
                    <span className="jk-recall-score jk-num">
                      {snippet.score.toFixed(3)}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {saving ? (
        <p className="jk-note" role="status">
          <Spinner size={11} label={t("busy")} /> {t("busy")}
        </p>
      ) : null}
    </div>
  );
}
