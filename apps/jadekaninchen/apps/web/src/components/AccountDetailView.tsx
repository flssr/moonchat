import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "../api.js";
import {
  accountDetailDirty,
  accountDetailErrors,
  beginSecretReplace,
  buildAccountPatch,
  buildProactivePatch,
  cancelSecretReplace,
  DETAIL_ANCHOR_IDS,
  DETAIL_ANCHORS,
  draftsFromAccount,
  emptySecret,
  isDefaultProactiveDraft,
  parseGroupNumbersStrict,
  parseSenderIds,
  proactiveDraftFrom,
  updateSecretValue,
  type AccountDetailDrafts,
  type DetailAnchor,
  type DetailField,
  type SecretDraft,
} from "../lib/account-detail-model.js";
import { matchesShortcut, type PlatformKind } from "../lib/shortcuts.js";
import {
  formatNumber,
  type DictKey,
  type LocaleCode,
} from "../locale/index.js";
import type {
  AccountItem,
  PersonaItem,
  PersonasResponse,
  PresetItem,
  ProactiveResponse,
} from "../types.js";
import { runConnectionAction } from "./ConnectionDrawer.js";
import { PersonaSection } from "./PersonaSection.js";
import {
  Btn,
  CopyBtn,
  cx,
  Field,
  formatGroupNumberList,
  InlineConfirm,
  Spinner,
  StateBadge,
  Switch,
  type ToastAction,
  type Translator,
} from "./ui.js";

const ANCHOR_LABEL: Record<DetailAnchor, DictKey> = {
  base: "detailAnchorBase",
  persona: "detailAnchorPersona",
  policy: "detailAnchorPolicy",
  credentials: "detailAnchorCredentials",
};

function SecretRow({
  t,
  name,
  hint,
  hasKey,
  secret,
  onChange,
}: {
  t: Translator;
  name: string;
  hint: string;
  hasKey: boolean;
  secret: SecretDraft;
  onChange: (next: SecretDraft) => void;
}) {
  const replaceRef = useRef<HTMLButtonElement | null>(null);

  const cancel = () => {
    onChange(cancelSecretReplace());
    window.requestAnimationFrame(() => replaceRef.current?.focus());
  };

  return (
    <div className="jk-secret-row">
      <div className="jk-secret-head">
        <span className="jk-secret-name">{name}</span>
        <span className={cx("jk-badge", hasKey && "ok")}>
          {hasKey ? t("secretStored") : t("secretMissing")}
        </span>
        <div className="jk-spacer" />
        {secret.replacing ? (
          <button type="button" className="jk-btn sm" onClick={cancel}>
            {t("secretCancelReplace")}
          </button>
        ) : (
          <button
            ref={replaceRef}
            type="button"
            className="jk-btn sm"
            onClick={() => onChange(beginSecretReplace())}
          >
            {t("secretReplace")}
          </button>
        )}
      </div>
      {secret.replacing ? (
        <input
          className="jk-input"
          type="password"
          autoFocus
          aria-label={name}
          placeholder={t("secretNewPlaceholder")}
          value={secret.value}
          onChange={(event) =>
            onChange(updateSecretValue(secret, event.target.value))
          }
        />
      ) : (
        <span className="jk-note">
          {hasKey ? hint : t("secretNoValueHint")}
        </span>
      )}
    </div>
  );
}

export function AccountDetailView({
  t,
  locale,
  platform,
  account,
  presets,
  personasData,
  samplePersonas,
  proactiveData,
  anchor,
  pendingLeave,
  onDirtyChange,
  onDiscardLeave,
  onStay,
  onBack,
  onChanged,
  onRemoved,
  onToast,
  onSaveError,
}: {
  t: Translator;
  locale: LocaleCode;
  platform: PlatformKind;
  account: AccountItem;
  presets: PresetItem[];
  personasData: PersonasResponse | null;
  samplePersonas: Record<LocaleCode, PersonaItem> | null;
  proactiveData: ProactiveResponse | null;
  anchor: DetailAnchor;
  /** App is waiting for a discard/stay answer before leaving or switching account. */
  pendingLeave: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onDiscardLeave: () => void;
  onStay: () => void;
  onBack: () => void;
  onChanged: (nextSelectedId?: string) => Promise<void>;
  onRemoved: () => Promise<void>;
  onToast: (
    message: string,
    tone?: "info" | "error",
    action?: ToastAction,
  ) => void;
  onSaveError: (message: string) => void;
}) {
  const proactiveConfig = proactiveData?.config ?? null;
  const [drafts, setDrafts] = useState<AccountDetailDrafts>(() =>
    draftsFromAccount(account, proactiveConfig),
  );
  const draftRef = useRef(drafts);
  draftRef.current = drafts;
  const proactiveLoadedRef = useRef(proactiveConfig !== null);

  const dirty = accountDetailDirty(drafts, account, proactiveConfig);
  const errors = accountDetailErrors(drafts, proactiveConfig);

  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");

  const errorFor = (field: DetailField) =>
    showErrors ? errors.find((entry) => entry.field === field) : undefined;

  useEffect(() => {
    onDirtyChange(dirty.any);
  }, [dirty.any, onDirtyChange]);

  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  // Polling may refresh the account, but it must never overwrite local edits or
  // close an open (possibly still empty) replace field.
  const accountKey = [
    account.label,
    account.presetId,
    account.apiBase,
    JSON.stringify(account.groupPolicy),
    account.updatedAt,
  ].join("\u0000");
  const proactiveKey = proactiveConfig ? JSON.stringify(proactiveConfig) : "";
  useEffect(() => {
    const current = draftRef.current;
    if (current.accountKey.replacing || current.llmApiKey.replacing) return;

    // The proactive form is seeded with defaults before its config arrives. Adopt
    // the server value once, unless the user already edited those defaults.
    if (proactiveConfig && !proactiveLoadedRef.current) {
      proactiveLoadedRef.current = true;
      if (isDefaultProactiveDraft(current.proactive)) {
        setDrafts((prev) => ({
          ...prev,
          proactive: proactiveDraftFrom(proactiveConfig),
        }));
        return;
      }
    }
    if (!proactiveConfig && !isDefaultProactiveDraft(current.proactive)) return;

    if (accountDetailDirty(current, account, proactiveConfig).any) return;
    setDrafts(draftsFromAccount(account, proactiveConfig));
  }, [accountKey, proactiveKey]);

  // Entering from a policy summary jumps straight to that section.
  useEffect(() => {
    if (anchor === "base") return;
    const frame = window.requestAnimationFrame(() => {
      document
        .getElementById(DETAIL_ANCHOR_IDS[anchor])
        ?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
    // Only the entry anchor matters; later clicks scroll directly.
  }, [anchor]);

  const scrollToAnchor = (next: DetailAnchor) => {
    document
      .getElementById(DETAIL_ANCHOR_IDS[next])
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const focusField = (field: DetailField) => {
    const node = document.querySelector<HTMLElement>(
      `[data-detail-field="${field}"]`,
    );
    node?.focus();
  };

  const updateDraft = (patch: Partial<AccountDetailDrafts>) => {
    setDrafts((prev) => ({ ...prev, ...patch }));
    setNotice("");
  };

  const discardDraft = () => {
    setDrafts(draftsFromAccount(account, proactiveConfig));
    setShowErrors(false);
    setError("");
    setNotice("");
    setRemoveError("");
  };

  const handleSave = useCallback(async () => {
    if (saving) return;
    const current = draftRef.current;
    if (!accountDetailDirty(current, account, proactiveConfig).any) return;
    const currentErrors = accountDetailErrors(current, proactiveConfig);
    if (currentErrors.length > 0) {
      setShowErrors(true);
      setError(t(currentErrors[0].messageKey));
      window.requestAnimationFrame(() => focusField(currentErrors[0].field));
      return;
    }

    setSaving(true);
    setError("");
    setNotice("");

    const patch = buildAccountPatch(current, account);
    const proactivePatch = buildProactivePatch(current, proactiveConfig);
    const failures: string[] = [];
    let secretsChanged = false;

    if (Object.keys(patch).length > 0) {
      try {
        await apiRequest(`/api/accounts/${encodeURIComponent(account.id)}`, {
          method: "PUT",
          body: patch,
        });
        secretsChanged =
          patch.accountKey !== undefined || patch.llmApiKey !== undefined;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failures.push(t("detailSaveBaseFailed", { message }));
      }
    }

    if (proactivePatch) {
      try {
        await apiRequest(
          `/api/accounts/${encodeURIComponent(account.id)}/proactive`,
          {
            method: "PUT",
            body: proactivePatch,
          },
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failures.push(t("detailSaveProactiveFailed", { message }));
      }
    }

    if (failures.length > 0) {
      const message = failures.join(" ");
      setError(message);
      onSaveError(message);
      setSaving(false);
      return;
    }

    setDrafts((prev) => ({
      ...prev,
      accountKey: emptySecret(),
      llmApiKey: emptySecret(),
    }));
    setShowErrors(false);
    setNotice(t("accountDetailSaved", { label: account.label }));
    await onChanged();

    const restartNeeded =
      account.runtime.running &&
      (secretsChanged || patch.groupPolicy !== undefined);
    if (restartNeeded) {
      onToast(t("accountDetailSavedRestart"), "info", {
        label: t("restartNow"),
        onClick: () => {
          void runConnectionAction(account.id, true, "restart")
            .then(() => onChanged())
            .catch((err: unknown) =>
              onSaveError(err instanceof Error ? err.message : String(err)),
            );
        },
      });
    } else {
      onToast(t("accountDetailSaved", { label: account.label }));
    }
    setSaving(false);
  }, [account, onChanged, onSaveError, onToast, proactiveConfig, saving, t]);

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

  const handleRemove = async () => {
    setRemoving(true);
    setRemoveError("");
    try {
      await apiRequest(`/api/accounts/${encodeURIComponent(account.id)}`, {
        method: "DELETE",
      });
      await onRemoved();
    } catch (err) {
      setRemoveError(err instanceof Error ? err.message : String(err));
      setRemoving(false);
    }
  };

  const parsedRooms = parseGroupNumbersStrict(drafts.policy.whitelistText);
  const parsedSenders = parseSenderIds(drafts.policy.ignoreSendersText);
  const whitelistPreview =
    parsedRooms.numbers.length === 0
      ? t("chatWhitelistAll")
      : t("chatWhitelistList", {
          count: formatNumber(parsedRooms.numbers.length, locale),
          list: formatGroupNumberList(parsedRooms.numbers, locale),
        });

  const tracked = Object.keys(
    proactiveData?.proactive?.conversations ?? {},
  ).length;
  const reminders = Object.values(
    proactiveData?.proactive?.conversations ?? {},
  ).reduce(
    (sum, conv) =>
      sum +
      (conv.reminders ?? []).filter((reminder) => !reminder.firedAt).length,
    0,
  );

  const platformId = account.runtime.platformAccountId;

  return (
    <div
      className="jk-account-detail"
      aria-label={t("detailPageLabel", { label: account.label })}
    >
      <header className="jk-detail-head">
        <div className="jk-detail-head-row">
          <Btn small onClick={onBack}>
            ← {t("overviewBack")}
          </Btn>
          <div className="jk-spacer" />
          {dirty.any ? (
            <span className="jk-badge warn">
              <span className="jk-dot warn" aria-hidden="true" />
              {t("settingsUnsaved")}
            </span>
          ) : null}
        </div>
        <h1>{account.label}</h1>
        <nav className="jk-detail-anchors" aria-label={t("detailAnchorsLabel")}>
          {DETAIL_ANCHORS.map((key) => (
            <button
              key={key}
              type="button"
              className="jk-anchor"
              onClick={() => scrollToAnchor(key)}
            >
              {t(ANCHOR_LABEL[key])}
            </button>
          ))}
        </nav>
      </header>

      {pendingLeave && dirty.any ? (
        <InlineConfirm
          tone="primary"
          message={t("detailLeaveConfirm")}
          confirmLabel={t("detailLeaveDiscard")}
          cancelLabel={t("detailLeaveStay")}
          focusCancel
          onConfirm={onDiscardLeave}
          onCancel={onStay}
        />
      ) : null}

      <section className="jk-detail-section" id={DETAIL_ANCHOR_IDS.base}>
        <header className="jk-detail-section-head">
          <h2>{t("detailSectionBase")}</h2>
          <div className="jk-spacer" />
          <StateBadge state={account.runtime.syncState} />
        </header>
        <p className="jk-desc">{t("detailSectionBaseDesc")}</p>
        <div className="jk-form">
          <Field label={t("accountName")}>
            <input
              className="jk-input"
              type="text"
              value={drafts.base.label}
              data-detail-field="label"
              aria-invalid={Boolean(errorFor("label"))}
              onChange={(event) =>
                updateDraft({
                  base: { ...drafts.base, label: event.target.value },
                })
              }
            />
            {errorFor("label") ? (
              <span className="jk-field-error">
                {t(errorFor("label")!.messageKey)}
              </span>
            ) : null}
          </Field>

          <Field label={t("accountPreset")} hint={t("detailPresetHint")}>
            <select
              className="jk-select"
              value={drafts.base.presetId}
              onChange={(event) =>
                updateDraft({
                  base: { ...drafts.base, presetId: event.target.value },
                })
              }
            >
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name} ({preset.type})
                </option>
              ))}
              {!presets.some((preset) => preset.id === drafts.base.presetId) &&
              drafts.base.presetId ? (
                <option value={drafts.base.presetId}>
                  {drafts.base.presetId}
                </option>
              ) : null}
            </select>
          </Field>

          <Field label={t("accountApiBase")}>
            <div className="jk-input-row">
              <input
                className="jk-input"
                type="text"
                value={drafts.base.apiBase}
                data-detail-field="apiBase"
                aria-invalid={Boolean(errorFor("apiBase"))}
                onChange={(event) =>
                  updateDraft({
                    base: { ...drafts.base, apiBase: event.target.value },
                  })
                }
              />
              <CopyBtn
                text={drafts.base.apiBase}
                label={t("copy")}
                copiedLabel={t("copied")}
                title={t("detailCopyApiBase")}
              />
            </div>
            {errorFor("apiBase") ? (
              <span className="jk-field-error">
                {t(errorFor("apiBase")!.messageKey)}
              </span>
            ) : null}
          </Field>

          <Field label={t("platformId")}>
            <div className="jk-input-row">
              <code className="jk-mono jk-readonly-value">
                {platformId || t("detailPlatformMissing")}
              </code>
              {platformId ? (
                <CopyBtn
                  text={platformId}
                  label={t("copy")}
                  copiedLabel={t("copied")}
                  title={t("detailCopyPlatformId")}
                />
              ) : null}
            </div>
          </Field>

          <Field label={t("detailPresetId")}>
            <div className="jk-input-row">
              <code className="jk-mono jk-readonly-value">
                {account.presetId}
              </code>
              <CopyBtn
                text={account.presetId}
                label={t("copy")}
                copiedLabel={t("copied")}
                title={t("detailCopyPresetId")}
              />
            </div>
          </Field>
        </div>
      </section>

      <PersonaSection
        t={t}
        locale={locale}
        accountId={account.id}
        personasData={personasData}
        samplePersonas={samplePersonas}
        onChanged={() => onChanged()}
      />

      <section className="jk-detail-section" id={DETAIL_ANCHOR_IDS.policy}>
        <header className="jk-detail-section-head">
          <h2>{t("detailSectionPolicy")}</h2>
        </header>

        <div className="jk-detail-block">
          <h3>{t("chatTitle")}</h3>
          <p className="jk-desc">{t("chatDesc")}</p>
          <div className="jk-form">
            <Field
              label={t("chatRequireMention")}
              hint={t("chatRequireMentionHint")}
              wide
            >
              <div className="jk-switch-row">
                <Switch
                  on={drafts.policy.requireMention}
                  label={t("chatRequireMention")}
                  onChange={(requireMention) =>
                    updateDraft({
                      policy: { ...drafts.policy, requireMention },
                    })
                  }
                />
                <span className="jk-note">
                  {drafts.policy.requireMention ? t("on") : t("off")}
                </span>
              </div>
            </Field>

            <Field
              label={t("groupWhitelist")}
              hint={t("groupWhitelistHint")}
              wide
            >
              <input
                className="jk-input"
                type="text"
                value={drafts.policy.whitelistText}
                placeholder="G1, G3"
                data-detail-field="whitelist"
                aria-invalid={Boolean(errorFor("whitelist"))}
                onChange={(event) =>
                  updateDraft({
                    policy: {
                      ...drafts.policy,
                      whitelistText: event.target.value,
                    },
                  })
                }
              />
              {parsedRooms.invalid.length > 0 ? (
                <span className="jk-field-error">
                  {t("detailInvalidGroups", {
                    count: parsedRooms.invalid.length,
                    list: parsedRooms.invalid.join(", "),
                  })}
                </span>
              ) : null}
            </Field>

            <Field
              label={t("chatIgnoreSenders")}
              hint={t("chatIgnoreSendersHint")}
              wide
            >
              <input
                className="jk-input"
                type="text"
                value={drafts.policy.ignoreSendersText}
                placeholder="100000010, 100000011"
                data-detail-field="ignoreSenders"
                aria-invalid={Boolean(errorFor("ignoreSenders"))}
                onChange={(event) =>
                  updateDraft({
                    policy: {
                      ...drafts.policy,
                      ignoreSendersText: event.target.value,
                    },
                  })
                }
              />
              {parsedSenders.invalid.length > 0 ? (
                <span className="jk-field-error">
                  {t("detailInvalidSenders", {
                    count: parsedSenders.invalid.length,
                    list: parsedSenders.invalid.join(", "),
                  })}
                </span>
              ) : null}
            </Field>

            <Field label={t("chatMaxReplies")}>
              <input
                className="jk-input"
                type="number"
                min={1}
                value={drafts.policy.maxReplies}
                data-detail-field="numbers"
                aria-invalid={Boolean(errorFor("numbers"))}
                onChange={(event) =>
                  updateDraft({
                    policy: {
                      ...drafts.policy,
                      maxReplies: Number(event.target.value),
                    },
                  })
                }
              />
            </Field>

            <Field label={t("chatCooldownMin")}>
              <input
                className="jk-input"
                type="number"
                min={1}
                value={drafts.policy.cooldownMin}
                aria-invalid={Boolean(errorFor("numbers"))}
                onChange={(event) =>
                  updateDraft({
                    policy: {
                      ...drafts.policy,
                      cooldownMin: Number(event.target.value),
                    },
                  })
                }
              />
              {errorFor("numbers") ? (
                <span className="jk-field-error">
                  {t(errorFor("numbers")!.messageKey)}
                </span>
              ) : null}
            </Field>
          </div>

          <div className="jk-callout">
            <span className="jk-dot ok" style={{ marginTop: 5 }} />
            <span>{whitelistPreview}</span>
          </div>
        </div>

        <div className="jk-detail-block">
          <h3>{t("proactiveTitle")}</h3>
          <p className="jk-desc">{t("proactiveDesc")}</p>
          <div className="jk-form">
            <Field label={t("proactiveEnabled")} wide>
              <div className="jk-switch-row">
                <Switch
                  on={drafts.proactive.enabled}
                  label={t("proactiveEnabled")}
                  onChange={(enabled) =>
                    updateDraft({ proactive: { ...drafts.proactive, enabled } })
                  }
                />
                <span className="jk-note">
                  {drafts.proactive.enabled ? t("on") : t("off")}
                </span>
              </div>
            </Field>

            <Field label={t("quiet")} hint={t("quietHint")}>
              <input
                className="jk-input"
                type="text"
                value={drafts.proactive.quietHours}
                placeholder="23:00-08:00"
                data-detail-field="quietHours"
                aria-invalid={Boolean(errorFor("quietHours"))}
                onChange={(event) =>
                  updateDraft({
                    proactive: {
                      ...drafts.proactive,
                      quietHours: event.target.value,
                    },
                  })
                }
              />
              {errorFor("quietHours") ? (
                <span className="jk-field-error">
                  {t(errorFor("quietHours")!.messageKey)}
                </span>
              ) : null}
            </Field>

            <Field label={t("idle")}>
              <input
                className="jk-input"
                type="number"
                min={1}
                value={drafts.proactive.idleMinutes}
                onChange={(event) =>
                  updateDraft({
                    proactive: {
                      ...drafts.proactive,
                      idleMinutes: Number(event.target.value),
                    },
                  })
                }
              />
            </Field>

            <Field label={t("perHourConv")}>
              <input
                className="jk-input"
                type="number"
                min={1}
                value={drafts.proactive.maxPerHourPerConv}
                onChange={(event) =>
                  updateDraft({
                    proactive: {
                      ...drafts.proactive,
                      maxPerHourPerConv: Number(event.target.value),
                    },
                  })
                }
              />
            </Field>

            <Field label={t("perDayConv")}>
              <input
                className="jk-input"
                type="number"
                min={1}
                value={drafts.proactive.maxPerDayPerConv}
                onChange={(event) =>
                  updateDraft({
                    proactive: {
                      ...drafts.proactive,
                      maxPerDayPerConv: Number(event.target.value),
                    },
                  })
                }
              />
            </Field>

            <Field label={t("perHourAcc")}>
              <input
                className="jk-input"
                type="number"
                min={1}
                value={drafts.proactive.accountMaxPerHour}
                onChange={(event) =>
                  updateDraft({
                    proactive: {
                      ...drafts.proactive,
                      accountMaxPerHour: Number(event.target.value),
                    },
                  })
                }
              />
            </Field>

            <Field label={t("allowGroupSilence")}>
              <div className="jk-switch-row">
                <Switch
                  on={drafts.proactive.allowGroupSilence}
                  label={t("allowGroupSilence")}
                  onChange={(allowGroupSilence) =>
                    updateDraft({
                      proactive: { ...drafts.proactive, allowGroupSilence },
                    })
                  }
                />
                <span className="jk-note">
                  {drafts.proactive.allowGroupSilence ? t("on") : t("off")}
                </span>
              </div>
            </Field>

            <Field label={t("allowGroupProactive")}>
              <div className="jk-switch-row">
                <Switch
                  on={drafts.proactive.allowGroupProactive}
                  label={t("allowGroupProactive")}
                  onChange={(allowGroupProactive) =>
                    updateDraft({
                      proactive: { ...drafts.proactive, allowGroupProactive },
                    })
                  }
                />
                <span className="jk-note">
                  {drafts.proactive.allowGroupProactive ? t("on") : t("off")}
                </span>
              </div>
            </Field>
          </div>

          <div className="jk-callout">
            <div style={{ display: "grid", gap: 2 }}>
              <span>
                {t("proactiveSummary", {
                  idle: drafts.proactive.idleMinutes,
                  max: drafts.proactive.maxPerHourPerConv,
                  quiet: drafts.proactive.quietHours || "—",
                })}
              </span>
              <span className="jk-note">
                {t("proactiveTracked", { count: tracked, reminders })}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="jk-detail-section" id={DETAIL_ANCHOR_IDS.credentials}>
        <header className="jk-detail-section-head">
          <h2>{t("detailSectionCredentials")}</h2>
        </header>
        <p className="jk-desc">{t("detailCredentialsDesc")}</p>

        <SecretRow
          t={t}
          name={t("accountKey")}
          hint={t("accountKeyHint")}
          hasKey={account.hasAccountKey}
          secret={drafts.accountKey}
          onChange={(accountKey) => {
            updateDraft({ accountKey });
          }}
        />
        <SecretRow
          t={t}
          name={t("llmApiKey")}
          hint={t("llmApiKeyHint")}
          hasKey={account.hasLlmApiKey}
          secret={drafts.llmApiKey}
          onChange={(llmApiKey) => {
            updateDraft({ llmApiKey });
          }}
        />

        <div className="jk-danger-zone">
          <h3>{t("dangerZoneTitle")}</h3>
          <p className="jk-note">{t("dangerZoneDesc")}</p>
          {removeConfirm ? (
            <InlineConfirm
              message={t("dangerRemoveConfirm", { label: account.label })}
              confirmLabel={removing ? t("busy") : t("dangerConfirmRemove")}
              cancelLabel={t("cancel")}
              busy={removing}
              focusCancel
              onConfirm={() => void handleRemove()}
              onCancel={() => {
                setRemoveConfirm(false);
                setRemoveError("");
              }}
            />
          ) : (
            <div className="jk-actions">
              <Btn kind="danger" small onClick={() => setRemoveConfirm(true)}>
                {t("dangerRemove")}
              </Btn>
            </div>
          )}
          {removeError ? <p className="jk-error">{removeError}</p> : null}
        </div>
      </section>

      {dirty.any || saving ? (
        <div
          className="jk-sticky-bar"
          role="region"
          aria-label={t("settingsUnsaved")}
        >
          <div className="jk-sticky-status">
            <span className="jk-dot warn" aria-hidden="true" />
            <span>{t("settingsUnsaved")}</span>
            {notice ? <span className="jk-notice">{notice}</span> : null}
          </div>
          <div className="jk-sticky-actions">
            <Btn disabled={saving} onClick={discardDraft}>
              {t("settingsDiscard")}
            </Btn>
            <Btn
              kind="primary"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? <Spinner size={12} label={t("busy")} /> : null}
              {saving ? t("busy") : t("save")}
            </Btn>
          </div>
        </div>
      ) : notice ? (
        <p className="jk-notice" role="status">
          {notice}
        </p>
      ) : null}

      {error ? (
        <p className="jk-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
