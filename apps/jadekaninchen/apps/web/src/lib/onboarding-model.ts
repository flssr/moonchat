/**
 * Pure state machine and derivations for the 3-step first-run wizard and the
 * overview activation checklist. No DOM, no React: the wizard component only
 * dispatches actions and renders the result, so every transition is testable.
 */

import type { DictKey } from "../locale/index.js";
import type { AccountItem, SyncState } from "../types.js";

export type OnboardingMode = "onboarding" | "quick-add";
export type WorkMode = "acp" | "direct-llm";
export type CredentialField = "label" | "accountKey" | "apiBase";
export type TextField = CredentialField | "workspaceRoot" | "llmApiKey";

export interface OnboardingDraft {
  label: string;
  accountKey: string;
  apiBase: string;
  workMode: WorkMode;
  workspaceRoot: string;
  presetId: string;
  llmApiKey: string;
}

export interface OnboardingState {
  mode: OnboardingMode;
  /** 1-based step index; the last step is the review/submit screen. */
  step: number;
  draft: OnboardingDraft;
  /** True once the user tried to advance, so every field error may render. */
  touched: boolean;
  /**
   * Credential fields the user actually typed into (or pasted into). Field
   * errors only render for these while `touched` is false, so a plain blur —
   * such as opening the logs drawer — never reddens untouched inputs.
   */
  edited: Partial<Record<CredentialField, boolean>>;
  submitting: boolean;
  submitError: string;
}

export interface CredentialError {
  field: CredentialField;
  messageKey: DictKey;
}

export type OnboardingAction =
  | { type: "field"; field: TextField; value: string }
  | { type: "mode"; mode: WorkMode; presetId?: string }
  | { type: "preset"; presetId: string }
  | { type: "next" }
  | { type: "back" }
  | { type: "touch" }
  | { type: "submit" }
  | { type: "submitFailed"; message: string }
  | { type: "submitted" };

export function onboardingStepCount(mode: OnboardingMode): number {
  return mode === "quick-add" ? 2 : 3;
}

export function createOnboardingState(
  draft: Partial<OnboardingDraft> = {},
  mode: OnboardingMode = "onboarding",
): OnboardingState {
  return {
    mode,
    step: 1,
    draft: {
      label: "",
      accountKey: "",
      apiBase: "",
      workMode: "acp",
      workspaceRoot: "",
      presetId: "",
      llmApiKey: "",
      ...draft,
    },
    touched: false,
    edited: {},
    submitting: false,
    submitError: "",
  };
}

export function isApiBaseValid(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true; // falls back to the global default
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    return new URL(trimmed).host.length > 0;
  } catch {
    return false;
  }
}

/** Ordered by visual order so the wizard can focus the first invalid field. */
export function credentialErrors(draft: OnboardingDraft): CredentialError[] {
  const errors: CredentialError[] = [];
  if (!draft.label.trim()) {
    errors.push({ field: "label", messageKey: "onboardingErrLabel" });
  }
  if (!draft.accountKey.trim()) {
    errors.push({ field: "accountKey", messageKey: "onboardingErrKey" });
  }
  if (!isApiBaseValid(draft.apiBase)) {
    errors.push({ field: "apiBase", messageKey: "onboardingErrApiBase" });
  }
  return errors;
}

export function isStepValid(
  state: OnboardingState,
  step: number = state.step,
): boolean {
  if (step !== 1) return true;
  return credentialErrors(state.draft).length === 0;
}

const CREDENTIAL_FIELDS: readonly CredentialField[] = [
  "label",
  "accountKey",
  "apiBase",
];

/**
 * Errors the wizard may render right now: every error after an explicit
 * continue/submit attempt, otherwise only fields the user edited.
 */
export function visibleCredentialErrors(
  state: OnboardingState,
): CredentialError[] {
  const errors = credentialErrors(state.draft);
  if (state.touched) return errors;
  return errors.filter((error) => state.edited[error.field] === true);
}

function markEdited(
  edited: Partial<Record<CredentialField, boolean>>,
  field: TextField,
): Partial<Record<CredentialField, boolean>> {
  if (!(CREDENTIAL_FIELDS as readonly string[]).includes(field)) return edited;
  return { ...edited, [field]: true };
}

export function reduceOnboarding(
  state: OnboardingState,
  action: OnboardingAction,
): OnboardingState {
  const lastStep = onboardingStepCount(state.mode);
  switch (action.type) {
    case "field":
      return {
        ...state,
        draft: { ...state.draft, [action.field]: action.value },
        edited: markEdited(state.edited, action.field),
      };
    case "mode":
      return {
        ...state,
        draft: {
          ...state.draft,
          workMode: action.mode,
          presetId: action.presetId ?? state.draft.presetId,
        },
      };
    case "preset":
      return { ...state, draft: { ...state.draft, presetId: action.presetId } };
    case "next": {
      if (state.submitting || state.step >= lastStep) return state;
      if (!isStepValid(state)) return { ...state, touched: true };
      return {
        ...state,
        step: state.step + 1,
        touched: false,
        edited: {},
        submitError: "",
      };
    }
    case "back":
      if (state.submitting || state.step <= 1) return state;
      return {
        ...state,
        step: state.step - 1,
        touched: false,
        edited: {},
        submitError: "",
      };
    case "touch":
      return state.touched ? state : { ...state, touched: true };
    case "submit":
      if (state.submitting || state.step !== lastStep || !isStepValid(state)) {
        return state.touched ? state : { ...state, touched: true };
      }
      return { ...state, submitting: true, submitError: "" };
    case "submitFailed":
      // A failed create keeps the user on the review step with an inline error.
      return {
        ...state,
        step: lastStep,
        submitting: false,
        submitError: action.message,
      };
    case "submitted":
      return { ...state, submitting: false, submitError: "" };
    default:
      return state;
  }
}

export type ActivationState = "done" | "pending" | "failed";
export type ActivationItemId = "key" | "connection" | "message";

export interface ActivationItem {
  id: ActivationItemId;
  state: ActivationState;
  syncState?: SyncState;
  errorTitle?: string;
  errorRaw?: string;
  conversationCount?: number;
  messageCount?: number;
}

const CONNECTED_STATES: readonly SyncState[] = ["READY", "SYNCING", "LIVE"];

export function deriveActivationChecklist(
  account: AccountItem,
  conversations: { length: number } | number,
  fallbackError?: { title?: string; raw?: string } | null,
): ActivationItem[] {
  const conversationCount =
    typeof conversations === "number" ? conversations : conversations.length;
  const runtime = account.runtime;
  const stats = runtime.stats;
  const messageCount = stats ? stats.inboundReceived + stats.outboundSent : 0;
  const connected = CONNECTED_STATES.includes(runtime.syncState);
  const errorTitle =
    runtime.humanError?.title ||
    runtime.lastError?.split("\n")[0] ||
    (connected ? "" : fallbackError?.title) ||
    "";
  const errorRaw =
    runtime.humanError?.raw ||
    runtime.lastError ||
    (connected ? "" : fallbackError?.raw) ||
    "";

  const connectionState: ActivationState = connected
    ? "done"
    : errorTitle
      ? "failed"
      : "pending";

  return [
    { id: "key", state: account.hasAccountKey ? "done" : "failed" },
    {
      id: "connection",
      state: connectionState,
      syncState: runtime.syncState,
      errorTitle: errorTitle || undefined,
      errorRaw: errorRaw || undefined,
    },
    {
      id: "message",
      state: messageCount > 0 || conversationCount > 0 ? "done" : "pending",
      conversationCount,
      messageCount,
    },
  ];
}

export function activationComplete(items: readonly ActivationItem[]): boolean {
  return items.length > 0 && items.every((item) => item.state === "done");
}

export function checklistStorageKey(accountId: string): string {
  return `jadekaninchen.checklistDismissed.${accountId}`;
}
