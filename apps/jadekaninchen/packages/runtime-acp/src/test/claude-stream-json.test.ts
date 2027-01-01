import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  buildDefaultHarnessProfile,
  type HarnessProfileConfig,
  type RuntimeToolHandlers,
  type TurnContext,
} from "@jadekaninchen/core";
import {
  ClaudeHarnessAdapter,
  ClaudeStreamJsonAdapter,
  resolveCommandPath,
} from "../index.js";

const MOCK_CLI = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-claude-cli.js",
);

function makeContext(): TurnContext {
  return {
    accountId: "acc",
    selfDisplayName: "Bunny",
    conversationKey: "dm:777",
    conversationType: "dm",
    conversationRef: "777",
    messages: [
      {
        messageId: "m1",
        conversationId: "c1",
        convSeq: "1",
        senderId: "777",
        clientMessageId: null,
        text: "你好",
        sentAt: "2026-12-31T10:00:00Z",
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

interface MockAudit {
  args: string[];
  env: Record<string, string | undefined>;
  turns: number;
  prompt: string;
  pid: number;
  systemPrompt: string;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function withRuntime(
  mode: string,
  patch: Partial<HarnessProfileConfig>,
  run: (io: {
    turn: (
      context?: Partial<TurnContext>,
      tools?: Partial<RuntimeToolHandlers>,
    ) => ReturnType<ClaudeStreamJsonAdapter["runTurn"]>;
    audit: () => MockAudit;
    sent: string[];
    adapter: ClaudeStreamJsonAdapter;
  }) => Promise<void>,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-claude-"));
  const auditFile = path.join(dir, "audit.json");
  const sent: string[] = [];
  const adapter = new ClaudeStreamJsonAdapter({
    profile: {
      ...buildDefaultHarnessProfile("claude"),
      command: process.execPath,
      args: [MOCK_CLI, "-p"],
      env: { MOCK_CLAUDE_MODE: mode, MOCK_CLAUDE_AUDIT_FILE: auditFile },
      ...patch,
    },
  });
  try {
    await run({
      sent,
      adapter,
      audit: () => JSON.parse(fs.readFileSync(auditFile, "utf8")),
      turn: (context, tools) =>
        adapter.runTurn({
          accountId: "acc",
          conversationKey: "dm:777",
          workspaceDir: path.join(dir, "ws"),
          context: { ...makeContext(), ...context },
          tools: {
            getUnread: async () => ({
              conversationKey: "dm:777",
              conversationType: "dm",
              conversationRef: "777",
              messages: [],
            }),
            sendMessage: async ({ text }) => {
              sent.push(text);
              return { sentCount: 1, messageIds: ["out"] };
            },
            ...tools,
          },
        }),
    });
  } finally {
    await adapter.shutdown();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

describe("Claude stream-json transport", () => {
  it("sends through the narrow MCP server without built-in tools or leaked secrets, and keeps one process per conversation", async () => {
    process.env.MONDCHAT_ACCOUNT_KEY = "NEVER_LEAK";
    try {
      await withRuntime(
        "normal",
        { model: "haiku", effort: "low" },
        async ({ turn, audit, sent }) => {
          const result = await turn();
          assert.equal(result.sentViaTool, true);
          assert.equal(result.runtimeSessionId, "claude-session-1");
          const first = audit();
          await turn();
          const second = audit();
          assert.deepEqual(sent, ["收到第1条", "收到第2条"]);
          assert.equal(second.pid, first.pid);

          const { args } = first;
          assert.ok(args.includes("--tools="));
          assert.ok(args.includes("--strict-mcp-config"));
          assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
          assert.equal(args[args.indexOf("--model") + 1], "haiku");
          assert.equal(args[args.indexOf("--effort") + 1], "low");
          assert.equal(first.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, "1");
          assert.equal(first.env.MONDCHAT_ACCOUNT_KEY, undefined);
          assert.ok(!args.join(" ").includes(first.env.JK_BRIDGE_TOKEN!));
          assert.match(first.systemPrompt, /mondchat_send/);
        },
      );
    } finally {
      delete process.env.MONDCHAT_ACCOUNT_KEY;
    }
  });

  it("reminds once when a reply was written but not sent", async () => {
    await withRuntime("unsent", {}, async ({ turn, audit, sent }) => {
      assert.equal((await turn()).sentCount, 1);
      assert.deepEqual(sent, ["收到第2条"]);
      assert.match(audit().prompt, /NOT delivered/);
    });
  });

  it("interrupts a turn at the send limit and keeps the session usable", async () => {
    await withRuntime("flood", {}, async ({ turn, sent }) => {
      assert.equal((await turn()).sentCount, 3);
      assert.equal((await turn()).sentCount, 1);
      assert.deepEqual(sent, ["刷屏", "刷屏", "刷屏", "收到第2条"]);
    });
  });

  it("reports a missing sign-in as an auth error", async () => {
    await withRuntime("auth-error", {}, async ({ turn }) => {
      await assert.rejects(turn(), (err: Error) => {
        const human = new ClaudeHarnessAdapter().classifyError(err.message);
        assert.equal(human?.code, "harness_auth_required");
        return true;
      });
    });
  });

  it("kills a silent process at the idle timeout without retrying", async () => {
    await withRuntime(
      "hang",
      { idleTimeoutMs: 400 },
      async ({ turn, audit, adapter }) => {
        await assert.rejects(turn(), /idle timeout/);
        assert.equal(audit().turns, 1);
        assert.equal(adapter.getSessionId("acc", "dm:777"), null);
        const { pid } = audit();
        for (let i = 0; i < 50 && isAlive(pid); i += 1) await delay(20);
        assert.equal(isAlive(pid), false);
      },
    );
  });
});

describe("Claude and calls", () => {
  const calls = { ready: true, mayRing: true, last: null };

  it("knows about calls and may ring only where it is allowed", async () => {
    await withRuntime("normal", {}, async ({ turn, audit }) => {
      await turn({ calls });
      const allowed = audit();
      assert.match(allowed.systemPrompt, /## Video Calls[^]*mondchat_call/);
      assert.equal(allowed.env.JK_ENABLE_CALL_TOOL, "1");
      const tools = allowed.args[allowed.args.indexOf("--allowedTools") + 1];
      assert.ok(tools.split(",").includes("mcp__mondchat__mondchat_call"));

      await turn({ calls: { ...calls, last: "today" } });
      assert.equal(audit().pid, allowed.pid, "a new call keeps the session");
      await turn({ calls: { ...calls, mayRing: false } });
      assert.notEqual(audit().pid, allowed.pid);
      assert.equal(audit().env.JK_ENABLE_CALL_TOOL, undefined);
      assert.match(audit().systemPrompt, /cannot ring them yourself/);
    });
  });

  it("hears in a running session about a call since the last message", async () => {
    await withRuntime("normal", {}, async ({ turn, audit }) => {
      await turn({ calls });
      await turn({
        calls,
        callNews: ["[视频通话 2027-01-01 10:00，1分钟] 面试"],
      });
      assert.match(audit().prompt, /Video calls with this person[^]*面试/);
    });
  });
});

describe("Claude memory integration", () => {
  it("repeats the memory block in a running session only after it changed", async () => {
    await withRuntime("normal", {}, async ({ turn, audit }) => {
      await turn({ memorySummary: "旧摘要" });
      await turn({ memorySummary: "旧摘要" });
      assert.doesNotMatch(audit().prompt, /memory_refresh/);
      await turn({ memorySummary: "新摘要" });
      assert.match(audit().prompt, /<memory_refresh[^]*新摘要/);
    });
  });

  it("does not count a long summary tool call as idle time", async () => {
    let summaries = 0;
    await withRuntime("slow-tool", { idleTimeoutMs: 700 }, async ({ turn }) => {
      const result = await turn(undefined, {
        summarize: async () => {
          await delay(1500);
          summaries += 1;
          return { status: "success" } as never;
        },
      });
      assert.equal(result.sentCount, 1);
      assert.equal(summaries, 1);
    });
  });

  const complete = (mode: string, auditFile: string, extra = {}) =>
    new ClaudeHarnessAdapter().runBackgroundCompletion({
      profile: {
        ...buildDefaultHarnessProfile("claude"),
        command: process.execPath,
        args: [MOCK_CLI, "-p"],
        env: { MOCK_CLAUDE_MODE: mode, MOCK_CLAUDE_AUDIT_FILE: auditFile },
      },
      messages: [
        { role: "system", content: "只写摘要" },
        { role: "user", content: "聊天记录" },
      ],
      ...extra,
    });

  it("summarizes in the background without any MCP server and cleans up", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-claude-bg-"));
    const auditFile = path.join(dir, "audit.json");
    const readAudit = (): MockAudit =>
      JSON.parse(fs.readFileSync(auditFile, "utf8"));
    try {
      const result = await complete("normal", auditFile);
      assert.equal(result.text, "摘要：聊天记录");
      assert.deepEqual(result.usage, {
        promptTokens: 12,
        completionTokens: 3,
      });
      const { args, systemPrompt } = readAudit();
      assert.equal(systemPrompt, "只写摘要");
      assert.ok(args.includes("--tools="));
      assert.ok(args.includes("--strict-mcp-config"));
      assert.ok(!args.includes("--mcp-config"));
      const promptFile = args[args.indexOf("--system-prompt-file") + 1];
      assert.equal(fs.existsSync(path.dirname(promptFile)), false);

      await assert.rejects(complete("auth-error", auditFile), /Not logged in/);
      await assert.rejects(
        complete("hang", auditFile, { idleTimeoutMs: 400 }),
        /idle timeout/,
      );
      const abort = new AbortController();
      setTimeout(() => abort.abort(), 300);
      await assert.rejects(
        complete("hang", auditFile, { signal: abort.signal }),
        /aborted/,
      );
      const { pid } = readAudit();
      for (let i = 0; i < 50 && isAlive(pid); i += 1) await delay(20);
      assert.equal(isAlive(pid), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("Claude harness adapter", () => {
  const adapter = new ClaudeHarnessAdapter();
  const profile = {
    ...buildDefaultHarnessProfile("claude"),
    command: process.execPath,
    args: [MOCK_CLI, "-p"],
  };

  it("lists models from the handshake and marks the default alias", async () => {
    const found = await adapter.discoverModels(profile);
    assert.equal(found.warning, undefined);
    assert.equal(found.defaultModel, "opus");
    assert.deepEqual(
      found.models.map((m) => [m.id, m.efforts?.length ?? 0]),
      [
        ["opus", 2],
        ["haiku", 0],
      ],
    );
  });

  it("reads version and sign-in state, and fails the test while signed out", {
    skip: process.platform === "win32",
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-claude-bin-"));
    const bin = path.join(dir, "claude");
    fs.writeFileSync(
      bin,
      `#!/bin/sh\nexec "${process.execPath}" "${MOCK_CLI}" "$@"\n`,
      { mode: 0o755 },
    );
    try {
      const base = buildDefaultHarnessProfile("claude");
      const signedIn = { ...base, command: bin };
      const signedOut = {
        ...signedIn,
        env: { MOCK_CLAUDE_MODE: "auth-error" },
      };
      const ready = await adapter.probe(signedIn);
      assert.equal(ready.availability, "ready");
      assert.equal(ready.version, "2.1.358");
      assert.equal((await adapter.testConnection(signedIn)).ok, true);

      const missing = await adapter.probe(signedOut);
      assert.equal(missing.availability, "needs_auth");
      assert.equal(
        missing.remediation?.loginCommand,
        "claude auth login --console",
      );
      const test = await adapter.testConnection(signedOut);
      assert.equal(test.error?.code, "harness_auth_required");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds the native Windows install outside PATH", (t) => {
    const target = "C:\\Users\\me\\.local\\bin\\claude.exe";
    t.mock.method(fs, "statSync", (file: fs.PathLike) => ({
      isFile: () => file === target,
    }));
    const found = resolveCommandPath("claude", {
      platform: "win32",
      env: { USERPROFILE: "C:\\Users\\me" },
    });
    assert.deepEqual(found, { path: target, source: "probe" });
  });

  it("classifies usage limits, models, old versions and unknown failures", () => {
    const code = (raw: string) => adapter.classifyError(raw)?.code;
    assert.equal(
      code("Claude turn failed: x (rate_limit)"),
      "harness_quota_or_rate_limit",
    );
    assert.equal(
      code("Claude turn failed: x (model_not_found)"),
      "harness_model_unavailable",
    );
    assert.equal(
      code("Claude process exited unexpectedly: error: unknown option"),
      "harness_outdated",
    );
    assert.equal(code("Claude turn failed: overloaded"), "harness_failed");
    assert.equal(code("dispatch ws closed"), undefined);
  });
});
