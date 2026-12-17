import assert from "node:assert/strict";
import test from "node:test";
import {
  beginSecretReplace,
  updateSecretValue,
} from "../lib/account-detail-model.ts";
import {
  buildPresetPayload,
  copyPresetDraft,
  countPresetUsage,
  emptyPresetDraft,
  groupPresets,
  parseArgs,
  parseEnvLines,
  parsePassEnv,
  presetCommandLine,
  presetDraftDirty,
  presetErrors,
  presetToDraft,
  presetUsageCount,
} from "../lib/preset-model.ts";
import type { AccountItem, PresetItem } from "../types.ts";

const ACP: PresetItem = {
  id: "opencode-acp",
  name: "OpenCode (ACP)",
  type: "acp",
  description: "ACP preset",
  command: "opencode",
  args: ["acp"],
  model: "mock/allowed",
  cwd: "/tmp/work",
  env: { OLLAMA_HOST: "http://127.0.0.1:11434" },
  passEnv: ["OPENAI_API_KEY", "GEMINI_API_KEY"],
  idleTimeoutMs: 45_000,
  totalTimeoutMs: 180_000,
  allowInBandFallback: false,
};

const LLM: PresetItem = {
  id: "direct-llm",
  name: "Direct LLM",
  type: "direct-llm",
  description: "HTTP preset",
  baseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
  apiKeyEnv: "JADEKANINCHEN_LLM_API_KEY",
  hasApiKey: true,
  timeoutMs: 30_000,
};

function account(id: string, presetId: string): AccountItem {
  return {
    id,
    label: id,
    apiBase: "https://api.mondchat.com",
    presetId,
    enabled: true,
    groupPolicy: { requireMentionOrReply: true },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    hasAccountKey: true,
    hasLlmApiKey: false,
    runtime: {
      id,
      label: id,
      presetId,
      running: false,
      syncState: "DISCONNECTED",
      platformAccountId: null,
      displayName: null,
      lastError: null,
      lastErrorAt: null,
      startedAt: null,
      stats: null,
    },
  };
}

test("presets split into ACP and Direct-LLM groups with account usage counts", () => {
  const groups = groupPresets([ACP, LLM]);
  assert.deepEqual(
    groups.acp.map((preset) => preset.id),
    ["opencode-acp"],
  );
  assert.deepEqual(
    groups["direct-llm"].map((preset) => preset.id),
    ["direct-llm"],
  );

  const accounts = [
    account("a", "opencode-acp"),
    account("b", "opencode-acp"),
    account("c", "direct-llm"),
  ];
  assert.deepEqual(countPresetUsage(accounts), {
    "opencode-acp": 2,
    "direct-llm": 1,
  });
  assert.equal(presetUsageCount(accounts, "opencode-acp"), 2);
  assert.equal(presetUsageCount(accounts, "missing"), 0);
});

test("env lines, passEnv names and args parse without dropping the wrong type", () => {
  assert.deepEqual(
    parseEnvLines("A=1\n\n# comment\nB = two words\nbad line\n=empty"),
    {
      A: "1",
      B: "two words",
    },
  );
  assert.deepEqual(
    parsePassEnv(
      "OPENAI_API_KEY, GEMINI_API_KEY\nDEEPSEEK_API_KEY, OPENAI_API_KEY",
    ),
    ["OPENAI_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY"],
  );
  assert.deepEqual(parseArgs("  acp   --experimental  "), [
    "acp",
    "--experimental",
  ]);
  assert.equal(presetCommandLine(ACP), "opencode acp");
  assert.equal(
    presetCommandLine(LLM),
    "https://api.deepseek.com/v1 · deepseek-chat",
  );
});

test("draft round-trips an ACP preset without a readable secret", () => {
  const draft = presetToDraft(ACP);
  assert.equal(draft.type, "acp");
  assert.equal(draft.command, "opencode");
  assert.equal(draft.args, "acp");
  assert.equal(draft.acpModel, "mock/allowed");
  assert.equal(draft.passEnv, "OPENAI_API_KEY, GEMINI_API_KEY");
  assert.equal(draft.extraEnv, "OLLAMA_HOST=http://127.0.0.1:11434");
  assert.deepEqual(draft.apiKey, { replacing: false, value: "" });
  assert.equal(presetDraftDirty(draft, presetToDraft(ACP)), false);

  const blankModel = presetToDraft({ ...ACP, model: undefined } as PresetItem);
  assert.equal(blankModel.acpModel, "");
  assert.equal("model" in buildPresetPayload(blankModel), false);

  const llmDraft = presetToDraft(LLM);
  assert.equal(llmDraft.type, "direct-llm");
  assert.equal(llmDraft.model, "deepseek-chat");
  assert.equal(llmDraft.acpModel, "");
  assert.deepEqual(llmDraft.apiKey, { replacing: false, value: "" });
  assert.equal(presetDraftDirty(llmDraft, presetToDraft(LLM)), false);
});

test("empty command and a type/field mismatch are rejected", () => {
  const empty = emptyPresetDraft("acp");
  assert.deepEqual(
    presetErrors(empty).map((entry) => entry.field),
    ["id", "name", "command"],
  );

  const acpOnlyUrl = {
    ...emptyPresetDraft("acp"),
    id: "wrong",
    name: "Wrong",
    baseUrl: "https://api.example.com/v1",
    model: "some-model",
  };
  assert.deepEqual(
    presetErrors(acpOnlyUrl).map((entry) => entry.field),
    ["command"],
  );

  const llmOnlyCommand = {
    ...emptyPresetDraft("direct-llm"),
    id: "wrong",
    name: "Wrong",
    command: "opencode",
    baseUrl: "",
    model: "",
  };
  assert.deepEqual(
    presetErrors(llmOnlyCommand).map((entry) => entry.field),
    ["baseUrl", "model"],
  );

  const llm = { ...presetToDraft(LLM), apiKey: beginSecretReplace() };
  assert.deepEqual(presetErrors(llm), []);
});

test("payload keeps the API key write-only and never mixes ACP / Direct-LLM fields", () => {
  const acpPayload = buildPresetPayload(presetToDraft(ACP));
  assert.equal(acpPayload.type, "acp");
  assert.equal("baseUrl" in acpPayload, false);
  assert.deepEqual(acpPayload.args, ["acp"]);
  assert.equal(acpPayload.model, "mock/allowed");
  assert.deepEqual(acpPayload.passEnv, ["OPENAI_API_KEY", "GEMINI_API_KEY"]);

  const llmDraft = presetToDraft(LLM);
  const untouched = buildPresetPayload(llmDraft);
  assert.equal("apiKey" in untouched, false);
  assert.equal("command" in untouched, false);
  assert.equal("acpModel" in untouched, false);
  assert.equal(untouched.model, "deepseek-chat");

  llmDraft.apiKey = updateSecretValue(beginSecretReplace(), "  sk-new  ");
  const replaced = buildPresetPayload(llmDraft);
  assert.equal(replaced.apiKey, "sk-new");
});

test("dirty comparison ignores formatting but catches real edits and secret replacement", () => {
  const baseline = presetToDraft(ACP);
  const draft = presetToDraft(ACP);
  draft.args = "  acp ";
  draft.passEnv = "GEMINI_API_KEY, OPENAI_API_KEY";
  draft.extraEnv = "OLLAMA_HOST=http://127.0.0.1:11434\n";
  assert.equal(presetDraftDirty(draft, baseline), false);

  draft.name = "Renamed";
  assert.equal(presetDraftDirty(draft, baseline), true);

  const modelChanged = presetToDraft(ACP);
  modelChanged.acpModel = "other/model";
  assert.equal(presetDraftDirty(modelChanged, baseline), true);
  assert.equal(buildPresetPayload(modelChanged).model, "other/model");

  const llm = presetToDraft(LLM);
  llm.apiKey = beginSecretReplace();
  assert.equal(presetDraftDirty(llm, presetToDraft(LLM)), false);
  llm.apiKey = updateSecretValue(llm.apiKey, "sk-new");
  assert.equal(presetDraftDirty(llm, presetToDraft(LLM)), true);
});

test("duplicating a preset creates a free id and never copies the key", () => {
  const copy = copyPresetDraft(LLM, ["direct-llm"]);
  assert.equal(copy.id, "direct-llm-copy");
  assert.equal(copy.name, "Direct LLM (copy)");
  assert.equal(copy.type, "direct-llm");
  assert.deepEqual(copy.apiKey, { replacing: false, value: "" });
  assert.equal(copy.baseUrl, LLM.type === "direct-llm" ? LLM.baseUrl : "");

  const second = copyPresetDraft(LLM, ["direct-llm", "direct-llm-copy"]);
  assert.equal(second.id, "direct-llm-copy-2");
});
