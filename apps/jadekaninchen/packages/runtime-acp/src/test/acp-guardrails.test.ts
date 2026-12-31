import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BUILTIN_STICKERS } from "@jadekaninchen/core";
import {
  DEFAULT_PRESETS,
  type HarnessProfileConfig,
  type TurnContext,
} from "@jadekaninchen/core";
import {
  AcpAgentAdapter,
  extractAcpModelConfigOption,
  isAllowedMcpToolPermission,
  McpTurnBridge,
  sanitizeChildEnv,
} from "../index.js";

const MOCK_AGENT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-acp-agent.js",
);

function makeContext(text = "你好呀"): TurnContext {
  return {
    accountId: "acc1",
    selfDisplayName: "Bunny",
    conversationKey: "dm:200",
    conversationType: "dm",
    conversationRef: "200",
    messages: [
      {
        messageId: "m100",
        conversationId: "c1",
        convSeq: "10",
        senderId: "200",
        clientMessageId: null,
        text,
        sentAt: "2026-12-11T00:00:00Z",
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      },
    ],
    persona: null,
    mood: null,
    memorySummary: null,
    memoryFacts: [],
    recentRawLines: [],
    isProactive: false,
  };
}

async function silentTurn(adapter: AcpAgentAdapter, workspaceDir: string) {
  return adapter.runTurn({
    accountId: "acc1",
    conversationKey: "dm:200",
    workspaceDir,
    context: makeContext("model selection test"),
    tools: {
      getUnread: async () => ({
        conversationKey: "dm:200",
        conversationType: "dm",
        conversationRef: "200",
        messages: [],
      }),
      sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
    },
  });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("L4 ACP Runtime Security Guardrails", () => {
  it("enforces fs/terminal disabled, permission deny/allow, isolated cwd, stripped secrets, and narrow MCP tools", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-test-"));
    const workspaceDir = path.join(tmpDir, "workspaces", "dm_200");
    const auditFile = path.join(tmpDir, "audit.json");
    const sentMessages: Array<{ text: string; replyToMessageId?: string }> = [];

    process.env.MONDCHAT_ACCOUNT_KEY = "SHOULD_NEVER_LEAK_TO_ACP";
    process.env.GEMINI_API_KEY = "SHOULD_NEVER_LEAK_GEMINI_KEY";
    process.env.OPENAI_API_KEY = "SHOULD_NEVER_LEAK_OPENAI_KEY";
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp",
        name: "Mock ACP",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: "normal", MOCK_ACP_AUDIT_FILE: auditFile },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      const ctx = makeContext("测试安全护栏");
      const result = await adapter.runTurn({
        accountId: "acc1",
        conversationKey: "dm:200",
        workspaceDir,
        context: ctx,
        tools: {
          getUnread: async () => ({
            conversationKey: "dm:200",
            conversationType: "dm",
            conversationRef: "200",
            messages: ctx.messages.map((m) => ({
              messageId: m.messageId,
              convSeq: m.convSeq,
              senderId: m.senderId,
              text: m.text,
              sentAt: m.sentAt,
              replyTo: m.replyTo,
            })),
          }),
          sendMessage: async (input) => {
            sentMessages.push(input);
            return { sentCount: 1, messageIds: ["out-1"] };
          },
        },
      });

      assert.equal(result.sentViaTool, true);
      assert.equal(result.sentCount, 1);
      assert.equal(result.silent, false);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].text, "ACP收到: 测试安全护栏");
      assert.equal(sentMessages[0].replyToMessageId, "m100");

      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as Record<
        string,
        unknown
      >;
      // 1. initialize disabled fs & terminal
      assert.deepEqual(audit.initializeCaps, {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      });
      // 2. isolated cwd has ONLY AGENTS.md
      assert.deepEqual(audit.cwdFiles, ["AGENTS.md"]);
      const agentsMd = fs.readFileSync(
        path.join(workspaceDir, "AGENTS.md"),
        "utf8",
      );
      for (const sticker of BUILTIN_STICKERS) {
        assert.ok(agentsMd.includes(`[表情:${sticker.name}]`));
      }
      // 3. secret & host LLM API keys stripped (C)
      assert.equal(audit.hasSecretEnv, false);
      assert.equal(audit.hasLeakedLlmEnv, false);
      // 4. fs/read_text_file and terminal/create rejected with -32003
      assert.equal(
        (audit.fsReadError as Record<string, unknown>)?.code,
        -32003,
      );
      assert.equal(
        (audit.terminalCreateError as Record<string, unknown>)?.code,
        -32003,
      );
      // 5. bash & B3 spoofed-title execute permission denied, structured mondchat_send allowed
      assert.deepEqual(audit.bashPermissionOutcome, {
        outcome: { outcome: "selected", optionId: "reject-1" },
      });
      assert.deepEqual(audit.spoofedTitlePermissionOutcome, {
        outcome: { outcome: "selected", optionId: "reject-1" },
      });
      assert.deepEqual(audit.mcpPermissionOutcome, {
        outcome: { outcome: "selected", optionId: "allow-1" },
      });
      // 6. Narrow MCP exposes ONLY mondchat_unread & mondchat_send
      assert.deepEqual(audit.mcpToolsList, [
        "mondchat_unread",
        "mondchat_send",
      ]);
      // 7. stderr drained cleanly
      assert.ok((result.stderrTail?.length ?? 0) > 0);
    } finally {
      delete process.env.MONDCHAT_ACCOUNT_KEY;
      delete process.env.GEMINI_API_KEY;
      delete process.env.OPENAI_API_KEY;
      await adapter.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves silence when agent finishes without calling mondchat_send", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-silent-"));
    const workspaceDir = path.join(tmpDir, "workspaces", "dm_200");
    let sendCalls = 0;

    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-silent",
        name: "Mock ACP Silent",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: "silent" },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      const ctx = makeContext("不必回复");
      const result = await adapter.runTurn({
        accountId: "acc1",
        conversationKey: "dm:200",
        workspaceDir,
        context: ctx,
        tools: {
          getUnread: async () => ({
            conversationKey: "dm:200",
            conversationType: "dm",
            conversationRef: "200",
            messages: [],
          }),
          sendMessage: async () => {
            sendCalls += 1;
            return { sentCount: 1, messageIds: ["x"] };
          },
        },
      });
      assert.equal(result.sentViaTool, false);
      assert.equal(result.silent, true);
      assert.equal(sendCalls, 0);
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });

  it("kills entire process tree (including stubborn grandchild) on idle timeout and does not retry", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-hang-"));
    const workspaceDir = path.join(tmpDir, "workspaces", "dm_200");
    const auditFile = path.join(tmpDir, "audit-hang.json");

    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-hang",
        name: "Mock ACP Hang",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: "hang", MOCK_ACP_AUDIT_FILE: auditFile },
        idleTimeoutMs: 400,
        totalTimeoutMs: 2000,
      },
    });

    try {
      const ctx = makeContext("hang test");
      await assert.rejects(
        () =>
          adapter.runTurn({
            accountId: "acc1",
            conversationKey: "dm:200",
            workspaceDir,
            context: ctx,
            tools: {
              getUnread: async () => ({
                conversationKey: "dm:200",
                conversationType: "dm",
                conversationRef: "200",
                messages: [],
              }),
              sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
            },
          }),
        /idle timeout/i,
      );

      // Give OS a brief beat to finish reaping the killed process tree.
      await new Promise((r) => setTimeout(r, 250));
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
        grandchildPid?: number;
      };
      assert.ok(
        audit.grandchildPid && audit.grandchildPid > 0,
        "Expected grandchild PID",
      );
      assert.equal(
        isProcessAlive(audit.grandchildPid!),
        false,
        `Grandchild PID ${audit.grandchildPid} survived process-tree kill!`,
      );
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });

  it("#8 rejects null / non-object JSON payloads on McpTurnBridge with 400 without crashing host", async () => {
    const bridge = new McpTurnBridge("dm:200");
    const url = await bridge.start();
    bridge.setActiveTurn({
      getUnread: async () => ({
        conversationKey: "dm:200",
        conversationType: "dm",
        conversationRef: "200",
        messages: [],
      }),
      sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
    });

    try {
      for (const badBody of [
        "null",
        "[]",
        "123",
        '{"tool":"mondchat_send","args":null}',
      ]) {
        const res = await fetch(`${url}/tool`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-jk-bridge-token": bridge.token,
          },
          body: badBody,
        });
        assert.equal(
          res.status,
          400,
          `Expected 400 for body=${badBody}, got ${res.status}`,
        );
      }
    } finally {
      await bridge.stop();
    }
  });

  it("R2 allows valid ACP ToolKind mondchat tools while rejecting execute/edit/delete/title-spoof; R1 passes explicit preset passEnv only", () => {
    // R2 + B3: dangerous kinds & free-text title spoofs MUST be rejected
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { title: "mondchat_send", kind: "execute" },
      }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { name: "mondchat_send", kind: "execute" },
      }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { name: "mondchat_send", kind: "edit" },
      }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { name: "mondchat_send", kind: "delete" },
      }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { title: "mondchat_send", kind: "other" },
      }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({ toolCall: { name: "bash", kind: "other" } }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: {
          kind: "other",
          serverName: "evil-mcp",
          name: "mondchat_send",
        },
      }),
      false,
    );
    // R2: Valid real ACP ToolKind ('other' / 'read' / omitted) with exact mondchat tool name MUST be allowed!
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { kind: "other", name: "mondchat_send" },
      }),
      true,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { kind: "read", name: "mondchat_unread" },
      }),
      true,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { kind: "other", name: "mondchat__mondchat_send" },
      }),
      true,
    );

    // R1: Default presets pass ONLY their declared provider credentials,
    // while ALWAYS stripping MondChat & Jadekaninchen platform secrets.
    const hostEnv = {
      PATH: "/usr/bin",
      GEMINI_API_KEY: "gem-host-key",
      OPENAI_API_KEY: "oa-host-key",
      DEEPSEEK_API_KEY: "ds-host-key",
      MONDCHAT_ACCOUNT_KEY: "mc-host-secret",
    };

    const antigravityPreset = DEFAULT_PRESETS.find(
      (p) => p.id === "antigravity",
    ) as HarnessProfileConfig;
    const antigravityEnv = sanitizeChildEnv(
      hostEnv,
      antigravityPreset.env,
      antigravityPreset.passEnv,
    );
    assert.equal(antigravityEnv.GEMINI_API_KEY, undefined);
    assert.equal(antigravityEnv.OPENAI_API_KEY, undefined);
    assert.equal(antigravityEnv.MONDCHAT_ACCOUNT_KEY, undefined);

    const codexPreset = DEFAULT_PRESETS.find(
      (p) => p.id === "codex",
    ) as HarnessProfileConfig;
    const codexEnv = sanitizeChildEnv(
      hostEnv,
      codexPreset.env,
      codexPreset.passEnv,
    );
    assert.equal(codexEnv.OPENAI_API_KEY, "oa-host-key");
    assert.equal(codexEnv.DEEPSEEK_API_KEY, undefined);
    assert.equal(codexEnv.MONDCHAT_ACCOUNT_KEY, undefined);

    const dshPreset = DEFAULT_PRESETS.find(
      (p) => p.id === "dsh",
    ) as HarnessProfileConfig;
    const dshEnv = sanitizeChildEnv(hostEnv, dshPreset.env, dshPreset.passEnv);
    assert.equal(dshEnv.DEEPSEEK_API_KEY, "ds-host-key");
    assert.equal(dshEnv.OPENAI_API_KEY, undefined);
    assert.equal(dshEnv.MONDCHAT_ACCOUNT_KEY, undefined);

    const opencodePreset = DEFAULT_PRESETS.find(
      (p) => p.id === "opencode",
    ) as HarnessProfileConfig;
    const opencodeEnv = sanitizeChildEnv(
      hostEnv,
      opencodePreset.env,
      opencodePreset.passEnv,
    );
    assert.equal(opencodeEnv.OPENAI_API_KEY, "oa-host-key");
    assert.equal(opencodeEnv.GEMINI_API_KEY, "gem-host-key");
    assert.equal(opencodeEnv.MONDCHAT_ACCOUNT_KEY, undefined);

    // Preset with no passEnv receives zero LLM keys
    const bareEnv = sanitizeChildEnv(hostEnv, { PRESET_CUSTOM_FLAG: "1" }, []);
    assert.equal(bareEnv.PATH, "/usr/bin");
    assert.equal(bareEnv.PRESET_CUSTOM_FLAG, "1");
    assert.equal(bareEnv.GEMINI_API_KEY, undefined);
    assert.equal(bareEnv.OPENAI_API_KEY, undefined);
  });

  it("selects the optional ACP preset model via session/set_config_option after session/new", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-model-"));
    const auditFile = path.join(tmpDir, "audit.json");
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-model",
        name: "Mock ACP Model",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        model: "  mock/allowed  ",
        env: { MOCK_ACP_MODE: "thought", MOCK_ACP_AUDIT_FILE: auditFile },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      const result = await silentTurn(adapter, path.join(tmpDir, "ws"));
      assert.equal(result.silent, true);
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as Record<
        string,
        unknown
      >;
      assert.deepEqual(audit.configOptionCalls, [
        {
          sessionId: "mock-session-1",
          configId: "model",
          value: "mock/allowed",
        },
      ]);
      assert.equal(audit.selectedModel, "mock/allowed");
      const order = (audit.methodOrder as string[]).filter((method) =>
        method.startsWith("session/"),
      );
      assert.deepEqual(order, [
        "session/new",
        "session/set_config_option",
        "session/prompt",
      ]);
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });

  it("rejects an ACP model not offered by the agent, with available options, before prompting", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-acp-model-missing-"),
    );
    const auditFile = path.join(tmpDir, "audit.json");
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-model-missing",
        name: "Mock ACP Missing Model",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        model: "mock/forbidden",
        env: { MOCK_ACP_MODE: "silent", MOCK_ACP_AUDIT_FILE: auditFile },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      await assert.rejects(
        () => silentTurn(adapter, path.join(tmpDir, "ws")),
        /ACP agent does not offer model "mock\/forbidden".*mock\/default, mock\/allowed/,
      );
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as Record<
        string,
        unknown
      >;
      assert.deepEqual(audit.configOptionCalls, []);
      assert.equal(
        (audit.methodOrder as string[]).includes("session/prompt"),
        false,
      );
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });

  it("surfaces the agent JSON-RPC rejection when session/set_config_option refuses a model", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-acp-model-reject-"),
    );
    const auditFile = path.join(tmpDir, "audit.json");
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-model-reject",
        name: "Mock ACP Reject Model",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        model: "mock/unknown",
        env: {
          MOCK_ACP_MODE: "silent",
          MOCK_ACP_MODEL_MODE: "reject",
          MOCK_ACP_AUDIT_FILE: auditFile,
        },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      await assert.rejects(
        () => silentTurn(adapter, path.join(tmpDir, "ws")),
        /ACP agent rejected model "mock\/unknown".*-32602.*model not found: mock\/unknown/,
      );
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as Record<
        string,
        unknown
      >;
      assert.deepEqual(audit.configOptionCalls, [
        {
          sessionId: "mock-session-1",
          configId: "model",
          value: "mock/unknown",
        },
      ]);
      assert.equal(
        (audit.methodOrder as string[]).includes("session/prompt"),
        false,
      );
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });

  it("reports unsupported model selection clearly when the agent lacks session/set_config_option", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-acp-model-unsupported-"),
    );
    const auditFile = path.join(tmpDir, "audit.json");
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-model-unsupported",
        name: "Mock ACP Unsupported Model",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        model: "mock/allowed",
        env: {
          MOCK_ACP_MODE: "silent",
          MOCK_ACP_MODEL_MODE: "unsupported",
          MOCK_ACP_AUDIT_FILE: auditFile,
        },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      await assert.rejects(
        () => silentTurn(adapter, path.join(tmpDir, "ws")),
        /ACP agent does not support selecting model "mock\/allowed" via session\/set_config_option/,
      );
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as Record<
        string,
        unknown
      >;
      assert.deepEqual(audit.configOptionCalls, [
        {
          sessionId: "mock-session-1",
          configId: "model",
          value: "mock/allowed",
        },
      ]);
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });

  it("handles empty selectable model options and skips selection when model is blank", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-acp-model-empty-"),
    );
    const emptyAuditFile = path.join(tmpDir, "audit-empty.json");
    const emptyAdapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-model-empty",
        name: "Mock ACP Empty Model Options",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        model: "mock/allowed",
        env: {
          MOCK_ACP_MODE: "silent",
          MOCK_ACP_MODEL_MODE: "empty",
          MOCK_ACP_AUDIT_FILE: emptyAuditFile,
        },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });
    const blankAuditFile = path.join(tmpDir, "audit-blank.json");
    const blankAdapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-model-blank",
        name: "Mock ACP Blank Model",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        model: "   ",
        env: { MOCK_ACP_MODE: "silent", MOCK_ACP_AUDIT_FILE: blankAuditFile },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      const emptyResult = await silentTurn(
        emptyAdapter,
        path.join(tmpDir, "ws-empty"),
      );
      assert.equal(emptyResult.silent, true);
      const emptyAudit = JSON.parse(
        fs.readFileSync(emptyAuditFile, "utf8"),
      ) as Record<string, unknown>;
      assert.deepEqual(emptyAudit.configOptionCalls, [
        {
          sessionId: "mock-session-1",
          configId: "model",
          value: "mock/allowed",
        },
      ]);
      assert.equal(emptyAudit.selectedModel, "mock/allowed");

      const blankResult = await silentTurn(
        blankAdapter,
        path.join(tmpDir, "ws-blank"),
      );
      assert.equal(blankResult.silent, true);
      const blankAudit = JSON.parse(
        fs.readFileSync(blankAuditFile, "utf8"),
      ) as Record<string, unknown>;
      assert.deepEqual(blankAudit.configOptionCalls, []);
      assert.equal(blankAudit.selectedModel, null);
    } finally {
      await emptyAdapter.shutdown();
      await blankAdapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });

  it("extracts the model config option from ACP configOptions safely", () => {
    assert.equal(extractAcpModelConfigOption(undefined), null);
    assert.equal(extractAcpModelConfigOption([]), null);
    assert.equal(
      extractAcpModelConfigOption([{ id: "mode", options: [] }]),
      null,
    );
    assert.deepEqual(
      extractAcpModelConfigOption([
        {
          id: "model",
          category: "model",
          currentValue: "a/b",
          options: [{ value: "a/b" }, { value: "c/d" }],
        },
      ]),
      { id: "model", options: ["a/b", "c/d"], currentValue: "a/b" },
    );
    assert.deepEqual(
      extractAcpModelConfigOption([
        { id: "custom-model", category: "model", options: [] },
      ]),
      { id: "custom-model", options: [], currentValue: undefined },
    );
  });

  it("exposes mondchat_summarize when memory tools are enabled and allows it through ACP permissions", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-summary-"));
    const workspaceDir = path.join(tmpDir, "workspaces", "dm_200");
    const auditFile = path.join(tmpDir, "audit.json");
    let summarizeCalls = 0;
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-summary",
        name: "Mock ACP Summary",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: "normal", MOCK_ACP_AUDIT_FILE: auditFile },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });
    try {
      await adapter.runTurn({
        accountId: "acc1",
        conversationKey: "dm:200",
        workspaceDir,
        context: makeContext("帮我触发一次摘要"),
        tools: {
          getUnread: async () => ({
            conversationKey: "dm:200",
            conversationType: "dm",
            conversationRef: "200",
            messages: [
              {
                messageId: "m100",
                convSeq: "10",
                senderId: "200",
                text: "帮我触发一次摘要",
                sentAt: "2026-12-11T00:00:00Z",
                replyTo: null,
              },
            ],
          }),
          sendMessage: async () => ({ sentCount: 1, messageIds: ["out-1"] }),
          recall: async () => [],
          remember: async () => {},
          summarize: async () => {
            summarizeCalls += 1;
            return {
              ok: true,
              compacted: true,
              status: "compacted",
              messagesCompacted: 3,
              throughSeq: 12,
              factsAdded: 1,
              remainingUncompacted: 0,
              summary: "滚动摘要",
            };
          },
        },
      });
      assert.equal(summarizeCalls, 1);
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
        mcpToolsList: string[];
        mcpSummarizeResult: { content?: Array<{ text: string }> } | null;
      };
      assert.deepEqual(audit.mcpToolsList, [
        "mondchat_unread",
        "mondchat_send",
        "mondchat_recall",
        "mondchat_remember",
        "mondchat_summarize",
      ]);
      assert.match(
        audit.mcpSummarizeResult?.content?.[0]?.text ?? "",
        /"status":"compacted"/,
      );
      assert.equal(
        isAllowedMcpToolPermission({
          toolCall: {
            kind: "other",
            serverName: "mondchat",
            name: "mondchat_summarize",
          },
        }),
        true,
      );
      const agentsMd = fs.readFileSync(
        path.join(workspaceDir, "AGENTS.md"),
        "utf8",
      );
      assert.match(agentsMd, /mondchat_summarize/);
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });

  it("B times out cleanly on unresponsive initialize handshake and kills child process without hanging", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-hs-"));
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-hs-hang",
        name: "Handshake Hang",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: "handshake-hang" },
        handshakeTimeoutMs: 400,
        idleTimeoutMs: 1000,
        totalTimeoutMs: 2000,
      },
    });
    try {
      const started = Date.now();
      await assert.rejects(
        () =>
          adapter.runTurn({
            accountId: "acc1",
            conversationKey: "dm:200",
            workspaceDir: path.join(tmpDir, "ws"),
            context: makeContext("hello"),
            tools: {
              getUnread: async () => ({
                conversationKey: "dm:200",
                conversationType: "dm",
                conversationRef: "200",
                messages: [],
              }),
              sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
            },
          }),
        /initialize handshake timeout/i,
      );
      assert.ok(
        Date.now() - started < 3000,
        "Handshake timeout should settle promptly",
      );
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    }
  });
});
