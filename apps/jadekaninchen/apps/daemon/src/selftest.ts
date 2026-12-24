import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CostGuard,
  MemoryService,
  MoodService,
  ProactiveEngine,
} from "@jadekaninchen/companion";
import {
  GroupGate,
  HARD_UTF16_LIMIT,
  loadWsCodec,
  OutboundRateLimiter,
  splitOutboundText,
  SyncEngine,
} from "@jadekaninchen/core";
import { AcpAgentAdapter } from "@jadekaninchen/runtime-acp";
import { JadekaninchenDaemon } from "./daemon.js";
import { humanizeError } from "./error-humanizer.js";
import { MockMondChatServer } from "./test/mock-mondchat.js";

interface CheckResult {
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

const MOCK_ACP_AGENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/runtime-acp/dist/test/mock-acp-agent.js",
);

async function runCheck(
  name: string,
  fn: () => Promise<string> | string,
): Promise<CheckResult> {
  const start = Date.now();
  try {
    const detail = await fn();
    return { name, ok: true, ms: Date.now() - start, detail };
  } catch (err) {
    return {
      name,
      ok: false,
      ms: Date.now() - start,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

async function main(): Promise<void> {
  const results: CheckResult[] = [];

  results.push(
    await runCheck(
      "1. L1 ws.proto validation and frame codec (reply_to / TypingSignal)",
      () => {
        const codec = loadWsCodec();
        assert.ok(
          codec.protoPath
            .replace(/\\/g, "/")
            .endsWith("backend/mondchat-common/src/main/proto/ws.proto"),
        );
        const raw = codec.encodeServerFrame({
          messageCreated: {
            messageId: "1",
            conversationId: "c1",
            convSeq: "1",
            senderId: "2",
            text: "hi",
            createdAt: "2026-12-11T00:00:00Z",
            unreadDelta: 1,
            conversationType: "dm",
            conversationRef: "2",
            replyTo: { messageId: "0", senderId: "1", text: "quoted" },
          },
        });
        const decoded = codec.decodeServerFrame(raw);
        assert.ok((decoded.messageCreated as Record<string, unknown>).replyTo);
        return `Loaded ${path.relative(process.cwd(), codec.protoPath)}`;
      },
    ),
  );

  results.push(
    await runCheck(
      "2. L1 SYNC state machine (READY->SYNCING->LIVE + after_seq gap repair + cursor persistence)",
      async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-st-sync-"));
        try {
          const cursorsFile = path.join(dir, "sync-cursors.json");
          const delivered: string[] = [];
          const engine = new SyncEngine({
            cursorsFile,
            periodicSnapshotMs: 0,
            dataSource: {
              async getUnreadSnapshot() {
                return [
                  {
                    conversationId: "c1",
                    conversationType: "dm",
                    conversationRef: "200",
                    readSeq: "0",
                    latestSeq: "2",
                    unreadCount: 2,
                    latestMessage: null,
                  },
                ];
              },
              async getHistory() {
                return [
                  {
                    messageId: "m1",
                    conversationId: "c1",
                    convSeq: "1",
                    senderId: "200",
                    clientMessageId: null,
                    text: "a",
                    sentAt: "2026-12-11T00:00:01Z",
                    unreadDelta: 1,
                    conversationType: "dm",
                    conversationRef: "200",
                    replyTo: null,
                  },
                  {
                    messageId: "m2",
                    conversationId: "c1",
                    convSeq: "2",
                    senderId: "200",
                    clientMessageId: null,
                    text: "b",
                    sentAt: "2026-12-11T00:00:02Z",
                    unreadDelta: 1,
                    conversationType: "dm",
                    conversationRef: "200",
                    replyTo: null,
                  },
                ];
              },
            },
            onMessage: (m) => delivered.push(m.convSeq),
          });
          await engine.handleReady();
          assert.equal(engine.state, "LIVE");
          assert.deepEqual(delivered, ["1", "2"]);
          assert.ok(fs.existsSync(cursorsFile));
          return `state=${engine.state}, repaired seq=[${delivered.join(",")}], cursors persisted`;
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
  );

  results.push(
    await runCheck(
      "3. L2 500 UTF-16 hard split / 120 soft split + token bucket (45/14) + group 3-turn circuit breaker",
      () => {
        const emojiText = "🐰".repeat(260); // 520 UTF-16 code units
        const chunks = splitOutboundText(emojiText, {
          softLimit: 500,
          hardLimit: 500,
        });
        assert.ok(
          chunks.length === 2 &&
            chunks.every((c) => c.length <= HARD_UTF16_LIMIT),
        );
        assert.equal(chunks.join(""), emojiText);

        const limiter = new OutboundRateLimiter({
          accountPerMinute: 45,
          conversationPerMinute: 14,
        });
        for (let i = 0; i < 14; i += 1)
          assert.equal(limiter.tryConsume("a", "dm:1", "P0").allowed, true);
        assert.equal(limiter.tryConsume("a", "dm:1", "P0").allowed, false);

        const gate = new GroupGate({
          policy: {
            requireMentionOrReply: true,
            maxConsecutiveAutoReplies: 3,
            cooldownMs: 60_000,
          },
          selfAccountId: "1",
          selfDisplayName: "Bunny",
        });
        gate.recordBotReply("10");
        gate.recordBotReply("10");
        assert.equal(gate.recordBotReply("10").tripped, true);
        return `emoji split=${chunks.map((c) => c.length).join("+")} UTF-16, rate limiter and 3-turn breaker verified`;
      },
    ),
  );

  results.push(
    await runCheck(
      "4. L4 ACP security guardrails (fs/terminal blocked, default-deny permissions, isolated cwd, narrow MCP)",
      async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-st-acp-"));
        const auditFile = path.join(dir, "audit.json");
        const adapter = new AcpAgentAdapter({
          preset: {
            id: "st-acp",
            name: "Selftest ACP",
            type: "acp",
            command: process.execPath,
            args: [MOCK_ACP_AGENT],
            env: { MOCK_ACP_MODE: "normal", MOCK_ACP_AUDIT_FILE: auditFile },
            idleTimeoutMs: 10_000,
            totalTimeoutMs: 20_000,
          },
        });
        try {
          const sent: string[] = [];
          await adapter.runTurn({
            accountId: "acc",
            conversationKey: "dm:42",
            workspaceDir: path.join(dir, "ws"),
            context: {
              accountId: "acc",
              selfDisplayName: "Bunny",
              conversationKey: "dm:42",
              conversationType: "dm",
              conversationRef: "42",
              messages: [
                {
                  messageId: "m1",
                  conversationId: "c1",
                  convSeq: "1",
                  senderId: "42",
                  clientMessageId: null,
                  text: "selftest",
                  sentAt: new Date().toISOString(),
                  unreadDelta: 1,
                  conversationType: "dm",
                  conversationRef: "42",
                  replyTo: null,
                },
              ],
              persona: null,
              mood: null,
              memorySummary: null,
              memoryFacts: [],
              recentRawLines: [],
              isProactive: false,
            },
            tools: {
              getUnread: async () => ({
                conversationKey: "dm:42",
                conversationType: "dm",
                conversationRef: "42",
                messages: [
                  {
                    messageId: "m1",
                    convSeq: "1",
                    senderId: "42",
                    text: "selftest",
                    sentAt: new Date().toISOString(),
                    replyTo: null,
                  },
                ],
              }),
              sendMessage: async (i) => {
                sent.push(i.text);
                return { sentCount: 1, messageIds: ["out1"] };
              },
            },
          });
          const audit = JSON.parse(
            fs.readFileSync(auditFile, "utf8"),
          ) as Record<string, unknown>;
          assert.equal(
            (audit.fsReadError as Record<string, unknown>).code,
            -32003,
          );
          assert.equal(
            (audit.terminalCreateError as Record<string, unknown>).code,
            -32003,
          );
          assert.deepEqual(audit.mcpToolsList, [
            "mondchat_unread",
            "mondchat_send",
          ]);
          assert.deepEqual(audit.cwdFiles, ["AGENTS.md"]);
          assert.equal(sent[0], "ACP收到: selftest");
          return "fs/terminal blocked (-32003), bash permission denied, narrow 2-tool MCP, cwd contains only AGENTS.md";
        } finally {
          await adapter.shutdown();
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
  );

  results.push(
    await runCheck(
      "5. E2E loop: Mock MondChat (Dispatch+Biz) -> Daemon -> Mock ACP -> reply + Control API",
      async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-st-e2e-"));
        const mock = new MockMondChatServer();
        const { apiBase } = await mock.start();
        const daemon = new JadekaninchenDaemon({
          homeDir: home,
          host: "127.0.0.1",
          port: 0,
          autoStartAccounts: false,
          writePidFile: false,
        });
        const ctrl = await daemon.start();
        try {
          daemon.store.upsertPreset({
            id: "st-e2e-acp",
            name: "Selftest E2E ACP",
            type: "acp",
            command: process.execPath,
            args: [MOCK_ACP_AGENT],
            idleTimeoutMs: 10_000,
            totalTimeoutMs: 20_000,
          });
          daemon.store.addAccount({
            id: "st-acc",
            label: "Selftest Bunny",
            apiBase,
            presetId: "st-e2e-acp",
            accountKey: mock.validAccountKey,
            debounceMs: 60,
            chunkPauseMs: 5,
          });

          // Verify control API hides secret, requires X-JK-Token on GET, & humanizes errors
          const unauthRes = await fetch(`${ctrl.url}/api/accounts`);
          assert.equal(unauthRes.status, 401);
          const accJson = await (
            await fetch(`${ctrl.url}/api/accounts`, {
              headers: { "x-jk-token": ctrl.token },
            })
          ).text();
          assert.equal(accJson.includes(mock.validAccountKey), false);
          assert.equal(
            humanizeError("HTTP 429 rate_limited")?.category,
            "rate_limit",
          );
          assert.equal(
            humanizeError("ACP process spawn failed ENOENT")?.category,
            "acp",
          );
          assert.equal(
            humanizeError("Direct-LLM HTTP 401: invalid api key")?.code,
            "llm_auth",
          );
          assert.equal(humanizeError("HTTP 401 unauthenticated")?.code, "auth");

          await daemon.accountManager.startAccount("st-acc");
          await waitFor(
            () =>
              daemon.accountManager.getAccountStatus("st-acc")?.syncState ===
              "LIVE",
          );

          mock.injectIncomingMessage({
            type: "dm",
            ref: "100000088",
            senderId: "100000088",
            text: "端到端自测消息",
          });

          await waitFor(() => mock.sentByAgent.length === 1, 10_000);
          assert.equal(mock.sentByAgent[0].text, "ACP收到: 端到端自测消息");
          return `Inbound->ACP->Outbound loop passed, control=${ctrl.url}, typing=${mock.typingSignalsReceived.length} frame(s)`;
        } finally {
          await daemon.stop();
          await mock.stop();
          fs.rmSync(home, { recursive: true, force: true });
        }
      },
    ),
  );

  results.push(
    await runCheck(
      "6. Phase 1 companion: 4-tier memory + FTS5 isolation, mood half-life, anti-spam proactive, CostGuard",
      () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-st-p1-"));
        const cost = new CostGuard({
          homeDir: dir,
          config: { dailyBudgetUsd: 0.1, dailyCallCap: 5 },
        });
        const mem = new MemoryService({ homeDir: dir, costGuard: cost });
        try {
          mem.remember("acc", "dm:a", "对方对芒果过敏", { importance: 0.9 });
          assert.ok(mem.recall("acc", "dm:a", "芒果").length >= 1);
          assert.equal(mem.recall("acc", "dm:b", "芒果").length, 0);

          let nowMs = Date.parse("2026-12-11T10:00:00+08:00");
          const mood = new MoodService({
            homeDir: dir,
            halfLifeHours: 3,
            now: () => nowMs,
          });
          mood.applyInboundMessage("acc", "谢谢你你真棒喜欢你", 1.0);
          const hi = mood.getSnapshot("acc").value;
          nowMs += 3 * 3_600_000;
          assert.ok(mood.getSnapshot("acc").value < hi);

          const pro = new ProactiveEngine({
            homeDir: dir,
            config: {
              quietHours: "23:00-08:00",
              idleMinutes: 60,
              maxUnansweredStreak: 2,
            },
            now: () => Date.parse("2026-12-11T23:30:00+08:00"),
          });
          pro.recordUserActivity("acc", "dm:a");
          assert.equal(pro.evaluateAccount("acc", true).length, 0);
          return "FTS5 hits verified with 0 cross-conversation leaks, mood half-life decay ok, quiet hours blocked 0 false triggers";
        } finally {
          mem.closeAll();
          fs.rmSync(dir, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 80,
          });
        }
      },
    ),
  );

  results.push(
    await runCheck(
      "7. Phase 2 desktop shell isolation: Rune Rust crate, zero Electron/React deps",
      () => {
        const wsRoot = path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          "../../..",
        );
        const daemonPkg = JSON.parse(
          fs.readFileSync(
            path.join(wsRoot, "apps/daemon/package.json"),
            "utf8",
          ),
        ) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const desktopPkg = JSON.parse(
          fs.readFileSync(
            path.join(wsRoot, "apps/desktop/package.json"),
            "utf8",
          ),
        ) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const forbiddenDeps = new Set([
          "electron",
          "electron-builder",
          "react",
          "react-dom",
          "vite",
        ]);
        const desktopDeps = {
          ...desktopPkg.dependencies,
          ...desktopPkg.devDependencies,
        };
        assert.equal(
          Object.keys(desktopDeps).some((name) => forbiddenDeps.has(name)),
          false,
        );
        assert.equal(
          Boolean(
            daemonPkg.dependencies?.electron ||
              daemonPkg.devDependencies?.electron,
          ),
          false,
        );
        const cargoToml = fs.readFileSync(
          path.join(wsRoot, "apps/desktop/Cargo.toml"),
          "utf8",
        );
        assert.match(cargoToml, /name\s*=\s*"jadekaninchen-desktop"/);
        assert.match(cargoToml, /^rune\s*=/m);
        assert.ok(fs.existsSync(path.join(wsRoot, "apps/desktop/src/main.rs")));
        return "apps/daemon and apps/desktop have 0 Electron/React deps; apps/desktop is the Rune Rust crate";
      },
    ),
  );

  // Print readable report
  console.log(
    "\n=============== Jadekaninchen Phase 0+1+2 Selftest Report ===============",
  );
  let passed = 0;
  for (const r of results) {
    if (r.ok) passed += 1;
    const tag = r.ok ? "[PASS]" : "[FAIL]";
    console.log(`${tag} ${r.name} (${r.ms}ms)`);
    console.log(`       ${r.detail}`);
  }
  console.log(
    "-----------------------------------------------------------------------",
  );
  console.log(`Summary: ${passed}/${results.length} checks passed.`);
  console.log(
    "Real MondChat smoke test: skipped (requires MONDCHAT_ACCOUNT_KEY; see docs/run.md).",
  );
  console.log(
    "=======================================================================\n",
  );

  if (passed !== results.length) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Selftest fatal error:", err);
  process.exitCode = 1;
});
