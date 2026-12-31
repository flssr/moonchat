import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PRESETS,
  type HarnessBrand,
  type HarnessProfileConfig,
} from "@jadekaninchen/core";
import {
  BackgroundLlmCoordinator,
  createAccountBackgroundLlm,
  runDisposableAcpCompletion,
  runDisposableCodexCompletion,
} from "../index.js";
import type {
  BackgroundCompletionParams,
  BackgroundCompletionResult,
  HarnessBrandAdapter,
} from "../index.js";
import { HarnessRegistry } from "../registry.js";

const MOCK_ACP_AGENT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-acp-agent.js",
);
const MOCK_CODEX_APP_SERVER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-codex-app-server.js",
);

function acpProfile(
  brand: HarnessBrand,
  env: Record<string, string>,
): HarnessProfileConfig {
  return {
    id: `bg-${brand}`,
    brand,
    builtin: false,
    name: `BG ${brand}`,
    command: process.execPath,
    args: [MOCK_ACP_AGENT],
    env,
    handshakeTimeoutMs: 10_000,
    idleTimeoutMs: 10_000,
    totalTimeoutMs: 20_000,
  };
}

function makeWorkspace(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string): void {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
}

function readAudit(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("Background ACP completion (tool-free ephemeral session)", () => {
  it("runs isolated with zero MCP servers, rejects fs/terminal/permissions, and filters thought chunks", async () => {
    const tmpDir = makeWorkspace("jk-bg-acp-test-");
    const auditFile = path.join(tmpDir, "audit.json");
    try {
      const result = await runDisposableAcpCompletion({
        profile: acpProfile("custom", {
          MOCK_ACP_MODE: "normal",
          MOCK_ACP_AUDIT_FILE: auditFile,
          MOCK_ACP_BG_TEXT: "background result text",
        }),
        messages: [
          { role: "system", content: "SYSTEM_BG_RULES" },
          { role: "user", content: "summarize this conversation" },
        ],
      });
      assert.equal(result.text, "background result text");
      assert.equal(result.text.includes("TOOL_SHOULD_NOT_LEAK"), false);
      assert.equal(result.text.includes("USER_SHOULD_NOT_LEAK"), false);
      const audit = readAudit(auditFile);
      assert.deepEqual(audit.initializeCaps, {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      });
      const sessionNew = audit.sessionNewParams as Record<string, unknown>;
      assert.deepEqual(sessionNew.mcpServers, []);
      assert.equal(
        String(sessionNew.cwd).replace(/\\/g, "/").includes("jk-bg-acp-"),
        true,
      );
      assert.equal(
        (audit.backgroundFsReadError as Record<string, unknown>).code,
        -32003,
      );
      assert.equal(
        (audit.backgroundTerminalCreateError as Record<string, unknown>).code,
        -32003,
      );
      assert.deepEqual(audit.backgroundPermissionOutcome, {
        outcome: { outcome: "selected", optionId: "reject-1" },
      });
      const prompts = audit.promptTexts as string[];
      assert.match(prompts[0], /SYSTEM_BG_RULES/);
      assert.match(prompts[0], /summarize this conversation/);
      assert.deepEqual(audit.cwdFiles, ["AGENTS.md"]);
      assert.equal(fs.existsSync(String(sessionNew.cwd)), false);
    } finally {
      cleanupDir(tmpDir);
    }
  });

  it("kills process tree and removes temp directory on timeout and AbortSignal", async () => {
    const tmpDir = makeWorkspace("jk-bg-acp-hang-");
    const auditFile = path.join(tmpDir, "audit-hang.json");
    const abortAudit = path.join(tmpDir, "audit-abort.json");
    try {
      await assert.rejects(
        () =>
          runDisposableAcpCompletion({
            profile: acpProfile("custom", {
              MOCK_ACP_MODE: "hang",
              MOCK_ACP_AUDIT_FILE: auditFile,
            }),
            messages: [{ role: "user", content: "hang" }],
            timeoutMs: 20_000,
            idleTimeoutMs: 1_500,
          }),
        /timeout/i,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      const audit = readAudit(auditFile);
      const cwd = String(audit.cwd);
      assert.equal(
        Boolean(
          audit.grandchildPid && isProcessAlive(Number(audit.grandchildPid)),
        ),
        false,
      );
      assert.equal(typeof audit.grandchildPid, "number");
      assert.equal(fs.existsSync(cwd), false);

      const controller = new AbortController();
      const promise = runDisposableAcpCompletion({
        profile: acpProfile("custom", {
          MOCK_ACP_MODE: "hang",
          MOCK_ACP_AUDIT_FILE: abortAudit,
        }),
        messages: [{ role: "user", content: "abort" }],
        signal: controller.signal,
        timeoutMs: 10_000,
        idleTimeoutMs: 10_000,
      });
      setTimeout(() => controller.abort(), 150);
      await assert.rejects(() => promise, /aborted/i);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const abortData = readAudit(abortAudit);
      assert.equal(
        Boolean(
          abortData.grandchildPid &&
            isProcessAlive(Number(abortData.grandchildPid)),
        ),
        false,
      );
      assert.equal(fs.existsSync(String(abortData.cwd)), false);
    } finally {
      cleanupDir(tmpDir);
    }
  });

  it("aborts or times out during ACP handshake promptly and cleans temp directories", async () => {
    let abortTempDir = "";
    const controller = new AbortController();
    const abortStart = Date.now();
    const abortPromise = runDisposableAcpCompletion({
      profile: {
        ...acpProfile("custom", { MOCK_ACP_MODE: "handshake-hang" }),
        handshakeTimeoutMs: 30_000,
      },
      messages: [{ role: "user", content: "handshake abort" }],
      signal: controller.signal,
      prepareTempDir: (dir) => {
        abortTempDir = dir;
        return undefined;
      },
    });
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(() => abortPromise, /aborted/i);
    assert.ok(
      Date.now() - abortStart < 2_000,
      "abort must not wait for handshake timeout",
    );
    assert.equal(fs.existsSync(abortTempDir), false);

    let timeoutTempDir = "";
    const timeoutStart = Date.now();
    await assert.rejects(
      () =>
        runDisposableAcpCompletion({
          profile: {
            ...acpProfile("custom", { MOCK_ACP_MODE: "handshake-hang" }),
            handshakeTimeoutMs: 30_000,
          },
          messages: [{ role: "user", content: "handshake timeout" }],
          timeoutMs: 200,
          prepareTempDir: (dir) => {
            timeoutTempDir = dir;
            return undefined;
          },
        }),
      /total timeout/i,
    );
    assert.ok(
      Date.now() - timeoutStart < 2_000,
      "total timeout must cover handshake",
    );
    assert.equal(fs.existsSync(timeoutTempDir), false);
  });
});

describe("Background Codex completion (ephemeral read-only thread)", () => {
  it("starts an ephemeral read-only thread without mcp_servers, rejects approvals, and returns delta text", async () => {
    const tmpDir = makeWorkspace("jk-bg-codex-test-");
    const auditFile = path.join(tmpDir, "codex-audit.json");
    const profile: HarnessProfileConfig = {
      id: "bg-codex",
      brand: "codex",
      builtin: true,
      name: "Codex BG",
      command: process.execPath,
      args: [MOCK_CODEX_APP_SERVER],
      env: {
        MOCK_CODEX_AUDIT_FILE: auditFile,
        MOCK_CODEX_BG_TEXT: '{"summary":"codex bg"}',
      },
      handshakeTimeoutMs: 10_000,
      idleTimeoutMs: 10_000,
      totalTimeoutMs: 20_000,
    };
    try {
      const result = await runDisposableCodexCompletion({
        profile,
        messages: [
          { role: "system", content: "SYSTEM_CODEX_BG" },
          { role: "user", content: "summarize" },
        ],
      });
      assert.equal(result.text, '{"summary":"codex bg"}');
      const audit = readAudit(auditFile);
      const threadParams = audit.threadStartParams as Record<string, unknown>;
      assert.equal(threadParams.ephemeral, true);
      assert.equal(threadParams.sandbox, "read-only");
      assert.equal(threadParams.approvalPolicy, "on-request");
      assert.equal(threadParams.approvalsReviewer, "user");
      const config = threadParams.config as Record<string, unknown> | undefined;
      assert.equal(config?.["mcp_servers.mondchat.command"], undefined);
      assert.deepEqual(audit.cmdApprovalResult, { decision: "decline" });
      assert.deepEqual(audit.fileApprovalResult, { decision: "decline" });
      assert.deepEqual(audit.patchApprovalResult, { decision: "decline" });
      assert.equal(
        (audit.rogueMcpApprovalResult as Record<string, unknown>).action,
        "cancel",
      );
      assert.equal(
        (audit.mondchatMcpApprovalResult as Record<string, unknown>).action,
        "cancel",
      );
      const agentsPath = path.join(String(audit.cwd), "AGENTS.md");
      assert.equal(fs.existsSync(String(audit.cwd)), false);
      assert.equal(fs.existsSync(agentsPath), false);
    } finally {
      cleanupDir(tmpDir);
    }
  });

  it("kills the process tree and cleans up on timeout", async () => {
    const tmpDir = makeWorkspace("jk-bg-codex-hang-");
    const auditFile = path.join(tmpDir, "codex-hang.json");
    const profile: HarnessProfileConfig = {
      id: "bg-codex-hang",
      brand: "codex",
      builtin: true,
      name: "Codex BG Hang",
      command: process.execPath,
      args: [MOCK_CODEX_APP_SERVER],
      env: {
        MOCK_CODEX_MODE: "hang",
        MOCK_CODEX_AUDIT_FILE: auditFile,
      },
      handshakeTimeoutMs: 10_000,
      idleTimeoutMs: 4_000,
      totalTimeoutMs: 4_000,
    };
    try {
      await assert.rejects(
        () =>
          runDisposableCodexCompletion({
            profile,
            messages: [{ role: "user", content: "hang" }],
            timeoutMs: 4_000,
            idleTimeoutMs: 4_000,
          }),
        /timeout/i,
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      const audit = readAudit(auditFile);
      assert.equal(
        Boolean(
          audit.grandchildPid && isProcessAlive(Number(audit.grandchildPid)),
        ),
        false,
      );
      assert.equal(typeof audit.grandchildPid, "number");
      assert.equal(fs.existsSync(String(audit.cwd)), false);
    } finally {
      cleanupDir(tmpDir);
    }
  });
});

describe("BackgroundLlmCoordinator (concurrency, priority, shutdown)", () => {
  function fakeRegistry(): {
    registry: HarnessRegistry;
    started: string[];
    release: (id: string) => void;
    aborted: string[];
  } {
    const started: string[] = [];
    const aborted: string[] = [];
    const resolvers = new Map<
      string,
      (result: BackgroundCompletionResult) => void
    >();
    const rejecters = new Map<string, (err: Error) => void>();
    const adapter = {
      brand: "custom" as const,
      meta: { brand: "custom" },
      async probe() {
        throw new Error("not used");
      },
      async discoverModels() {
        throw new Error("not used");
      },
      async testConnection() {
        throw new Error("not used");
      },
      createRuntime() {
        throw new Error("not used");
      },
      classifyError() {
        return null;
      },
      runBackgroundCompletion(params: BackgroundCompletionParams) {
        const id = params.messages[0]?.content ?? "unknown";
        started.push(id);
        params.signal?.addEventListener("abort", () => {
          aborted.push(id);
          rejecters.get(id)?.(new Error("aborted"));
        });
        return new Promise<BackgroundCompletionResult>((resolve, reject) => {
          resolvers.set(id, resolve);
          rejecters.set(id, reject);
        });
      },
    } as unknown as HarnessBrandAdapter;
    return {
      registry: new HarnessRegistry([adapter]),
      started,
      release: (id) => resolvers.get(id)?.({ text: `done:${id}` }),
      aborted,
    };
  }

  const profile: HarnessProfileConfig = {
    ...DEFAULT_PRESETS[0],
    id: "fake-background",
    brand: "custom",
  };

  it("enforces global maxConcurrency=2 and per-account concurrency=1", async () => {
    const fake = fakeRegistry();
    const coordinator = new BackgroundLlmCoordinator({
      maxConcurrency: 2,
      registry: fake.registry,
    });
    const pA1 = coordinator.run({
      accountId: "A",
      profile,
      messages: [{ role: "user", content: "A1" }],
    });
    const pA2 = coordinator.run({
      accountId: "A",
      profile,
      messages: [{ role: "user", content: "A2" }],
    });
    const pB1 = coordinator.run({
      accountId: "B",
      profile,
      messages: [{ role: "user", content: "B1" }],
    });
    const pC1 = coordinator.run({
      accountId: "C",
      profile,
      messages: [{ role: "user", content: "C1" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(fake.started, ["A1", "B1"]);
    fake.release("A1");
    await pA1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(fake.started, ["A1", "B1", "A2"]);
    fake.release("B1");
    await pB1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(fake.started, ["A1", "B1", "A2", "C1"]);
    fake.release("A2");
    fake.release("C1");
    await Promise.all([pA2, pC1]);
  });

  it("dequeues manual priority before queued automatic work", async () => {
    const fake = fakeRegistry();
    const coordinator = new BackgroundLlmCoordinator({
      maxConcurrency: 1,
      registry: fake.registry,
    });
    const pAutoA = coordinator.run({
      accountId: "A",
      priority: "auto",
      profile,
      messages: [{ role: "user", content: "autoA" }],
    });
    const pAutoB = coordinator.run({
      accountId: "B",
      priority: "auto",
      profile,
      messages: [{ role: "user", content: "autoB" }],
    });
    const pManualC = coordinator.run({
      accountId: "C",
      priority: "manual",
      profile,
      messages: [{ role: "user", content: "manualC" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(fake.started, ["autoA"]);
    fake.release("autoA");
    await pAutoA;
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(fake.started, ["autoA", "manualC"]);
    fake.release("manualC");
    await pManualC;
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(fake.started, ["autoA", "manualC", "autoB"]);
    fake.release("autoB");
    await pAutoB;
  });

  it("aborts in-flight work and rejects queued work on shutdown", async () => {
    const fake = fakeRegistry();
    const coordinator = new BackgroundLlmCoordinator({
      maxConcurrency: 1,
      registry: fake.registry,
    });
    const p1 = coordinator.run({
      accountId: "A",
      profile,
      messages: [{ role: "user", content: "one" }],
    });
    const p2 = coordinator.run({
      accountId: "B",
      profile,
      messages: [{ role: "user", content: "two" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const p1Check = assert.rejects(() => p1, /aborted/);
    const p2Check = assert.rejects(() => p2, /shut down/);
    const shutdownPromise = coordinator.shutdown();
    await p1Check;
    await p2Check;
    await shutdownPromise;
    assert.deepEqual(fake.aborted, ["one"]);
  });

  it("releases concurrency slots when the registry throws synchronously", async () => {
    const started: string[] = [];
    let release!: (result: BackgroundCompletionResult) => void;
    const adapter = {
      brand: "custom" as const,
      meta: { brand: "custom" },
      async probe() {
        throw new Error("not used");
      },
      async discoverModels() {
        throw new Error("not used");
      },
      async testConnection() {
        throw new Error("not used");
      },
      createRuntime() {
        throw new Error("not used");
      },
      classifyError() {
        return null;
      },
      runBackgroundCompletion(params: BackgroundCompletionParams) {
        const id = params.messages[0]?.content ?? "unknown";
        started.push(id);
        if (id === "sync-boom-1" || id === "sync-boom-2") {
          throw new Error(`sync ${id}`);
        }
        return new Promise<BackgroundCompletionResult>((resolve) => {
          release = resolve;
        });
      },
    } as unknown as HarnessBrandAdapter;
    const coordinator = new BackgroundLlmCoordinator({
      maxConcurrency: 1,
      registry: new HarnessRegistry([adapter]),
    });
    await assert.rejects(
      () =>
        coordinator.run({
          accountId: "A",
          profile,
          messages: [{ role: "user", content: "sync-boom-1" }],
        }),
      /sync sync-boom-1/,
    );
    await assert.rejects(
      () =>
        coordinator.run({
          accountId: "A",
          profile,
          messages: [{ role: "user", content: "sync-boom-2" }],
        }),
      /sync sync-boom-2/,
    );
    const ok = coordinator.run({
      accountId: "A",
      profile,
      messages: [{ role: "user", content: "ok" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(started, ["sync-boom-1", "sync-boom-2", "ok"]);
    release({ text: "done:ok" });
    assert.equal((await ok).text, "done:ok");
  });

  it("resolves the latest profile dynamically on each completion", async () => {
    const fake = fakeRegistry();
    const coordinator = new BackgroundLlmCoordinator({
      maxConcurrency: 1,
      registry: fake.registry,
    });
    let current: HarnessProfileConfig = {
      ...acpProfile("custom", { MOCK_ACP_BG_TEXT: "first" }),
      id: "first-profile",
    };
    const port = createAccountBackgroundLlm("acc1", () => current, {
      coordinator,
    });
    const first = port.complete({
      messages: [{ role: "user", content: "first call" }],
    });
    current = {
      ...acpProfile("custom", { MOCK_ACP_BG_TEXT: "second" }),
      id: "second-profile",
    };
    await new Promise((resolve) => setTimeout(resolve, 10));
    fake.release("first call");
    const firstResult = await first;
    assert.equal(firstResult.text, "done:first call");
    const second = port.complete({
      messages: [{ role: "user", content: "second call" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    fake.release("second call");
    const secondResult = await second;
    assert.equal(secondResult.text, "done:second call");
  });
});

describe("Five harness brand dialects for background completion", () => {
  it("injects OpenCode / DSH / Antigravity dialect hooks and passes custom through", async () => {
    const tmpDir = makeWorkspace("jk-bg-dialects-");
    try {
      const runBrand = async (
        brand: HarnessBrand,
        extraEnv: Record<string, string> = {},
      ) => {
        const auditFile = path.join(tmpDir, `${brand}-${Date.now()}.json`);
        const adapter = new (
          await import("../index.js")
        ).HarnessRegistry().getAdapter(brand);
        await adapter.runBackgroundCompletion({
          profile: acpProfile(brand, {
            ...extraEnv,
            MOCK_ACP_MODE: "normal",
            MOCK_ACP_AUDIT_FILE: auditFile,
            MOCK_ACP_BG_TEXT: "ok",
          }),
          messages: [{ role: "user", content: "dialect" }],
        });
        return readAudit(auditFile);
      };

      const openCodeAudit = await runBrand("opencode");
      assert.equal(
        (openCodeAudit.envFlags as Record<string, unknown>).opencodeClient,
        "acp",
      );

      process.env.DSH_PERMISSION_MODE = "danger";
      try {
        const dshAudit = await runBrand("dsh");
        assert.equal(
          (dshAudit.envFlags as Record<string, unknown>).dshPermissionMode,
          null,
        );
        const argv = dshAudit.argv as string[];
        assert.equal(argv.includes("--patch"), true);
        const patchIdx = argv.indexOf("--patch");
        assert.ok(patchIdx >= 0);
        assert.equal(argv[patchIdx + 1].includes("jk-bg-acp-"), true);
      } finally {
        delete process.env.DSH_PERMISSION_MODE;
      }

      const antigravityAudit = await runBrand("antigravity");
      assert.equal(
        (antigravityAudit.envFlags as Record<string, unknown>)
          .agyDisableAutoUpdate,
        "true",
      );

      const customAudit = await runBrand("custom");
      const customArgv = customAudit.argv as string[];
      assert.equal(customArgv.includes("--patch"), false);
      assert.equal(
        (customAudit.envFlags as Record<string, unknown>).opencodeClient,
        null,
      );
    } finally {
      cleanupDir(tmpDir);
    }
  });
});
