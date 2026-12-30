import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TurnContext } from "@jadekaninchen/core";
import { AcpAgentAdapter, resolveSpawnSpec } from "../index.js";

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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function writeShim(dir: string, name: string, body: string): string {
  const shimPath = path.join(dir, name);
  fs.writeFileSync(shimPath, body, "utf8");
  return shimPath;
}

async function removeTempDir(dir: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (
        attempt >= 30 ||
        !code ||
        !["EBUSY", "EPERM", "ENOTEMPTY"].includes(code)
      )
        throw err;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

describe("Windows .cmd ACP preset shims", {
  skip: process.platform !== "win32",
}, () => {
  it("launches a bare command found on PATH and an explicit .cmd path without leaking secrets", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-shim-"));
    const shimPath = writeShim(
      tmpDir,
      "jk-mock-acp.cmd",
      `@echo off\r\n"${process.execPath}" "${MOCK_AGENT_PATH}" %*\r\n`,
    );
    const originalPath = process.env.PATH ?? "";
    process.env.PATH = `${tmpDir};${originalPath}`;
    process.env.MONDCHAT_ACCOUNT_KEY = "SHOULD_NEVER_LEAK_TO_SHIM";

    try {
      for (const [index, command] of ["jk-mock-acp", shimPath].entries()) {
        const auditFile = path.join(tmpDir, `audit-${index}.json`);
        const sentMessages: Array<{ text: string }> = [];
        const adapter = new AcpAgentAdapter({
          preset: {
            id: `mock-acp-shim-${index}`,
            name: "Mock ACP Shim",
            brand: "custom",
            builtin: false,
            command,
            args: ["--acp"],
            env: { MOCK_ACP_MODE: "normal", MOCK_ACP_AUDIT_FILE: auditFile },
            idleTimeoutMs: 10_000,
            totalTimeoutMs: 20_000,
          },
        });
        try {
          const ctx = makeContext("经由 cmd 垫片");
          const result = await adapter.runTurn({
            accountId: "acc1",
            conversationKey: "dm:200",
            workspaceDir: path.join(tmpDir, `ws-${index}`),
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
          assert.equal(sentMessages.length, 1);
          assert.equal(sentMessages[0].text, "ACP收到: 经由 cmd 垫片");
          const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
            hasSecretEnv?: boolean;
          };
          assert.equal(audit.hasSecretEnv, false);
        } finally {
          await adapter.shutdown();
        }
      }
    } finally {
      process.env.PATH = originalPath;
      delete process.env.MONDCHAT_ACCOUNT_KEY;
      await removeTempDir(tmpDir);
    }
  });

  it("preserves argument quoting through a .cmd shim", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-shim-args-"));
    const dumpScript = path.join(tmpDir, "dump-args.mjs");
    fs.writeFileSync(
      dumpScript,
      'import fs from "node:fs"; fs.writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)), "utf8");\n',
      "utf8",
    );
    writeShim(
      tmpDir,
      "jk-dump-args.cmd",
      `@echo off\r\n"${process.execPath}" "${dumpScript}" %*\r\n`,
    );
    const outFile = path.join(tmpDir, "args.json");
    const payload = [
      "hello world",
      "a&b",
      "100%",
      'quote"inside',
      "C:\\path with spaces\\",
    ];

    try {
      const spec = resolveSpawnSpec("jk-dump-args", [outFile, ...payload], {
        cwd: tmpDir,
        env: { ...process.env, PATH: `${tmpDir};${process.env.PATH ?? ""}` },
      });
      await new Promise<void>((resolve, reject) => {
        const child = spawn(spec.command, spec.args, {
          cwd: tmpDir,
          env: process.env,
          windowsHide: true,
          windowsVerbatimArguments: spec.windowsVerbatimArguments,
        });
        let stderr = "";
        child.stderr?.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.once("error", reject);
        child.once("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`shim exited with code=${code}: ${stderr}`));
        });
      });
      assert.deepEqual(JSON.parse(fs.readFileSync(outFile, "utf8")), payload);
    } finally {
      await removeTempDir(tmpDir);
    }
  });

  it("kills the entire process tree when a .cmd-shimmed ACP process times out", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-shim-hang-"));
    writeShim(
      tmpDir,
      "jk-mock-acp-hang.cmd",
      `@echo off\r\n"${process.execPath}" "${MOCK_AGENT_PATH}" %*\r\n`,
    );
    const originalPath = process.env.PATH ?? "";
    process.env.PATH = `${tmpDir};${originalPath}`;
    const auditFile = path.join(tmpDir, "audit-hang.json");
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-shim-hang",
        name: "Mock ACP Shim Hang",
        brand: "custom",
        builtin: false,
        command: "jk-mock-acp-hang",
        args: ["--acp"],
        env: { MOCK_ACP_MODE: "hang", MOCK_ACP_AUDIT_FILE: auditFile },
        idleTimeoutMs: 400,
        totalTimeoutMs: 2000,
      },
    });

    try {
      await assert.rejects(
        () =>
          adapter.runTurn({
            accountId: "acc1",
            conversationKey: "dm:200",
            workspaceDir: path.join(tmpDir, "ws"),
            context: makeContext("hang test"),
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
      await new Promise((r) => setTimeout(r, 300));
      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
        grandchildPid?: number;
      };
      assert.ok(
        audit.grandchildPid && audit.grandchildPid > 0,
        "Expected grandchild PID",
      );
      assert.equal(isProcessAlive(audit.grandchildPid), false);
    } finally {
      process.env.PATH = originalPath;
      await adapter.shutdown();
      await removeTempDir(tmpDir);
    }
  });
});
