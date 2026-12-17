import { useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { apiRequest } from "../api.js";
import {
  countPresetUsage,
  copyPresetDraft,
  emptyPresetDraft,
  groupPresets,
  PRESET_GROUPS,
  presetCommandLine,
  presetUsageCount,
  presetToDraft,
  type PresetDraft,
} from "../lib/preset-model.js";
import type { PlatformKind } from "../lib/shortcuts.js";
import { formatNumber, type LocaleCode } from "../locale/index.js";
import type { AccountItem, PresetItem } from "../types.js";
import { PresetDrawer, type PresetDrawerMode } from "./PresetDrawer.js";
import { Btn, CopyBtn, cx, InlineConfirm, type Translator } from "./ui.js";

interface DrawerState {
  key: number;
  mode: PresetDrawerMode;
  draft: PresetDraft;
  baseline: PresetDraft;
  hasApiKey: boolean;
}

interface PresetNotice {
  message: string;
  tone: "info" | "warn";
}

export function PresetListView({
  t,
  locale,
  platform,
  presets,
  accounts,
  onChanged,
  onToast,
}: {
  t: Translator;
  locale: LocaleCode;
  platform: PlatformKind;
  presets: PresetItem[];
  accounts: AccountItem[];
  onChanged: () => Promise<void>;
  onToast: (message: string, tone?: "info" | "error") => void;
}) {
  const [drawer, setDrawer] = useState<DrawerState | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState("");
  const [notice, setNotice] = useState<PresetNotice | null>(null);
  const [error, setError] = useState("");
  const drawerSeqRef = useRef(0);

  const usage = countPresetUsage(accounts);
  const groups = groupPresets(presets);

  const openDrawer = (
    mode: PresetDrawerMode,
    draft: PresetDraft,
    baseline: PresetDraft,
    hasApiKey: boolean,
  ) => {
    drawerSeqRef.current += 1;
    setDrawer({ key: drawerSeqRef.current, mode, draft, baseline, hasApiKey });
    setError("");
  };

  const openNew = () => {
    const draft = emptyPresetDraft("acp");
    openDrawer("new", draft, emptyPresetDraft("acp"), false);
  };

  const openEdit = (preset: PresetItem) => {
    openDrawer(
      "edit",
      presetToDraft(preset),
      presetToDraft(preset),
      preset.type === "direct-llm" && Boolean(preset.hasApiKey),
    );
  };

  const openCopy = (preset: PresetItem) => {
    const draft = copyPresetDraft(
      preset,
      presets.map((item) => item.id),
    );
    openDrawer("copy", draft, emptyPresetDraft(draft.type), false);
  };

  const handleDelete = async (preset: PresetItem) => {
    setDeletingId(preset.id);
    setError("");
    const usedBy = presetUsageCount(accounts, preset.id);
    try {
      await apiRequest(`/api/presets/${encodeURIComponent(preset.id)}`, {
        method: "DELETE",
      });
      setConfirmingDelete(null);
      const message =
        usedBy > 0
          ? t("presetDeletedInUse", { name: preset.name, count: usedBy })
          : t("presetDeleted");
      setNotice({ message, tone: usedBy > 0 ? "warn" : "info" });
      onToast(message);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId("");
    }
  };

  const rowOpensDrawer = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (
      (event.target as HTMLElement).closest(
        "button, a, input, select, textarea",
      )
    )
      return;
    const preset = presets.find(
      (item) => item.id === (event.currentTarget as HTMLElement).dataset.id,
    );
    if (preset) openEdit(preset);
  };

  return (
    <div className="jk-preset-view">
      <header className="jk-page-head jk-preset-head">
        <div className="jk-preset-head-text">
          <h1>{t("navPresets")}</h1>
          <p className="jk-desc">{t("presetsDesc")}</p>
        </div>
        <div className="jk-spacer" />
        <Btn kind="primary" onClick={openNew}>
          {t("presetAdd")}
        </Btn>
      </header>

      {notice ? (
        <div
          className={cx("jk-callout", notice.tone === "warn" && "warn")}
          role="status"
        >
          <span aria-hidden="true">{notice.tone === "warn" ? "!" : "✓"}</span>
          <span>{notice.message}</span>
        </div>
      ) : null}
      {error ? (
        <p className="jk-error" role="alert">
          {error}
        </p>
      ) : null}

      {presets.length === 0 ? (
        <div className="jk-preset-empty">
          <h2>{t("presetEmptyTitle")}</h2>
          <p className="jk-desc">{t("presetEmptyDesc")}</p>
          <Btn kind="primary" onClick={openNew}>
            {t("presetEmptyAdd")}
          </Btn>
        </div>
      ) : (
        PRESET_GROUPS.map((group) => {
          const items = groups[group.type];
          return (
            <section className="jk-preset-group" key={group.type}>
              <header className="jk-preset-group-head">
                <h2>{t(group.titleKey)}</h2>
                <span className="jk-badge">
                  {formatNumber(items.length, locale)}
                </span>
                <span className="jk-note">{t(group.descKey)}</span>
              </header>

              {items.length === 0 ? (
                <p className="jk-preset-empty-row">{t("presetGroupEmpty")}</p>
              ) : (
                <div className="jk-preset-list">
                  {items.map((preset) => {
                    const usedBy = usage[preset.id] ?? 0;
                    const command = presetCommandLine(preset);
                    const confirming = confirmingDelete === preset.id;
                    return (
                      <div
                        key={preset.id}
                        className={cx(
                          "jk-preset-row",
                          confirming && "is-confirming",
                        )}
                        data-id={preset.id}
                        onClick={confirming ? undefined : rowOpensDrawer}
                      >
                        {confirming ? (
                          <InlineConfirm
                            message={
                              usedBy > 0
                                ? t("presetDeleteConfirmCount", {
                                    name: preset.name,
                                    count: usedBy,
                                  })
                                : t("presetDeleteConfirmUnused", {
                                    name: preset.name,
                                  })
                            }
                            confirmLabel={
                              deletingId === preset.id
                                ? t("busy")
                                : t("presetDeleteAction")
                            }
                            cancelLabel={t("cancel")}
                            busy={deletingId === preset.id}
                            focusCancel
                            onConfirm={() => void handleDelete(preset)}
                            onCancel={() => setConfirmingDelete(null)}
                          />
                        ) : (
                          <>
                            <div className="jk-preset-main">
                              <strong className="jk-ellipsis">
                                {preset.name}
                              </strong>
                              <span className="jk-note jk-ellipsis">
                                {preset.description || preset.id}
                              </span>
                            </div>

                            <div className="jk-preset-command">
                              <code
                                className="jk-mono jk-ellipsis"
                                title={command}
                              >
                                {command}
                              </code>
                              <CopyBtn
                                text={command}
                                label={t("presetCopyCommand")}
                                copiedLabel={t("copied")}
                                title={command}
                              />
                            </div>

                            <div className="jk-preset-row-actions">
                              <span
                                className={cx("jk-badge", usedBy > 0 && "ok")}
                              >
                                {t("presetUsage", {
                                  count: formatNumber(usedBy, locale),
                                })}
                              </span>
                              <Btn small onClick={() => openEdit(preset)}>
                                {t("edit")}
                              </Btn>
                              <Btn small onClick={() => openCopy(preset)}>
                                {t("presetCopy")}
                              </Btn>
                              <Btn
                                kind="danger"
                                small
                                disabled={deletingId !== ""}
                                onClick={() => {
                                  setConfirmingDelete(preset.id);
                                  setNotice(null);
                                }}
                              >
                                {t("delete")}
                              </Btn>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })
      )}

      {drawer ? (
        <PresetDrawer
          key={drawer.key}
          t={t}
          platform={platform}
          mode={drawer.mode}
          initialDraft={drawer.draft}
          baseline={drawer.baseline}
          hasApiKey={drawer.hasApiKey}
          onClose={() => setDrawer(null)}
          onChanged={onChanged}
          onToast={onToast}
        />
      ) : null}
    </div>
  );
}
