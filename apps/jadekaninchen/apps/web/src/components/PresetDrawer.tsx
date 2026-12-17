import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api.js";
import {
  beginSecretReplace,
  cancelSecretReplace,
  updateSecretValue,
} from "../lib/account-detail-model.js";
import {
  buildPresetPayload,
  presetDraftDirty,
  presetErrors,
  type PresetDraft,
  type PresetField,
} from "../lib/preset-model.js";
import { matchesShortcut, type PlatformKind } from "../lib/shortcuts.js";
import type { DictKey } from "../locale/index.js";
import {
  Btn,
  cx,
  Drawer,
  Field,
  InlineConfirm,
  Spinner,
  Switch,
  type Translator,
} from "./ui.js";

export type PresetDrawerMode = "new" | "edit" | "copy";

const TITLE_KEY: Record<PresetDrawerMode, DictKey> = {
  new: "presetDrawerNew",
  edit: "presetDrawerEdit",
  copy: "presetDrawerCopy",
};

export function PresetDrawer({
  t,
  platform,
  mode,
  initialDraft,
  baseline,
  hasApiKey,
  onClose,
  onChanged,
  onToast,
}: {
  t: Translator;
  platform: PlatformKind;
  mode: PresetDrawerMode;
  initialDraft: PresetDraft;
  baseline: PresetDraft;
  hasApiKey: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onToast: (message: string, tone?: "info" | "error") => void;
}) {
  const [draft, setDraft] = useState<PresetDraft>(initialDraft);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmClose, setConfirmClose] = useState(false);

  const idRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const commandRef = useRef<HTMLInputElement | null>(null);
  const acpModelRef = useRef<HTMLInputElement | null>(null);
  const baseUrlRef = useRef<HTMLInputElement | null>(null);
  const modelRef = useRef<HTMLInputElement | null>(null);

  const dirty = useMemo(
    () => presetDraftDirty(draft, baseline),
    [draft, baseline],
  );
  const errors = presetErrors(draft);
  const firstFocusRef = mode === "edit" ? nameRef : idRef;

  const update = (patch: Partial<PresetDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setError("");
  };

  const requestClose = useCallback(() => {
    if (saving) return;
    if (presetDraftDirty(draft, baseline)) {
      setConfirmClose(true);
      return;
    }
    onClose();
  }, [baseline, draft, onClose, saving]);

  const focusField = (field: PresetField) => {
    const refs = {
      id: idRef,
      name: nameRef,
      command: commandRef,
      baseUrl: baseUrlRef,
      model: modelRef,
    };
    refs[field].current?.focus();
  };

  const errorFor = (field: PresetField) =>
    showErrors ? errors.find((entry) => entry.field === field) : undefined;

  const handleSave = useCallback(async () => {
    if (saving) return;
    const currentErrors = presetErrors(draft);
    if (currentErrors.length > 0) {
      setShowErrors(true);
      window.requestAnimationFrame(() => focusField(currentErrors[0].field));
      return;
    }

    setSaving(true);
    setError("");
    try {
      await apiRequest("/api/presets", {
        method: "POST",
        body: buildPresetPayload(draft),
      });
      await onChanged();
      onToast(t("presetSaved"));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  }, [draft, onChanged, onClose, onToast, saving, t]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!matchesShortcut(event, { key: "s", primary: true }, platform))
        return;
      event.preventDefault();
      void handleSave();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleSave, platform]);

  const isAcp = draft.type === "acp";

  return (
    <Drawer
      open
      title={t(TITLE_KEY[mode])}
      width="var(--drawer-w-md)"
      onClose={requestClose}
      closeLabel={t("closeDrawer")}
      initialFocusRef={firstFocusRef}
      footer={
        confirmClose ? (
          <InlineConfirm
            tone="primary"
            message={t("presetDiscardConfirm")}
            confirmLabel={t("presetDiscardLeave")}
            cancelLabel={t("presetDiscardStay")}
            focusCancel
            onConfirm={onClose}
            onCancel={() => setConfirmClose(false)}
          />
        ) : (
          <div className={cx("jk-sticky-bar", "jk-preset-foot")}>
            <div className="jk-sticky-status">
              {dirty ? (
                <>
                  <span className="jk-dot warn" aria-hidden="true" />
                  <span>{t("settingsUnsaved")}</span>
                </>
              ) : (
                <span className="jk-note">{t("presetDrawerHint")}</span>
              )}
            </div>
            <div className="jk-sticky-actions">
              <Btn disabled={saving} onClick={requestClose}>
                {t("cancel")}
              </Btn>
              <Btn
                kind="primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? <Spinner size={12} label={t("busy")} /> : null}
                {saving ? t("busy") : t("presetSave")}
              </Btn>
            </div>
          </div>
        )
      }
    >
      <form
        className="jk-form jk-preset-form"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
      >
        <Field label={t("presetId")} hint={t("presetIdHint")}>
          <input
            ref={idRef}
            className="jk-input"
            type="text"
            value={draft.id}
            disabled={mode === "edit"}
            placeholder="my-acp"
            aria-invalid={Boolean(errorFor("id"))}
            onChange={(event) => update({ id: event.target.value })}
          />
          {errorFor("id") ? (
            <span className="jk-field-error">
              {t(errorFor("id")!.messageKey)}
            </span>
          ) : null}
        </Field>

        <Field label={t("presetName")}>
          <input
            ref={nameRef}
            className="jk-input"
            type="text"
            value={draft.name}
            placeholder="OpenCode (ACP)"
            aria-invalid={Boolean(errorFor("name"))}
            onChange={(event) => update({ name: event.target.value })}
          />
          {errorFor("name") ? (
            <span className="jk-field-error">
              {t(errorFor("name")!.messageKey)}
            </span>
          ) : null}
        </Field>

        <Field label={t("presetType")} wide hint={t("presetTypeHint")}>
          <select
            className="jk-select"
            value={draft.type}
            onChange={(event) =>
              update({
                type:
                  event.target.value === "direct-llm" ? "direct-llm" : "acp",
              })
            }
          >
            <option value="acp">{t("presetGroupAcp")}</option>
            <option value="direct-llm">{t("presetGroupDirectLlm")}</option>
          </select>
        </Field>

        <Field label={t("presetDesc")} wide>
          <input
            className="jk-input"
            type="text"
            value={draft.description}
            onChange={(event) => update({ description: event.target.value })}
          />
        </Field>

        {isAcp ? (
          <>
            <Field label={t("presetCommand")} wide>
              <input
                ref={commandRef}
                className="jk-input"
                type="text"
                value={draft.command}
                placeholder={t("presetCommandPlaceholder")}
                aria-invalid={Boolean(errorFor("command"))}
                onChange={(event) => update({ command: event.target.value })}
              />
              {errorFor("command") ? (
                <span className="jk-field-error">
                  {t(errorFor("command")!.messageKey)}
                </span>
              ) : null}
            </Field>

            <Field label={t("presetArgs")} wide hint={t("presetArgsHint")}>
              <input
                className="jk-input"
                type="text"
                value={draft.args}
                placeholder={t("presetArgsPlaceholder")}
                onChange={(event) => update({ args: event.target.value })}
              />
            </Field>

            <Field
              label={t("presetAcpModel")}
              wide
              hint={t("presetAcpModelHint")}
            >
              <input
                ref={acpModelRef}
                className="jk-input"
                type="text"
                value={draft.acpModel}
                placeholder="provider/model-id"
                onChange={(event) => update({ acpModel: event.target.value })}
              />
            </Field>
          </>
        ) : (
          <>
            <Field label={t("presetBaseUrl")} wide>
              <input
                ref={baseUrlRef}
                className="jk-input"
                type="text"
                value={draft.baseUrl}
                placeholder="https://api.deepseek.com/v1"
                aria-invalid={Boolean(errorFor("baseUrl"))}
                onChange={(event) => update({ baseUrl: event.target.value })}
              />
              {errorFor("baseUrl") ? (
                <span className="jk-field-error">
                  {t(errorFor("baseUrl")!.messageKey)}
                </span>
              ) : null}
            </Field>

            <Field label={t("presetModel")} wide>
              <input
                ref={modelRef}
                className="jk-input"
                type="text"
                value={draft.model}
                placeholder="deepseek-chat"
                aria-invalid={Boolean(errorFor("model"))}
                onChange={(event) => update({ model: event.target.value })}
              />
              {errorFor("model") ? (
                <span className="jk-field-error">
                  {t(errorFor("model")!.messageKey)}
                </span>
              ) : null}
            </Field>
          </>
        )}

        <details
          className="jk-preset-advanced"
          open={detailsOpen}
          onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        >
          <summary>
            <span>{t("presetAdvanced")}</span>
            <span className="jk-note">{t("presetAdvancedHint")}</span>
          </summary>

          {isAcp ? (
            <div className="jk-preset-advanced-body">
              <div className="jk-callout warn">
                <span aria-hidden="true">🛡️</span>
                <span>{t("presetPassEnvWarning")}</span>
              </div>

              <Field label={t("presetCwd")} hint={t("presetCwdHint")} wide>
                <input
                  className="jk-input"
                  type="text"
                  value={draft.cwd}
                  placeholder={t("presetCwdPlaceholder")}
                  onChange={(event) => update({ cwd: event.target.value })}
                />
              </Field>

              <Field
                label={t("presetPassEnv")}
                hint={t("presetPassEnvHint")}
                wide
              >
                <input
                  className="jk-input"
                  type="text"
                  value={draft.passEnv}
                  placeholder="OPENAI_API_KEY, GEMINI_API_KEY, DEEPSEEK_API_KEY"
                  onChange={(event) => update({ passEnv: event.target.value })}
                />
              </Field>

              <Field
                label={t("presetExtraEnv")}
                hint={t("presetExtraEnvHint")}
                wide
              >
                <textarea
                  className="jk-textarea sm"
                  value={draft.extraEnv}
                  placeholder="OLLAMA_HOST=http://127.0.0.1:11434"
                  onChange={(event) => update({ extraEnv: event.target.value })}
                />
              </Field>

              <Field label={t("presetIdleTimeout")}>
                <input
                  className="jk-input"
                  type="number"
                  min={1000}
                  value={draft.idleTimeoutMs}
                  onChange={(event) =>
                    update({ idleTimeoutMs: Number(event.target.value) })
                  }
                />
              </Field>

              <Field label={t("presetTotalTimeout")}>
                <input
                  className="jk-input"
                  type="number"
                  min={5000}
                  value={draft.totalTimeoutMs}
                  onChange={(event) =>
                    update({ totalTimeoutMs: Number(event.target.value) })
                  }
                />
              </Field>

              <Field label={t("presetInBandFallback")} wide>
                <div className="jk-switch-row">
                  <Switch
                    on={draft.allowInBandFallback}
                    label={t("presetInBandFallback")}
                    onChange={(allowInBandFallback) =>
                      update({ allowInBandFallback })
                    }
                  />
                  <span className="jk-note">
                    {draft.allowInBandFallback ? t("on") : t("off")}
                  </span>
                </div>
              </Field>
            </div>
          ) : (
            <div className="jk-preset-advanced-body">
              <Field
                label={t("presetApiKeyEnv")}
                hint={t("presetApiKeyEnvHint")}
                wide
              >
                <input
                  className="jk-input"
                  type="text"
                  value={draft.apiKeyEnv}
                  onChange={(event) =>
                    update({ apiKeyEnv: event.target.value })
                  }
                />
              </Field>

              <div className="jk-secret-row wide">
                <div className="jk-secret-head">
                  <span className="jk-secret-name">{t("presetApiKey")}</span>
                  <span className={cx("jk-badge", hasApiKey && "ok")}>
                    {hasApiKey ? t("secretStored") : t("secretMissing")}
                  </span>
                  <div className="jk-spacer" />
                  {draft.apiKey.replacing ? (
                    <button
                      type="button"
                      className="jk-btn sm"
                      onClick={() => update({ apiKey: cancelSecretReplace() })}
                    >
                      {t("secretCancelReplace")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="jk-btn sm"
                      onClick={() => update({ apiKey: beginSecretReplace() })}
                    >
                      {t("secretReplace")}
                    </button>
                  )}
                </div>
                {draft.apiKey.replacing ? (
                  <>
                    <input
                      className="jk-input"
                      type="password"
                      autoFocus
                      aria-label={t("presetApiKey")}
                      placeholder={t("secretNewPlaceholder")}
                      value={draft.apiKey.value}
                      onChange={(event) =>
                        update({
                          apiKey: updateSecretValue(
                            draft.apiKey,
                            event.target.value,
                          ),
                        })
                      }
                    />
                    <span className="jk-field-hint">
                      {t("presetApiKeyHint")}
                    </span>
                  </>
                ) : (
                  <span className="jk-note">
                    {hasApiKey ? t("secretNoValueHint") : t("presetApiKeyHint")}
                  </span>
                )}
              </div>

              <Field label={t("presetTimeout")} wide>
                <input
                  className="jk-input"
                  type="number"
                  min={1000}
                  value={draft.timeoutMs}
                  onChange={(event) =>
                    update({ timeoutMs: Number(event.target.value) })
                  }
                />
              </Field>
            </div>
          )}
        </details>

        {error ? (
          <p className="jk-error wide" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Drawer>
  );
}
