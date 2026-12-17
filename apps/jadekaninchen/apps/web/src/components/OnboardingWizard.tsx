import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { apiRequest, isElectronBridge, pickDesktopDirectory } from "../api.js";
import {
  createOnboardingState,
  credentialErrors,
  onboardingStepCount,
  reduceOnboarding,
  visibleCredentialErrors,
  type OnboardingMode,
  type WorkMode,
} from "../lib/onboarding-model.js";
import {
  getLanguageLabel,
  SUPPORTED_LOCALES,
  type LocaleCode,
} from "../locale/index.js";
import type { HumanError, PresetItem } from "../types.js";
import { Btn, cx, Field, Spinner, type Translator } from "./ui.js";

export function OnboardingWizard({
  t,
  locale,
  onSelectLocale,
  presets,
  defaultApiBase,
  defaultWorkspaceRoot,
  onCreated,
  onDismiss,
  canDismiss,
  mode = "onboarding",
}: {
  t: Translator;
  locale: LocaleCode;
  onSelectLocale: (next: LocaleCode) => void;
  presets: PresetItem[];
  defaultApiBase: string;
  defaultWorkspaceRoot?: string;
  onCreated: (
    accountId: string,
    startError?: HumanError | null,
  ) => Promise<void>;
  onDismiss?: () => void;
  canDismiss: boolean;
  /** `quick-add` reuses the first two steps and submits from the runtime step. */
  mode?: OnboardingMode;
}) {
  const [state, dispatch] = useReducer(reduceOnboarding, undefined, () =>
    createOnboardingState(
      {
        apiBase: defaultApiBase || "https://api.mondchat.com",
        workspaceRoot: defaultWorkspaceRoot ?? "",
        presetId: presets[0]?.id ?? "opencode-acp",
      },
      mode,
    ),
  );
  const { draft, step } = state;
  const stepCount = onboardingStepCount(state.mode);
  // `onboarding` ends on its review step; `quick-add` submits straight from the runtime step.
  const isReview = state.mode === "onboarding" && step === stepCount;
  const isSubmitStep =
    isReview || (state.mode === "quick-add" && step === stepCount);

  const labelRef = useRef<HTMLInputElement | null>(null);
  const keyRef = useRef<HTMLInputElement | null>(null);
  const modeRefs = useRef<Record<WorkMode, HTMLButtonElement | null>>({
    acp: null,
    "direct-llm": null,
  });
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const advancedRef = useRef<HTMLDetailsElement | null>(null);
  const [pasteHint, setPasteHint] = useState("");

  const modePresets = useMemo(() => {
    const filtered = presets.filter((preset) => preset.type === draft.workMode);
    return filtered.length > 0 ? filtered : presets;
  }, [presets, draft.workMode]);

  const selectedPreset =
    modePresets.find((preset) => preset.id === draft.presetId) ??
    modePresets[0] ??
    presets[0];
  const selectedPresetId =
    selectedPreset?.id ?? draft.presetId ?? "opencode-acp";

  useEffect(() => {
    if (step === 1) labelRef.current?.focus();
    else if (step === 2 && !isSubmitStep)
      modeRefs.current[draft.workMode]?.focus();
    else primaryRef.current?.focus();
    // Only react to step changes; focus should not jump while typing.
  }, [step]);

  const errors = credentialErrors(draft);
  const visibleErrors = visibleCredentialErrors(state);
  const errorFor = (field: "label" | "accountKey" | "apiBase") =>
    visibleErrors.find((error) => error.field === field);

  const handleNext = () => {
    if (isSubmitStep) return;
    if (errors.length > 0) {
      dispatch({ type: "touch" });
      focusFirstError(errors[0].field);
      return;
    }
    dispatch({ type: "next" });
  };

  const focusFirstError = (field: "label" | "accountKey" | "apiBase") => {
    if (field === "label") {
      labelRef.current?.focus();
    } else if (field === "accountKey") {
      keyRef.current?.focus();
    } else if (advancedRef.current) {
      advancedRef.current.open = true;
      advancedRef.current.querySelector("input")?.focus();
    }
  };

  const handlePaste = async () => {
    setPasteHint("");
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setPasteHint(t("onboardingPasteEmpty"));
        return;
      }
      dispatch({ type: "field", field: "accountKey", value: text });
    } catch {
      keyRef.current?.focus();
      setPasteHint(t("onboardingPasteManual"));
    }
  };

  const handlePickWorkspace = async () => {
    const picked = await pickDesktopDirectory(draft.workspaceRoot || undefined);
    if (!picked.canceled && picked.path) {
      dispatch({ type: "field", field: "workspaceRoot", value: picked.path });
    }
  };

  const handleSubmit = async () => {
    if (!isSubmitStep || state.submitting) return;
    if (errors.length > 0) {
      dispatch({ type: "touch" });
      focusFirstError(errors[0].field);
      return;
    }
    dispatch({ type: "submit" });
    try {
      if (draft.workspaceRoot.trim() !== (defaultWorkspaceRoot ?? "").trim()) {
        await apiRequest("/api/config", {
          method: "PUT",
          body: { workspaceRoot: draft.workspaceRoot.trim() },
        });
      }
      const res = await apiRequest<{
        account: { id: string };
        startError?: HumanError | null;
      }>("/api/accounts", {
        method: "POST",
        body: {
          label: draft.label.trim(),
          accountKey: draft.accountKey.trim(),
          presetId: selectedPresetId,
          apiBase: draft.apiBase.trim() || undefined,
          llmApiKey: draft.llmApiKey.trim() || undefined,
          locale,
          autoStart: true,
        },
      });
      await onCreated(res.account.id, res.startError ?? null);
    } catch (err) {
      dispatch({
        type: "submitFailed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const onFormSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (isSubmitStep) {
      void handleSubmit();
    } else {
      handleNext();
    }
  };

  const onEsc = (event: React.KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    // The wizard never closes on Esc mid-flow; step 1 only when it was opened by hand.
    event.stopPropagation();
    if (state.submitting) return;
    if (step > 1) {
      dispatch({ type: "back" });
    } else if (canDismiss && onDismiss) {
      onDismiss();
    }
  };

  const stepMeta: Array<{ title: string; desc: string }> = [
    { title: t("onboardingStep1Title"), desc: t("onboardingStep1Desc") },
    { title: t("onboardingStep2Title"), desc: t("onboardingStep2Desc") },
    { title: t("onboardingStep3Title"), desc: t("onboardingStep3Desc") },
  ];
  const quickAdd = state.mode === "quick-add";

  return (
    <section
      className={cx("jk-wizard", quickAdd && "is-quick-add")}
      aria-label={t(quickAdd ? "quickAddTitle" : "onboardingTitle")}
      onKeyDown={onEsc}
    >
      <aside className="jk-wizard-rail">
        <ol>
          {stepMeta.slice(0, stepCount).map((meta, index) => {
            const stepNo = index + 1;
            const stateName =
              stepNo < step ? "done" : stepNo === step ? "current" : "future";
            return (
              <li
                key={meta.title}
                className="jk-wizard-step"
                data-state={stateName}
                aria-current={stateName === "current" ? "step" : undefined}
              >
                <span className="jk-wizard-step-index" aria-hidden="true">
                  {stateName === "done" ? "✓" : stepNo}
                </span>
                <span className="jk-wizard-step-text">
                  <strong>{meta.title}</strong>
                  <span>{meta.desc}</span>
                </span>
              </li>
            );
          })}
        </ol>
      </aside>

      <div className="jk-wizard-main">
        <header className="jk-wizard-header">
          <div>
            <h2>
              {step === 1 && quickAdd
                ? t("quickAddTitle")
                : step === 1
                  ? t("onboardingCredentialsTitle")
                  : step === 2
                    ? t("onboardingRuntimeTitle")
                    : t("onboardingReviewTitle")}
            </h2>
            <p>
              {step === 1 && quickAdd
                ? t("quickAddDesc")
                : step === 1
                  ? t("onboardingCredentialsDesc")
                  : step === 2
                    ? t("onboardingRuntimeDesc")
                    : t("onboardingReviewDesc")}
            </p>
          </div>
          <div className="jk-wizard-header-actions">
            {!quickAdd ? (
              <label className="jk-wizard-locale">
                <span className="jk-visually-hidden">
                  {t("onboardingLanguage")}
                </span>
                <select
                  className="jk-select"
                  aria-label={t("onboardingLanguage")}
                  value={locale}
                  onChange={(event) =>
                    onSelectLocale(event.target.value as LocaleCode)
                  }
                >
                  {SUPPORTED_LOCALES.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {canDismiss && onDismiss ? (
              <Btn
                small
                title={t("close")}
                ariaLabel={t("close")}
                onClick={onDismiss}
              >
                ×
              </Btn>
            ) : null}
          </div>
        </header>

        <form className="jk-wizard-form" onSubmit={onFormSubmit} noValidate>
          <div className="jk-wizard-body">
            {step === 1 ? (
              <>
                <Field label={t("accountName")}>
                  <input
                    ref={labelRef}
                    className="jk-input"
                    type="text"
                    value={draft.label}
                    placeholder={t("accountNamePlaceholder")}
                    aria-invalid={Boolean(errorFor("label"))}
                    onChange={(event) =>
                      dispatch({
                        type: "field",
                        field: "label",
                        value: event.target.value,
                      })
                    }
                  />
                  {errorFor("label") ? (
                    <span className="jk-field-error">
                      {t(errorFor("label")!.messageKey)}
                    </span>
                  ) : null}
                </Field>

                <Field label={t("accountKey")} hint={t("accountKeyHint")}>
                  <div className="jk-input-row">
                    <input
                      ref={keyRef}
                      className="jk-input"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={draft.accountKey}
                      placeholder="mc_agent_..."
                      aria-invalid={Boolean(errorFor("accountKey"))}
                      onChange={(event) =>
                        dispatch({
                          type: "field",
                          field: "accountKey",
                          value: event.target.value,
                        })
                      }
                    />
                    <Btn small onClick={() => void handlePaste()}>
                      {t("onboardingPaste")}
                    </Btn>
                  </div>
                  {errorFor("accountKey") ? (
                    <span className="jk-field-error">
                      {t(errorFor("accountKey")!.messageKey)}
                    </span>
                  ) : null}
                  {pasteHint ? (
                    <span className="jk-field-hint" role="status">
                      {pasteHint}
                    </span>
                  ) : null}
                </Field>

                <details className="jk-wizard-advanced" ref={advancedRef}>
                  <summary>{t("onboardingAdvanced")}</summary>
                  <div className="jk-wizard-advanced-body">
                    <Field
                      label={t("accountApiBase")}
                      hint={t("onboardingApiBaseHint")}
                    >
                      <input
                        className="jk-input"
                        type="url"
                        value={draft.apiBase}
                        aria-invalid={Boolean(errorFor("apiBase"))}
                        onChange={(event) =>
                          dispatch({
                            type: "field",
                            field: "apiBase",
                            value: event.target.value,
                          })
                        }
                      />
                      {errorFor("apiBase") ? (
                        <span className="jk-field-error">
                          {t(errorFor("apiBase")!.messageKey)}
                        </span>
                      ) : null}
                    </Field>
                  </div>
                </details>
              </>
            ) : null}

            {step === 2 ? (
              <>
                <div
                  className="jk-mode-cards"
                  role="group"
                  aria-label={t("onboardingRunModeLegend")}
                >
                  <button
                    ref={(element) => {
                      modeRefs.current.acp = element;
                    }}
                    type="button"
                    className={cx(
                      "jk-preset-pick",
                      draft.workMode === "acp" && "selected",
                    )}
                    aria-pressed={draft.workMode === "acp"}
                    onClick={() =>
                      dispatch({
                        type: "mode",
                        mode: "acp",
                        presetId: presets.find(
                          (preset) => preset.type === "acp",
                        )?.id,
                      })
                    }
                  >
                    <strong>{t("onboardingWorkModeAcpTitle")}</strong>
                    <span className="jk-note">
                      {t("onboardingWorkModeAcpDesc")}
                    </span>
                  </button>
                  <button
                    ref={(element) => {
                      modeRefs.current["direct-llm"] = element;
                    }}
                    type="button"
                    className={cx(
                      "jk-preset-pick",
                      draft.workMode === "direct-llm" && "selected",
                    )}
                    aria-pressed={draft.workMode === "direct-llm"}
                    onClick={() =>
                      dispatch({
                        type: "mode",
                        mode: "direct-llm",
                        presetId: presets.find(
                          (preset) => preset.type === "direct-llm",
                        )?.id,
                      })
                    }
                  >
                    <strong>{t("onboardingWorkModeLlmTitle")}</strong>
                    <span className="jk-note">
                      {t("onboardingWorkModeLlmDesc")}
                    </span>
                  </button>
                </div>

                {draft.workMode === "direct-llm" ? (
                  <Field label={t("llmApiKey")} hint={t("llmApiKeyHint")}>
                    <input
                      className="jk-input"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={draft.llmApiKey}
                      onChange={(event) =>
                        dispatch({
                          type: "field",
                          field: "llmApiKey",
                          value: event.target.value,
                        })
                      }
                    />
                  </Field>
                ) : null}

                <details className="jk-wizard-advanced">
                  <summary>{t("onboardingAdvanced")}</summary>
                  <div className="jk-wizard-advanced-body">
                    <Field
                      label={t("onboardingWorkspaceLabel")}
                      hint={t("onboardingWorkspaceHint")}
                    >
                      <div className="jk-input-row">
                        <input
                          className="jk-input"
                          type="text"
                          value={draft.workspaceRoot}
                          placeholder={t("onboardingWorkspaceDefault")}
                          onChange={(event) =>
                            dispatch({
                              type: "field",
                              field: "workspaceRoot",
                              value: event.target.value,
                            })
                          }
                        />
                        {isElectronBridge() ? (
                          <Btn small onClick={() => void handlePickWorkspace()}>
                            {t("workspacePickBtn")}
                          </Btn>
                        ) : null}
                        {draft.workspaceRoot ? (
                          <Btn
                            small
                            onClick={() =>
                              dispatch({
                                type: "field",
                                field: "workspaceRoot",
                                value: "",
                              })
                            }
                          >
                            {t("workspaceClearBtn")}
                          </Btn>
                        ) : null}
                      </div>
                    </Field>

                    <Field
                      label={t("accountPreset")}
                      hint={t("onboardingPresetHint")}
                    >
                      {modePresets.length > 0 ? (
                        <select
                          className="jk-select"
                          value={selectedPreset?.id ?? ""}
                          onChange={(event) =>
                            dispatch({
                              type: "preset",
                              presetId: event.target.value,
                            })
                          }
                        >
                          {modePresets.map((preset) => (
                            <option key={preset.id} value={preset.id}>
                              {preset.name} ({preset.id})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="jk-field-hint">
                          {t("onboardingNoPresets")}
                        </span>
                      )}
                    </Field>
                  </div>
                </details>
              </>
            ) : null}

            {isReview ? (
              <>
                <dl className="jk-review">
                  <div className="jk-review-row">
                    <dt>{t("accountName")}</dt>
                    <dd>{draft.label.trim()}</dd>
                  </div>
                  <div className="jk-review-row">
                    <dt>{t("accountApiBase")}</dt>
                    <dd>
                      <code>
                        {draft.apiBase.trim() ||
                          defaultApiBase ||
                          "https://api.mondchat.com"}
                      </code>
                    </dd>
                  </div>
                  <div className="jk-review-row">
                    <dt>{t("onboardingRunModeLegend")}</dt>
                    <dd>
                      {draft.workMode === "acp"
                        ? t("onboardingWorkModeAcpTitle")
                        : t("onboardingWorkModeLlmTitle")}
                    </dd>
                  </div>
                  <div className="jk-review-row">
                    <dt>{t("accountPreset")}</dt>
                    <dd>
                      <code>{selectedPreset?.name ?? selectedPresetId}</code>
                    </dd>
                  </div>
                  <div className="jk-review-row">
                    <dt>{t("onboardingWorkspaceSummaryLabel")}</dt>
                    <dd>
                      <code>
                        {draft.workspaceRoot.trim() ||
                          t("onboardingWorkspaceDefault")}
                      </code>
                    </dd>
                  </div>
                  <div className="jk-review-row">
                    <dt>{t("onboardingPersonaSummaryLabel")}</dt>
                    <dd>
                      {t("onboardingPersonaSummaryValue", {
                        language: getLanguageLabel(locale),
                      })}
                    </dd>
                  </div>
                  <div className="jk-review-row">
                    <dt>{t("accountKey")}</dt>
                    <dd>
                      <code>••••••••</code>{" "}
                      <span className="jk-note">{t("accountHasKey")}</span>
                    </dd>
                  </div>
                </dl>
                <p className="jk-note">{t("onboardingReviewNote")}</p>
              </>
            ) : null}

            {state.submitError ? (
              <p className="jk-error" role="alert">
                {state.submitError}
              </p>
            ) : null}
          </div>

          <footer className="jk-wizard-footer">
            <Btn
              disabled={step === 1 || state.submitting}
              onClick={() => dispatch({ type: "back" })}
            >
              ← {t("onboardingPrev")}
            </Btn>
            <button
              ref={primaryRef}
              type="submit"
              className="jk-btn primary"
              disabled={state.submitting}
              aria-busy={state.submitting || undefined}
            >
              {state.submitting ? (
                <Spinner size={12} label={t("busy")} />
              ) : null}
              {isReview
                ? t("onboardingFinish")
                : isSubmitStep
                  ? quickAdd
                    ? t("onboardingFinish")
                    : t("accountAddStart")
                  : t("onboardingNext")}
            </button>
          </footer>
        </form>
      </div>
    </section>
  );
}
