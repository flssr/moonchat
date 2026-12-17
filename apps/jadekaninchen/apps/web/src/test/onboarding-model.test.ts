import assert from "node:assert/strict";
import test from "node:test";
import {
  activationComplete,
  checklistStorageKey,
  createOnboardingState,
  credentialErrors,
  deriveActivationChecklist,
  isApiBaseValid,
  onboardingStepCount,
  reduceOnboarding,
  visibleCredentialErrors,
  type OnboardingDraft,
} from "../lib/onboarding-model.ts";
import type { AccountItem, AccountRuntimeStatus, SyncState } from "../types.ts";

const VALID_DRAFT: Partial<OnboardingDraft> = {
  label: "兔子一号",
  accountKey: "mc_agent_test",
  apiBase: "https://api.mondchat.com",
};

function stateAt(
  step: 1 | 2 | 3,
  draft: Partial<OnboardingDraft> = VALID_DRAFT,
) {
  let state = createOnboardingState(draft);
  for (let index = 1; index < step; index += 1) {
    state = reduceOnboarding(state, { type: "next" });
  }
  assert.equal(state.step, step);
  return state;
}

function makeAccount(
  runtime: Partial<AccountRuntimeStatus> = {},
  overrides: Partial<AccountItem> = {},
): AccountItem {
  return {
    id: "acc_1",
    label: "兔子一号",
    apiBase: "https://api.mondchat.com",
    presetId: "opencode-acp",
    enabled: true,
    groupPolicy: { requireMentionOrReply: true },
    createdAt: "2026-12-11T00:00:00.000Z",
    updatedAt: "2026-12-11T00:00:00.000Z",
    hasAccountKey: true,
    hasLlmApiKey: false,
    ...overrides,
    runtime: {
      id: "acc_1",
      label: "兔子一号",
      presetId: "opencode-acp",
      running: false,
      syncState: "DISCONNECTED" as SyncState,
      platformAccountId: null,
      displayName: null,
      lastError: null,
      lastErrorAt: null,
      startedAt: null,
      stats: null,
      humanError: null,
      ...runtime,
    },
  };
}

test("credentialErrors reports the first invalid field in visual order", () => {
  assert.deepEqual(
    credentialErrors(createOnboardingState().draft).map((error) => error.field),
    ["label", "accountKey"],
  );
  assert.deepEqual(
    credentialErrors(createOnboardingState({ label: "  " }).draft).map(
      (error) => error.field,
    ),
    ["label", "accountKey"],
  );
  assert.deepEqual(
    credentialErrors(
      createOnboardingState({ label: "兔子", accountKey: "" }).draft,
    ).map((error) => error.field),
    ["accountKey"],
  );
  assert.deepEqual(
    credentialErrors(
      createOnboardingState({
        label: "兔子",
        accountKey: "mc_agent_x",
        apiBase: "ftp://x",
      }).draft,
    ).map((error) => error.field),
    ["apiBase"],
  );
  assert.deepEqual(
    credentialErrors(
      createOnboardingState({
        label: "兔子",
        accountKey: "mc_agent_x",
        apiBase: "",
      }).draft,
    ),
    [],
  );
});

test("isApiBaseValid only accepts http(s) URLs and treats blank as default", () => {
  assert.equal(isApiBaseValid(""), true);
  assert.equal(isApiBaseValid("   "), true);
  assert.equal(isApiBaseValid("https://api.mondchat.com"), true);
  assert.equal(isApiBaseValid("http://127.0.0.1:17890"), true);
  assert.equal(isApiBaseValid("api.mondchat.com"), false);
  assert.equal(isApiBaseValid("ftp://api.mondchat.com"), false);
  assert.equal(isApiBaseValid("https://"), false);
});

test("next blocks on an invalid step 1 and stays there", () => {
  let state = createOnboardingState({ label: "" });
  state = reduceOnboarding(state, { type: "next" });
  assert.equal(state.step, 1);
  assert.equal(state.touched, true);
});

test("untouched fields never render errors, so a blur (e.g. opening logs) stays clean", () => {
  const state = createOnboardingState();
  assert.deepEqual(visibleCredentialErrors(state), []);
  // No action is dispatched on blur any more; only field edits or Continue do.
  assert.deepEqual(visibleCredentialErrors(state), []);
});

test("only the field the user edited shows an error before Continue", () => {
  let state = createOnboardingState();
  state = reduceOnboarding(state, {
    type: "field",
    field: "label",
    value: "兔子",
  });
  // Editing a valid label must not redden the still-empty account_key.
  assert.deepEqual(visibleCredentialErrors(state), []);

  state = reduceOnboarding(state, {
    type: "field",
    field: "accountKey",
    value: "mc",
  });
  state = reduceOnboarding(state, {
    type: "field",
    field: "accountKey",
    value: "",
  });
  assert.deepEqual(
    visibleCredentialErrors(state).map((error) => error.field),
    ["accountKey"],
  );

  state = reduceOnboarding(state, {
    type: "field",
    field: "label",
    value: "  ",
  });
  assert.deepEqual(
    visibleCredentialErrors(state).map((error) => error.field),
    ["label", "accountKey"],
  );
});

test("clicking Continue reveals every error; advancing resets the edit marks", () => {
  let state = createOnboardingState({ accountKey: "mc_agent_test" });
  state = reduceOnboarding(state, { type: "next" });
  assert.equal(state.step, 1);
  assert.equal(state.touched, true);
  assert.deepEqual(
    visibleCredentialErrors(state).map((error) => error.field),
    ["label"],
  );

  state = reduceOnboarding(state, {
    type: "field",
    field: "label",
    value: "兔子一号",
  });
  state = reduceOnboarding(state, { type: "next" });
  assert.equal(state.step, 2);
  assert.deepEqual(state.edited, {});

  state = reduceOnboarding(state, { type: "back" });
  assert.deepEqual(visibleCredentialErrors(state), []);
});

test("next walks 1 → 2 → 3 and stops on the last step", () => {
  let state = createOnboardingState(VALID_DRAFT);
  state = reduceOnboarding(state, { type: "next" });
  assert.equal(state.step, 2);
  assert.equal(state.touched, false);
  state = reduceOnboarding(state, { type: "next" });
  assert.equal(state.step, 3);
  state = reduceOnboarding(state, { type: "next" });
  assert.equal(state.step, 3);
});

test("back walks 3 → 2 → 1 and stops at the first step", () => {
  let state = stateAt(3);
  state = reduceOnboarding(state, { type: "back" });
  assert.equal(state.step, 2);
  state = reduceOnboarding(state, { type: "back" });
  assert.equal(state.step, 1);
  state = reduceOnboarding(state, { type: "back" });
  assert.equal(state.step, 1);
});

test("back clears a previous submit error", () => {
  let state = reduceOnboarding(stateAt(3), { type: "submit" });
  state = reduceOnboarding(state, {
    type: "submitFailed",
    message: "HTTP 500",
  });
  assert.equal(state.submitError, "HTTP 500");
  state = reduceOnboarding(state, { type: "back" });
  assert.equal(state.submitError, "");
});

test("submit is rejected before the last step", () => {
  const state = reduceOnboarding(createOnboardingState(VALID_DRAFT), {
    type: "submit",
  });
  assert.equal(state.submitting, false);
  assert.equal(state.step, 1);
  assert.equal(state.touched, true);
});

test("a failed submit returns to the review step with an inline error and re-enables retry", () => {
  let state = reduceOnboarding(stateAt(3), { type: "submit" });
  assert.equal(state.submitting, true);
  state = reduceOnboarding(state, {
    type: "submitFailed",
    message: "账号名称不能为空",
  });
  assert.equal(state.step, 3);
  assert.equal(state.submitting, false);
  assert.equal(state.submitError, "账号名称不能为空");
  state = reduceOnboarding(state, { type: "submit" });
  assert.equal(state.submitting, true);
  assert.equal(state.submitError, "");
});

test("quick-add reuses two steps and submits from step 2", () => {
  assert.equal(onboardingStepCount("quick-add"), 2);
  assert.equal(onboardingStepCount("onboarding"), 3);
  let state = createOnboardingState(VALID_DRAFT, "quick-add");
  state = reduceOnboarding(state, { type: "next" });
  assert.equal(state.step, 2);
  state = reduceOnboarding(state, { type: "next" });
  assert.equal(state.step, 2);
  state = reduceOnboarding(state, { type: "submit" });
  assert.equal(state.submitting, true);
});

test("checklist marks a missing key as failed", () => {
  const items = deriveActivationChecklist(
    makeAccount({}, { hasAccountKey: false }),
    0,
  );
  assert.equal(items[0].state, "failed");
});

test("checklist connection follows READY / SYNCING / LIVE and errors", () => {
  for (const syncState of ["READY", "SYNCING", "LIVE"] as SyncState[]) {
    const items = deriveActivationChecklist(makeAccount({ syncState }), 0);
    assert.equal(items[1].state, "done");
  }

  const connecting = deriveActivationChecklist(
    makeAccount({ syncState: "CONNECTING", running: true }),
    0,
  );
  assert.equal(connecting[1].state, "pending");

  const failed = deriveActivationChecklist(
    makeAccount({
      syncState: "DISCONNECTED",
      lastError: "HTTP 401 invalid account_key",
      humanError: {
        category: "auth",
        title: "鉴权失败",
        suggestion: "重新粘贴 account_key",
        raw: "HTTP 401 invalid account_key",
      },
    }),
    0,
  );
  assert.equal(failed[1].state, "failed");
  assert.equal(failed[1].errorTitle, "鉴权失败");
  assert.equal(failed[1].errorRaw, "HTTP 401 invalid account_key");

  const legacyError = deriveActivationChecklist(
    makeAccount({ lastError: "connect ECONNREFUSED\nstack line" }),
    0,
  );
  assert.equal(legacyError[1].state, "failed");
  assert.equal(legacyError[1].errorTitle, "connect ECONNREFUSED");
});

test("a create-time start error fails the checklist until a retry clears it", () => {
  const account = makeAccount({ syncState: "DISCONNECTED" });
  const withStartError = deriveActivationChecklist(account, 0, {
    title: "无法连接 MondChat",
    raw: "fetch failed",
  });
  assert.equal(withStartError[1].state, "failed");
  assert.equal(withStartError[1].errorTitle, "无法连接 MondChat");

  const connected = makeAccount({ syncState: "READY" });
  assert.equal(
    deriveActivationChecklist(connected, 0, { title: "stale" })[1].state,
    "done",
  );
});

test("checklist message row completes on conversations or message stats", () => {
  assert.equal(deriveActivationChecklist(makeAccount(), 0)[2].state, "pending");
  assert.equal(deriveActivationChecklist(makeAccount(), 2)[2].state, "done");

  const withStats = makeAccount({
    stats: {
      inboundReceived: 1,
      inboundFilteredEcho: 0,
      inboundFilteredBacklog: 0,
      inboundFilteredGroupGate: 0,
      turnsExecuted: 1,
      turnsFailed: 0,
      turnsSilent: 0,
      outboundSent: 0,
    },
  });
  const items = deriveActivationChecklist(withStats, 0);
  assert.equal(items[2].state, "done");
  assert.equal(items[2].messageCount, 1);
});

test("activationComplete needs every row done", () => {
  const ready = makeAccount({ syncState: "LIVE" });
  assert.equal(activationComplete(deriveActivationChecklist(ready, 1)), true);
  assert.equal(activationComplete(deriveActivationChecklist(ready, 0)), false);
  assert.equal(activationComplete([]), false);
});

test("checklist dismissal is stored per account", () => {
  assert.equal(
    checklistStorageKey("acc_1"),
    "jadekaninchen.checklistDismissed.acc_1",
  );
  assert.notEqual(checklistStorageKey("acc_1"), checklistStorageKey("acc_2"));
});
