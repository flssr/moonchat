import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { HarnessProfileConfig, TurnContext } from "@jadekaninchen/core";
import {
  CodexAppServerAdapter,
  CodexHarnessAdapter,
  isAllowedCodexMcpApproval,
  runCodexAppServerProbe,
} from "../index.js";

const MOCK_CODEX_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-codex-app-server.js",
);

function makeContext(text = "hello codex"): TurnContext {
  return {
    accountId: "acc-codex",
    selfDisplayName: "Bunny",
    conversationKey: "dm:777",
    conversationType: "dm",
    conversationRef: "777",
    messages: [
      {
        messageId: "m777",
        conversationId: "c777",
        convSeq: "1",
        senderId: "777",
        clientMessageId: null,
        text,
        sentAt: "2026-12-30T10:00:00Z",
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "777",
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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("Native Codex App-Server transport & guardrails", () => {
  it("enforces read-only sandbox, isolated AGENTS.md, narrow MCP injection, and denies local command/file/patch/rogue-MCP approvals", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-codex-guard-"));
    const workspaceDir = path.join(tmpDir, "ws");
    const auditFile = path.join(tmpDir, "audit.json");
    const sent: Array<{ text: string; replyToMessageId?: string }> = [];

    process.env.MONDCHAT_ACCOUNT_KEY = "NEVER_LEAK_TO_CODEX";
    const profile: HarnessProfileConfig = {
      id: "codex",
      brand: "codex",
      builtin: true,
      name: "Codex",
      command: process.execPath,
      args: [MOCK_CODEX_PATH],
      model: "gpt-5.3-codex",
      effort: "high",
      env: { MOCK_CODEX_MODE: "normal", MOCK_CODEX_AUDIT_FILE: auditFile },
      idleTimeoutMs: 10_000,
      totalTimeoutMs: 20_000,
    };
    const adapter = new CodexAppServerAdapter({ profile });

    try {
      const ctx = makeContext("原生 Codex 测试");
      const result = await adapter.runTurn({
        accountId: "acc-codex",
        conversationKey: "dm:777",
        workspaceDir,
        context: ctx,
        tools: {
          getUnread: async () => ({
            conversationKey: "dm:777",
            conversationType: "dm",
            conversationRef: "777",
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
            sent.push(input);
            return { sentCount: 1, messageIds: ["codex-out-1"] };
          },
        },
      });

      assert.equal(result.sentViaTool, true);
      assert.equal(result.sentCount, 1);
      assert.equal(result.silent, false);
      assert.equal(result.runtimeSessionId, "codex-thread-1");
      assert.equal(sent.length, 1);
      assert.equal(sent[0].text, "Codex收到: 原生 Codex 测试");
      assert.equal(sent[0].replyToMessageId, "m777");

      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as Record<
        string,
        unknown
      >;
      assert.deepEqual(audit.cwdFiles, ["AGENTS.md"]);
      assert.equal(audit.hasSecretEnv, false);
      const threadParams = audit.threadStartParams as Record<string, unknown>;
      assert.equal(threadParams.sandbox, "read-only");
      assert.equal(threadParams.approvalPolicy, "on-request");
      assert.equal(threadParams.model, "gpt-5.3-codex");

      const turnParams = audit.turnStartParams as Record<string, unknown>;
      assert.deepEqual(turnParams.sandboxPolicy, { type: "readOnly" });
      assert.equal(turnParams.effort, "high");

      // All local execution / file / patch / rogue MCP approvals MUST be denied!
      assert.deepEqual(audit.cmdApprovalResult, { decision: "decline" });
      assert.deepEqual(audit.fileApprovalResult, { decision: "decline" });
      assert.deepEqual(audit.patchApprovalResult, { decision: "decline" });
      assert.equal(
        (audit.rogueMcpApprovalResult as Record<string, unknown>).action,
        "cancel",
      );
      // Narrow mondchat MCP approval MUST be accepted!
      assert.equal(
        (audit.mondchatMcpApprovalResult as Record<string, unknown>).action,
        "accept",
      );
      assert.deepEqual(audit.mcpToolsList, [
        "mondchat_unread",
        "mondchat_send",
      ]);

      const client = adapter.getClientForTesting("acc-codex", "dm:777");
      assert.equal(client?.audit.deniedApprovals.length, 4);
      assert.equal(client?.audit.allowedApprovals.length, 1);
    } finally {
      delete process.env.MONDCHAT_ACCOUNT_KEY;
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 100,
      });
    }
  });

  it("kills the entire process tree on idle timeout and never retries", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-codex-hang-"));
    const auditFile = path.join(tmpDir, "audit-hang.json");
    const adapter = new CodexAppServerAdapter({
      profile: {
        id: "codex",
        brand: "codex",
        builtin: true,
        name: "Codex",
        command: process.execPath,
        args: [MOCK_CODEX_PATH],
        env: { MOCK_CODEX_MODE: "hang", MOCK_CODEX_AUDIT_FILE: auditFile },
        idleTimeoutMs: 350,
        totalTimeoutMs: 2_000,
      },
    });

    try {
      await assert.rejects(
        () =>
          adapter.runTurn({
            accountId: "acc-codex",
            conversationKey: "dm:777",
            workspaceDir: path.join(tmpDir, "ws"),
            context: makeContext("hang"),
            tools: {
              getUnread: async () => ({
                conversationKey: "dm:777",
                conversationType: "dm",
                conversationRef: "777",
                messages: [],
              }),
              sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
            },
          }),
        /idle timeout/i,
      );

      await new Promise((r) => setTimeout(r, 250));
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
        grandchildPid?: number;
      };
      assert.ok(audit.grandchildPid && audit.grandchildPid > 0);
      assert.equal(isProcessAlive(audit.grandchildPid), false);
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 100,
      });
    }
  });

  it("exposes mondchat_summarize to Codex sessions and allows it through MCP approval checks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-codex-sum-"));
    const workspaceDir = path.join(tmpDir, "ws");
    const auditFile = path.join(tmpDir, "audit.json");
    let summarizeCalls = 0;
    const adapter = new CodexAppServerAdapter({
      profile: {
        id: "codex",
        brand: "codex",
        builtin: true,
        name: "Codex",
        command: process.execPath,
        args: [MOCK_CODEX_PATH],
        env: { MOCK_CODEX_MODE: "normal", MOCK_CODEX_AUDIT_FILE: auditFile },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });
    try {
      const ctx = makeContext("帮我触发一次摘要");
      await adapter.runTurn({
        accountId: "acc-codex",
        conversationKey: "dm:777",
        workspaceDir,
        context: ctx,
        tools: {
          getUnread: async () => ({
            conversationKey: "dm:777",
            conversationType: "dm",
            conversationRef: "777",
            messages: ctx.messages.map((m) => ({
              messageId: m.messageId,
              convSeq: m.convSeq,
              senderId: m.senderId,
              text: m.text,
              sentAt: m.sentAt,
              replyTo: m.replyTo,
            })),
          }),
          sendMessage: async () => ({ sentCount: 1, messageIds: ["c-out"] }),
          recall: async () => [],
          remember: async () => {},
          summarize: async () => {
            summarizeCalls += 1;
            return {
              ok: true,
              compacted: true,
              status: "compacted",
              messagesCompacted: 2,
              throughSeq: 9,
              factsAdded: 0,
              remainingUncompacted: 0,
              summary: "codex摘要",
            };
          },
        },
      });
      assert.equal(summarizeCalls, 1);
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
        mcpToolsList: string[];
        mcpSummarizeResult: { content?: Array<{ text: string }> } | null;
      };
      assert.ok(audit.mcpToolsList.includes("mondchat_summarize"));
      assert.match(
        audit.mcpSummarizeResult?.content?.[0]?.text ?? "",
        /"status":"compacted"/,
      );
      assert.equal(
        isAllowedCodexMcpApproval("mcpServer/elicitation/request", {
          serverName: "mondchat",
          toolName: "mondchat_summarize",
          _meta: { codex_approval_kind: "mcp_tool_call" },
        }).allowed,
        true,
      );
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 100,
      });
    }
  });

  it("paginates model/list with supportedReasoningEfforts, reads config.toml hints, and classifies account/read", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-codex-probe-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "config.toml"),
        'model = "gpt-5.2-codex-mini"\nmodel_reasoning_effort = "low"\n[projects]\n',
        "utf8",
      );

      const profile: HarnessProfileConfig = {
        id: "codex",
        brand: "codex",
        builtin: true,
        name: "Codex",
        commandOverride: process.execPath,
        argsOverride: [MOCK_CODEX_PATH],
        brandOptions: { codexHome: tmpDir },
      };

      const probe = await runCodexAppServerProbe(profile);
      assert.equal(probe.authStatus, "authenticated");
      assert.equal(probe.authKind, "chatgpt");
      assert.equal(probe.configuredModel, "gpt-5.2-codex-mini");
      assert.equal(probe.configuredEffort, "low");
      // Hidden row excluded, both pages merged.
      assert.deepEqual(
        probe.models.map((m) => m.id),
        ["gpt-5.3-codex", "gpt-5.2-codex-mini"],
      );
      assert.deepEqual(
        probe.models[0].efforts?.map((e) => e.value),
        ["low", "medium", "high", "xhigh"],
      );

      const brand = new CodexHarnessAdapter();
      const discovered = await brand.discoverModels(profile);
      assert.equal(discovered.source, "session");
      assert.equal(discovered.defaultModel, "gpt-5.2-codex-mini");
      assert.equal(discovered.models[0].isDefault, false);
      assert.equal(discovered.models[1].isDefault, true);

      const okTest = await brand.testConnection({
        ...profile,
        model: "gpt-5.3-codex",
      });
      assert.equal(okTest.ok, true);
      assert.equal(okTest.resolvedModel, "gpt-5.3-codex");

      const unauthTest = await brand.testConnection({
        ...profile,
        env: { MOCK_CODEX_AUTH: "notSignedIn" },
      });
      assert.equal(unauthTest.ok, false);
      assert.equal(unauthTest.error?.code, "harness_auth_required");
      assert.equal(unauthTest.error?.remediation?.loginCommand, "codex login");

      const badModelTest = await brand.testConnection({
        ...profile,
        model: "nonexistent-model",
      });
      assert.equal(badModelTest.ok, false);
      assert.equal(badModelTest.error?.code, "harness_model_unavailable");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("strictly gates Codex MCP approval helper against non-mondchat servers and tools", () => {
    assert.equal(
      isAllowedCodexMcpApproval("item/commandExecution/requestApproval", {
        serverName: "mondchat",
        toolName: "mondchat_send",
      }).allowed,
      false,
    );
    assert.equal(
      isAllowedCodexMcpApproval("mcpServer/elicitation/request", {
        serverName: "other-mcp",
        toolName: "mondchat_send",
        _meta: { codex_approval_kind: "mcp_tool_call" },
      }).allowed,
      false,
    );
    assert.equal(
      isAllowedCodexMcpApproval("mcpServer/elicitation/request", {
        serverName: "mondchat",
        toolName: "exec_shell",
        _meta: { codex_approval_kind: "mcp_tool_call" },
      }).allowed,
      false,
    );
    assert.equal(
      isAllowedCodexMcpApproval("item/mcpToolCall/requestApproval", {
        serverName: "mondchat",
        toolName: "mondchat_unread",
      }).allowed,
      true,
    );
    // Missing toolName MUST be rejected even when serverName is mondchat.
    assert.equal(
      isAllowedCodexMcpApproval("item/mcpToolCall/requestApproval", {
        serverName: "mondchat",
      }).allowed,
      false,
    );
    assert.equal(
      isAllowedCodexMcpApproval("mcpServer/elicitation/request", {
        serverName: "mondchat",
        _meta: { codex_approval_kind: "mcp_tool_call" },
      }).allowed,
      false,
    );
    // Unknown or missing codex_approval_kind MUST be explicitly rejected on elicitation.
    assert.equal(
      isAllowedCodexMcpApproval("mcpServer/elicitation/request", {
        serverName: "mondchat",
        toolName: "mondchat_send",
        _meta: { codex_approval_kind: "other" },
      }).allowed,
      false,
    );
    assert.equal(
      isAllowedCodexMcpApproval("mcpServer/elicitation/request", {
        serverName: "mondchat",
        toolName: "mondchat_send",
      }).allowed,
      false,
    );
    // Valid elicitation with explicit mcp_tool_call kind and whitelisted tool is accepted.
    assert.equal(
      isAllowedCodexMcpApproval("mcpServer/elicitation/request", {
        serverName: "mondchat",
        toolName: "mondchat_send",
        _meta: { codex_approval_kind: "mcp_tool_call" },
      }).allowed,
      true,
    );
  });
});
