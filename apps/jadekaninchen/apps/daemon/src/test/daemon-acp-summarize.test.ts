import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChatMessage, HarnessProfileConfig } from "@jadekaninchen/core";
import { JadekaninchenDaemon } from "../daemon.js";
import { MockMondChatServer } from "./mock-mondchat.js";

const MOCK_ACP_AGENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/runtime-acp/dist/test/mock-acp-agent.js",
);
const MOCK_CODEX_APP_SERVER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/runtime-acp/dist/test/mock-codex-app-server.js",
);

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function makeMsg(
  seq: number,
  convRef: string,
  senderId = "100000099",
  text = "聊天记录",
): ChatMessage {
  return {
    messageId: `m_${convRef}_${seq}`,
    conversationId: `conv_dm_${convRef}`,
    convSeq: String(seq),
    senderId,
    clientMessageId: null,
    text: `${text} 第${seq}条`,
    sentAt: new Date(Date.now() - (1000 - seq) * 1000).toISOString(),
    unreadDelta: 1,
    conversationType: "dm",
    conversationRef: convRef,
    replyTo: null,
  };
}

function summaryJson(summary: string, fact: string): string {
  return JSON.stringify({
    summary,
    facts: [{ text: fact, importance: 0.8 }],
    reminders: [],
  });
}

describe("Real daemon wiring: ACP background summarize end to end", () => {
  it("chat mondchat_summarize and HTTP summarize write summary.md/MEMORY.md via real ACP background channel", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-e2e-sum-"));
    const mockServer = new MockMondChatServer();
    const { apiBase } = await mockServer.start();
    const acpAudit = path.join(tmpHome, "acp-bg-audit.json");
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
    });
    const control = await daemon.start();
    try {
      daemon.store.upsertPreset({
        id: "mock-acp-bg",
        name: "Mock ACP BG",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_ACP_AGENT],
        env: {
          MOCK_ACP_MODE: "normal",
          MOCK_ACP_AUDIT_FILE: acpAudit,
          MOCK_ACP_REPLY_TEXT: "已触发摘要",
          MOCK_ACP_BG_TEXT: summaryJson("聊天触发摘要内容", "对方喜欢喝酸奶"),
        },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      });
      daemon.store.addAccount({
        id: "acc1",
        label: "Summary Bunny",
        apiBase,
        presetId: "mock-acp-bg",
        accountKey: mockServer.validAccountKey,
        debounceMs: 80,
        chunkPauseMs: 5,
      });
      await daemon.accountManager.startAccount("acc1");
      await waitFor(
        () =>
          daemon.accountManager.getAccountStatus("acc1")?.syncState === "LIVE",
      );

      mockServer.injectIncomingMessage({
        type: "dm",
        ref: "100000099",
        senderId: "100000099",
        text: "帮我触发一次摘要",
      });
      await waitFor(
        () =>
          mockServer.sentByAgent.length >= 1 &&
          daemon
            .companion!.memory.readEditableFiles("acc1", "dm:100000099")
            .summaryMd.includes("聊天触发摘要内容"),
        15_000,
      );
      assert.equal(mockServer.sentByAgent[0].text, "已触发摘要");
      const chatFiles = daemon.companion!.memory.readEditableFiles(
        "acc1",
        "dm:100000099",
      );
      assert.match(chatFiles.summaryMd, /throughSeq: 1/);
      assert.match(chatFiles.memoryMd, /对方喜欢喝酸奶/);

      // HTTP route writes summary.md through the same real background provider.
      for (let i = 1; i <= 4; i += 1) {
        daemon.companion!.memory.appendInbound(
          "acc1",
          "dm:http1",
          makeMsg(i, "http1"),
        );
      }
      const res = await fetch(
        `${control.url}/api/accounts/acc1/memory/dm:http1/summarize`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-jk-token": control.token,
          },
          body: JSON.stringify({ force: true }),
        },
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        ok: boolean;
        result: { status: string; throughSeq: number };
        files: { summaryMd: string };
      };
      assert.equal(body.ok, true);
      assert.equal(body.result.status, "compacted");
      assert.equal(body.result.throughSeq, 4);
      assert.match(body.files.summaryMd, /聊天触发摘要内容/);
      const summaryPath = path.join(
        tmpHome,
        "accounts",
        "acc1",
        "memory",
        "conversations",
        "dm_http1",
        "summary.md",
      );
      assert.equal(fs.existsSync(summaryPath), true);
    } finally {
      await daemon.stop();
      await mockServer.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("auto-compacts at threshold through real ACP background and rolls summaries over", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-e2e-auto-"));
    const acpAudit = path.join(tmpHome, "acp-auto-audit.json");
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
    });
    await daemon.start();
    try {
      const preset: HarnessProfileConfig = {
        id: "mock-acp-auto",
        name: "Mock ACP Auto",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_ACP_AGENT],
        env: {
          MOCK_ACP_MODE: "normal",
          MOCK_ACP_AUDIT_FILE: acpAudit,
          MOCK_ACP_BG_TEXT: summaryJson("第一次摘要背景内容", "第一次事实"),
        },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      };
      daemon.store.upsertPreset(preset);
      daemon.store.addAccount({
        id: "acc-auto",
        label: "Auto Bunny",
        apiBase: "http://127.0.0.1:9",
        presetId: "mock-acp-auto",
        accountKey: "key-auto",
      });
      const companion = daemon.companion!;
      for (let i = 1; i <= 55; i += 1) {
        companion.memory.appendInbound(
          "acc-auto",
          "dm:auto1",
          makeMsg(i, "auto1"),
        );
      }
      // Auto trigger fires through recordInbound at raw count 56 (eligible 44 >= threshold 40).
      await companion.recordInbound(
        "acc-auto",
        "dm:auto1",
        makeMsg(56, "auto1"),
      );
      await waitFor(
        () =>
          companion.memory
            .readEditableFiles("acc-auto", "dm:auto1")
            .summaryMd.includes("第一次摘要背景内容"),
        15_000,
      );
      const firstFiles = companion.memory.readEditableFiles(
        "acc-auto",
        "dm:auto1",
      );
      assert.match(firstFiles.summaryMd, /throughSeq: 44/);
      assert.equal(firstFiles.summaryMd.includes("| Recent:"), false);

      daemon.store.upsertPreset({
        ...preset,
        env: {
          ...preset.env,
          MOCK_ACP_BG_TEXT: summaryJson(
            "第二次摘要：保留第一次摘要背景内容并补充周末安排",
            "第二次事实",
          ),
        },
      });
      for (let i = 57; i <= 100; i += 1) {
        companion.memory.appendInbound(
          "acc-auto",
          "dm:auto1",
          makeMsg(i, "auto1"),
        );
      }
      await companion.recordInbound(
        "acc-auto",
        "dm:auto1",
        makeMsg(101, "auto1"),
      );
      await waitFor(
        () =>
          companion.memory
            .readEditableFiles("acc-auto", "dm:auto1")
            .summaryMd.includes(
              "第二次摘要：保留第一次摘要背景内容并补充周末安排",
            ),
        15_000,
      );
      const secondFiles = companion.memory.readEditableFiles(
        "acc-auto",
        "dm:auto1",
      );
      assert.match(secondFiles.summaryMd, /throughSeq: 89/);
      assert.equal(secondFiles.summaryMd.includes("| Recent:"), false);
      const audit = JSON.parse(fs.readFileSync(acpAudit, "utf8")) as {
        promptTexts: string[];
        sessionNewParams: { mcpServers?: unknown[] };
      };
      assert.deepEqual(audit.sessionNewParams.mcpServers, []);
      assert.match(audit.promptTexts[0], /第一次摘要背景内容/);
      assert.match(audit.promptTexts[0], /<previous_summary data-only="true">/);
    } finally {
      await daemon.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("hot-switches to Codex app-server background channel and keeps summary intact on parse failure", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-e2e-codexbg-"));
    const codexAudit = path.join(tmpHome, "codex-audit.json");
    const acpAudit = path.join(tmpHome, "acp-audit.json");
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
    });
    await daemon.start();
    try {
      daemon.store.upsertPreset({
        id: "mock-acp-bg2",
        name: "Mock ACP 2",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_ACP_AGENT],
        env: {
          MOCK_ACP_MODE: "normal",
          MOCK_ACP_AUDIT_FILE: acpAudit,
          MOCK_ACP_BG_TEXT: summaryJson("ACP后台摘要", "ACP事实"),
        },
      });
      const codexPreset: HarnessProfileConfig = {
        id: "mock-codex-bg",
        name: "Mock Codex BG",
        brand: "codex",
        builtin: false,
        command: process.execPath,
        args: [MOCK_CODEX_APP_SERVER],
        env: {
          MOCK_CODEX_AUDIT_FILE: codexAudit,
          MOCK_CODEX_BG_TEXT: summaryJson("Codex后台摘要", "Codex事实"),
        },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      };
      daemon.store.upsertPreset(codexPreset);
      daemon.store.addAccount({
        id: "acc-codex",
        label: "Codex Bunny",
        apiBase: "http://127.0.0.1:9",
        presetId: "mock-acp-bg2",
        accountKey: "key-codex",
      });
      const companion = daemon.companion!;
      for (let i = 1; i <= 5; i += 1) {
        companion.memory.appendInbound(
          "acc-codex",
          "dm:codex",
          makeMsg(i, "codex"),
        );
      }
      const first = await companion.summarize("acc-codex", "dm:codex", {
        force: true,
      });
      assert.equal(first.status, "compacted");
      assert.match(first.summary ?? "", /ACP后台摘要/);

      // Hot-switch the account profile to native Codex app-server.
      daemon.store.updateAccount("acc-codex", { presetId: "mock-codex-bg" });
      for (let i = 6; i <= 7; i += 1) {
        companion.memory.appendInbound(
          "acc-codex",
          "dm:codex",
          makeMsg(i, "codex"),
        );
      }
      const switched = await companion.summarize("acc-codex", "dm:codex", {
        force: true,
      });
      assert.equal(switched.status, "compacted");
      assert.equal(switched.throughSeq, 7);
      assert.match(switched.summary ?? "", /Codex后台摘要/);
      const audit = JSON.parse(fs.readFileSync(codexAudit, "utf8")) as {
        threadStartParams: Record<string, unknown>;
      };
      assert.equal(audit.threadStartParams.ephemeral, true);
      assert.equal(audit.threadStartParams.sandbox, "read-only");
      const config = audit.threadStartParams.config as
        | Record<string, unknown>
        | undefined;
      assert.equal(config?.["mcp_servers.mondchat.command"], undefined);

      // Parse failure must not overwrite summary.md or advance throughSeq.
      daemon.store.upsertPreset({
        ...codexPreset,
        env: { ...codexPreset.env, MOCK_CODEX_BG_TEXT: "not valid json" },
      });
      for (let i = 8; i <= 9; i += 1) {
        companion.memory.appendInbound(
          "acc-codex",
          "dm:codex",
          makeMsg(i, "codex"),
        );
      }
      const beforeFailure = companion.memory.readEditableFiles(
        "acc-codex",
        "dm:codex",
      );
      const failed = await companion.summarize("acc-codex", "dm:codex", {
        force: true,
      });
      assert.equal(failed.status, "failed_parse");
      assert.equal(failed.compacted, false);
      assert.equal(failed.throughSeq, 7);
      const afterFailure = companion.memory.readEditableFiles(
        "acc-codex",
        "dm:codex",
      );
      assert.equal(afterFailure.summaryMd, beforeFailure.summaryMd);
      assert.match(afterFailure.summaryMd, /Codex后台摘要/);
      assert.match(afterFailure.summaryMd, /throughSeq: 7/);
    } finally {
      await daemon.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});
