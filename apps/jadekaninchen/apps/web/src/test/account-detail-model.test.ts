import assert from "node:assert/strict";
import test from "node:test";
import {
  accountDetailDirty,
  accountDetailErrors,
  beginSecretReplace,
  buildAccountPatch,
  buildProactivePatch,
  cancelSecretReplace,
  draftsFromAccount,
  isDefaultProactiveDraft,
  isPolicyDirty,
  isSecretReplaceDirty,
  parseGroupNumbersStrict,
  parseSenderIds,
  updateSecretValue,
} from "../lib/account-detail-model.ts";
import type { AccountItem, ProactiveConfig } from "../types.ts";

const PROACTIVE: ProactiveConfig = {
  enabled: true,
  quietHours: "23:00-08:00",
  idleMinutes: 120,
  allowGroupSilence: false,
  allowGroupProactive: false,
  maxPerHourPerConv: 1,
  maxPerDayPerConv: 3,
  accountMaxPerHour: 6,
  maxUnansweredStreak: 2,
  maxSilentStreak: 3,
  utcOffsetHours: 8,
};

function account(): AccountItem {
  return {
    id: "acc-1",
    label: "兔子一号",
    apiBase: "https://api.mondchat.com",
    presetId: "opencode-acp",
    enabled: true,
    persona: "default",
    groupPolicy: {
      requireMentionOrReply: true,
      allowedRoomIds: ["1", "3"],
      ignoreSenderIds: ["100000010"],
      maxConsecutiveAutoReplies: 3,
      cooldownMs: 300_000,
    },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    hasAccountKey: true,
    hasLlmApiKey: false,
    runtime: {
      id: "acc-1",
      label: "兔子一号",
      presetId: "opencode-acp",
      running: true,
      syncState: "LIVE",
      platformAccountId: "100000001",
      displayName: "兔子一号",
      lastError: null,
      lastErrorAt: null,
      startedAt: null,
      stats: null,
    },
  };
}

test("a draft mirrored from the account is not dirty", () => {
  const drafts = draftsFromAccount(account(), PROACTIVE);
  const dirty = accountDetailDirty(drafts, account(), PROACTIVE);
  assert.deepEqual(dirty, {
    base: false,
    policy: false,
    proactive: false,
    credentials: false,
    any: false,
  });
  assert.deepEqual(buildAccountPatch(drafts, account()), {});
  assert.equal(buildProactivePatch(drafts, PROACTIVE), null);
  assert.deepEqual(accountDetailErrors(drafts, PROACTIVE), []);
});

test("editing one section only marks that section dirty and aggregates", () => {
  const drafts = draftsFromAccount(account(), PROACTIVE);
  drafts.base.label = "兔子二号";
  let dirty = accountDetailDirty(drafts, account(), PROACTIVE);
  assert.equal(dirty.base, true);
  assert.equal(dirty.policy, false);
  assert.equal(dirty.proactive, false);
  assert.equal(dirty.any, true);
  assert.deepEqual(buildAccountPatch(drafts, account()), {
    label: "兔子二号",
    presetId: "opencode-acp",
    apiBase: "https://api.mondchat.com",
  });

  drafts.policy.requireMention = false;
  drafts.proactive.idleMinutes = 30;
  dirty = accountDetailDirty(drafts, account(), PROACTIVE);
  assert.equal(dirty.policy, true);
  assert.equal(dirty.proactive, true);
  assert.equal(dirty.any, true);
});

test("opening the replace field with no value is not dirty and never submits a key", () => {
  const drafts = draftsFromAccount(account(), PROACTIVE);
  drafts.accountKey = beginSecretReplace();
  drafts.llmApiKey = beginSecretReplace();

  assert.equal(isSecretReplaceDirty(drafts.accountKey), false);
  assert.equal(
    accountDetailDirty(drafts, account(), PROACTIVE).credentials,
    false,
  );
  assert.equal("accountKey" in buildAccountPatch(drafts, account()), false);
  assert.equal("llmApiKey" in buildAccountPatch(drafts, account()), false);

  drafts.accountKey = updateSecretValue(drafts.accountKey, "  new-key  ");
  assert.equal(isSecretReplaceDirty(drafts.accountKey), true);
  assert.equal(
    accountDetailDirty(drafts, account(), PROACTIVE).credentials,
    true,
  );
  assert.deepEqual(buildAccountPatch(drafts, account()), {
    accountKey: "new-key",
  });

  drafts.accountKey = cancelSecretReplace();
  assert.deepEqual(buildAccountPatch(drafts, account()), {});
});

test("invalid group numbers are rejected, not silently accepted", () => {
  const parsed = parseGroupNumbersStrict("G1, abc, 3");
  assert.deepEqual(parsed.numbers, ["1", "3"]);
  assert.deepEqual(parsed.invalid, ["abc"]);

  const senders = parseSenderIds("100000010, bot-x");
  assert.deepEqual(senders.numbers, ["100000010"]);
  assert.deepEqual(senders.invalid, ["bot-x"]);

  const drafts = draftsFromAccount(account(), PROACTIVE);
  drafts.policy.whitelistText = "G1, abc";
  const errors = accountDetailErrors(drafts, PROACTIVE);
  assert.ok(errors.some((entry) => entry.field === "whitelist"));
  assert.ok(isPolicyDirty(drafts.policy, account()));

  const patch = buildAccountPatch(drafts, account());
  assert.deepEqual(patch.groupPolicy?.allowedRoomIds, ["1"]);
});

test("group number order and G prefix do not count as edits", () => {
  const drafts = draftsFromAccount(account(), PROACTIVE);
  drafts.policy.whitelistText = "3, G1";
  drafts.policy.ignoreSendersText = "100000010";
  assert.equal(isPolicyDirty(drafts.policy, account()), false);
});

test("proactive is not compared before its config loads", () => {
  const drafts = draftsFromAccount(account(), null);
  assert.equal(accountDetailDirty(drafts, account(), null).proactive, false);
  assert.equal(buildProactivePatch(drafts, null), null);
  assert.equal(isDefaultProactiveDraft(drafts.proactive), true);
  drafts.proactive.idleMinutes = 30;
  assert.equal(isDefaultProactiveDraft(drafts.proactive), false);
});

test("invalid base fields and quiet hours are reported in visual order", () => {
  const drafts = draftsFromAccount(account(), PROACTIVE);
  drafts.base.label = "   ";
  drafts.base.apiBase = "ftp://nope";
  drafts.policy.ignoreSendersText = "x";
  drafts.policy.cooldownMin = 0;
  drafts.proactive.quietHours = "23:00~08:00";
  const errors = accountDetailErrors(drafts, PROACTIVE).map(
    (entry) => entry.field,
  );
  assert.deepEqual(errors, [
    "label",
    "apiBase",
    "ignoreSenders",
    "numbers",
    "quietHours",
  ]);
});
