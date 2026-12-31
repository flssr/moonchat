import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { BackgroundLlmPort, ChatMessage } from "@jadekaninchen/core";
import {
  CompanionService,
  CostGuard,
  DEFAULT_PERSONA_CONTENT,
  formatMoodPromptBlock,
  isInQuietHours,
  MemoryIndexError,
  MemoryService,
  MoodService,
  PersonaService,
  ProactiveEngine,
  SqliteMemoryIndex,
  SUPPORTED_PERSONA_LOCALES,
} from "../index.js";

function makeMsg(seq: number, text: string, convRef = "alice"): ChatMessage {
  return {
    messageId: `m_${seq}`,
    conversationId: `c_${convRef}`,
    convSeq: String(seq),
    senderId: convRef,
    clientMessageId: null,
    text,
    sentAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    unreadDelta: 1,
    conversationType: "dm",
    conversationRef: convRef,
    replyTo: null,
  };
}

describe("Phase 1: MemoryService (4-tier text + FTS5 + strict isolation + CostGuard)", () => {
  it("guarantees zero cross-conversation leakage, immediate manual edit reindex, conflict archive, and compaction with CostGuard fallback", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p1-mem-"));
    const costGuard = new CostGuard({
      homeDir: tmp,
      config: { dailyBudgetUsd: 0.002, dailyCallCap: 1 },
    });
    const remindersCaptured: Array<{ text: string; dueAt: string }> = [];
    const memory = new MemoryService({
      homeDir: tmp,
      costGuard,
      compactThresholdMessages: 20,
      onReminderExtracted: (_acc, _conv, rem) => remindersCaptured.push(rem),
    });

    try {
      // 1. Privacy isolation: Alice's peanut allergy MUST NOT leak to Bob or Room 99!
      memory.remember(
        "acc1",
        "dm:alice",
        "对方对花生过敏，吃东西必须避开花生制品",
        {
          topic: "diet",
          importance: 0.9,
        },
      );
      memory.remember("acc1", "dm:bob", "对方喜欢喝美式咖啡", {
        importance: 0.7,
      });

      const aliceHits = memory.recall("acc1", "dm:alice", "花生过敏");
      assert.ok(aliceHits.some((h) => h.text.includes("花生过敏")));

      const bobHits = memory.recall("acc1", "dm:bob", "花生过敏");
      assert.equal(
        bobHits.length,
        0,
        "Private chat A fact leaked into private chat B!",
      );

      const roomHits = memory.recall("acc1", "room:99", "花生过敏");
      assert.equal(
        roomHits.length,
        0,
        "Private chat A fact leaked into group room!",
      );

      // 2. Manual human edit to MEMORY.md is immediately indexed and searchable!
      const files = memory.readEditableFiles("acc1", "dm:alice");
      memory.writeEditableFiles("acc1", "dm:alice", {
        memoryMd: `${files.memoryMd}\n- 对方最喜欢的乐队是五月天\n`,
      });
      const editedHits = memory.recall("acc1", "dm:alice", "五月天");
      assert.ok(editedHits.some((h) => h.text.includes("五月天")));

      // 3. Conflicting fact archives old line into archive.md!
      memory.remember("acc1", "dm:bob", "对方每天喝2杯咖啡", {
        importance: 0.8,
      });
      memory.remember("acc1", "dm:bob", "对方每天喝5杯咖啡", {
        importance: 0.8,
      });
      const bobFiles = memory.readEditableFiles("acc1", "dm:bob");
      assert.ok(bobFiles.memoryMd.includes("5杯咖啡"));
      assert.ok(
        bobFiles.archiveMd.includes("2杯咖啡"),
        "Superseded fact must be archived",
      );

      // 4. Delete index.sqlite and verify automatic rebuild from Markdown truth!
      memory.closeAll();
      const dbPath = path.join(
        tmp,
        "accounts",
        "acc1",
        "memory",
        "index.sqlite",
      );
      if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
      const rebuiltHits = memory.recall("acc1", "dm:alice", "五月天");
      assert.ok(
        rebuiltHits.some((h) => h.text.includes("五月天")),
        "Index must rebuild from Markdown",
      );

      // 5. Compaction after 35 raw messages (keeps 12 tail uncompressed -> 23 eligible >= 20):
      // First compaction uses BackgroundLlmPort; second compaction hits CostGuard cap atomically!
      for (let i = 1; i <= 35; i += 1) {
        memory.appendInbound(
          "acc1",
          "dm:alice",
          makeMsg(i, `聊了第${i}条关于周六看电影的计划`),
        );
      }
      const mockLlm: BackgroundLlmPort = {
        async complete() {
          return {
            text: JSON.stringify({
              summary: "和 Alice 约好了周六晚上一起看电影，避开花生零食。",
              facts: [{ text: "约好周六晚八点一起看电影", importance: 0.9 }],
              reminders: [
                { text: "周六看电影提醒", dueAt: "2026-12-13T20:00:00+08:00" },
              ],
            }),
            usage: { promptTokens: 800, completionTokens: 120 },
          };
        },
      };

      const c1 = await memory.maybeCompact("acc1", "dm:alice", mockLlm);
      assert.equal(c1.compacted, true);
      assert.equal(c1.status, "compacted");
      assert.equal(c1.throughSeq, 23); // 35 - 12 tail kept!
      assert.equal(remindersCaptured.length, 1);
      assert.equal(costGuard.getDailyUsage("acc1").calls, 1);

      // Push 25 more messages -> CostGuard dailyCallCap=1 exhausted -> failed_budget, no writes!
      for (let i = 36; i <= 60; i += 1) {
        memory.appendInbound(
          "acc1",
          "dm:alice",
          makeMsg(i, `补充喜欢喝抹茶拿铁 第${i}条`),
        );
      }
      const c2 = await memory.maybeCompact("acc1", "dm:alice", mockLlm);
      assert.equal(c2.compacted, false);
      assert.equal(c2.status, "failed_budget");
      assert.equal(c2.throughSeq, 23);
      const filesAfterBudget = memory.readEditableFiles("acc1", "dm:alice");
      assert.ok(
        filesAfterBudget.summaryMd.includes(
          "和 Alice 约好了周六晚上一起看电影",
        ),
      );
      assert.equal(filesAfterBudget.memoryMd.includes("抹茶拿铁"), false);
    } finally {
      memory.closeAll();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});

describe("Phase 1: MoodService & PersonaService", () => {
  it("updates mood via keywords & judge, persists atomically, decays by half-life on restart, and formats prompt only when non-normal", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p1-mood-"));
    try {
      let nowMs = 1_700_000_000_000;
      const mood1 = new MoodService({
        homeDir: tmp,
        halfLifeHours: 3,
        now: () => nowMs,
      });

      // Neutral baseline = 60 (normal -> no prompt block)
      const base = mood1.getSnapshot("acc1");
      assert.equal(base.value, 60);
      assert.equal(base.level, "normal");
      assert.equal(formatMoodPromptBlock(base), null);

      // Warm messages boost mood
      mood1.applyInboundMessage("acc1", "好喜欢你呀，你真棒谢谢你！", 1.0);
      mood1.applyInboundMessage("acc1", "晚安抱抱可爱小兔", 1.0);
      const boosted = mood1.getSnapshot("acc1");
      assert.ok(
        boosted.value >= 80,
        `Expected high mood, got ${boosted.value}`,
      );
      assert.ok(formatMoodPromptBlock(boosted)?.includes("<mood"));

      // Low-confidence judge delta is ignored
      assert.equal(
        mood1.applyJudgeDelta("acc1", { delta: -10, confidence: 0.4 }),
        null,
      );

      // Restart after 3 hours (= 1 half-life): value decays halfway back to baseline 60!
      nowMs += 3 * 3_600_000;
      const moodAfterRestart = new MoodService({
        homeDir: tmp,
        halfLifeHours: 3,
        now: () => nowMs,
      });
      const decayed = moodAfterRestart.getSnapshot("acc1");
      const expected = Math.round(60 + (boosted.value - 60) * 0.5);
      assert.equal(decayed.value, expected);

      // Persona is stored separately from mood
      const personas = new PersonaService(tmp);
      personas.savePersona("acc1", "default", "name: 玉兔\n温柔但毒舌一点点");
      assert.equal(personas.getPersona("acc1", "default").name, "玉兔");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("ships four localized sample personas (zh/en/ja/de), keeps default English, and preserves existing accounts on locale switch", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p1-persona-i18n-"));
    try {
      assert.equal(/[\u4e00-\u9fff]/.test(DEFAULT_PERSONA_CONTENT), false);

      const personas = new PersonaService(tmp);
      const samples = personas.listSamplePersonas();
      assert.deepEqual(
        Object.keys(samples).sort(),
        [...SUPPORTED_PERSONA_LOCALES].sort(),
      );
      assert.ok(samples.zh.content.includes("玉兔"));
      assert.ok(samples.en.content.includes("Jadekaninchen"));
      assert.ok(samples.ja.content.includes("玉兎"));
      assert.ok(samples.de.content.includes("Schreibstil"));

      // First account created under zh receives the Chinese sample persona
      const accZh = personas.ensureDefaultPersona("acc-zh", "zh");
      assert.equal(accZh.content, samples.zh.content);

      // Switching language later must NOT alter existing acc-zh, while new acc-ja gets Japanese
      const accZhAgain = personas.ensureDefaultPersona("acc-zh", "ja");
      assert.equal(accZhAgain.content, samples.zh.content);

      const accJa = personas.ensureDefaultPersona("acc-ja", "ja");
      assert.equal(accJa.content, samples.ja.content);

      const accDe = personas.ensureDefaultPersona("acc-de", "de-DE");
      assert.equal(accDe.content, samples.de.content);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Phase 1: ProactiveEngine (quiet hours, 2-unanswered breaker, reminders, disconnect freeze)", () => {
  it("enforces quiet hours wrap, doubles idle on streak=1, pauses at streak=2, and resets on user reply", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p1-proactive-"));
    try {
      // 2026-12-11 10:00:00+08:00 (outside quiet hours 23:00-08:00)
      let nowMs = Date.parse("2026-12-11T10:00:00+08:00");
      assert.equal(isInQuietHours("23:00-08:00", nowMs, 8), false);
      assert.equal(
        isInQuietHours(
          "23:00-08:00",
          Date.parse("2026-12-11T01:30:00+08:00"),
          8,
        ),
        true,
      );
      assert.equal(
        isInQuietHours(
          "23:00-08:00",
          Date.parse("2026-12-11T23:30:00+08:00"),
          8,
        ),
        true,
      );

      const engine = new ProactiveEngine({
        homeDir: tmp,
        config: {
          quietHours: "23:00-08:00",
          idleMinutes: 60,
          maxUnansweredStreak: 2,
          maxPerHourPerConv: 2,
          maxPerDayPerConv: 5,
          utcOffsetHours: 8,
        },
        now: () => nowMs,
      });

      engine.recordUserActivity("acc1", "dm:alice");
      // Disconnected transport -> 0 triggers even after idle
      nowMs += 65 * 60_000;
      assert.equal(engine.evaluateAccount("acc1", false).length, 0);

      // Live transport after 65m >= 60m -> 1 silence trigger!
      const t1 = engine.evaluateAccount("acc1", true);
      assert.equal(t1.length, 1);
      assert.equal(t1[0].kind, "silence");
      engine.recordProactiveSent("acc1", "dm:alice"); // unansweredStreak = 1

      // After 70m (< 60 * 2^1 = 120m) -> NOT triggered yet!
      nowMs += 70 * 60_000;
      assert.equal(engine.evaluateAccount("acc1", true).length, 0);

      // After 125m total -> triggers 2nd time!
      nowMs += 55 * 60_000;
      const t2 = engine.evaluateAccount("acc1", true);
      assert.equal(t2.length, 1);
      engine.recordProactiveSent("acc1", "dm:alice"); // unansweredStreak = 2 -> PAUSED!

      // Even after 5 hours, unansweredStreak === 2 blocks silence trigger!
      nowMs += 300 * 60_000;
      assert.equal(engine.evaluateAccount("acc1", true).length, 0);

      // User finally replies -> streak resets to 0 -> after 65m triggers again (outside quiet hours)!
      nowMs = Date.parse("2026-12-12T10:00:00+08:00");
      engine.recordUserActivity("acc1", "dm:alice");
      nowMs += 65 * 60_000;
      assert.equal(engine.evaluateAccount("acc1", true).length, 1);

      // Quiet hours (23:30+08:00) -> 0 triggers!
      nowMs = Date.parse("2026-12-12T23:30:00+08:00");
      assert.equal(engine.evaluateAccount("acc1", true).length, 0);

      // S2: Silent proactive evaluation marks reminder fired and applies backoff so it never loops every 60s!
      nowMs = Date.parse("2026-12-13T10:00:00+08:00");
      engine.recordUserActivity("acc1", "dm:alice");
      const rem = engine.addReminder("acc1", "dm:alice", {
        text: "测试提醒",
        dueAt: new Date(nowMs + 5 * 60_000).toISOString(),
      });
      const due = engine.evaluateAccount("acc1", true);
      assert.equal(due.length, 1);
      assert.equal(due[0].kind, "reminder");
      // Agent chooses silence -> recordProactiveAttempt({ sent: false, reminderId })
      engine.recordProactiveAttempt("acc1", "dm:alice", {
        sent: false,
        reminderId: rem.id,
      });
      // 1 minute later -> MUST NOT re-fire!
      nowMs += 60_000;
      assert.equal(engine.evaluateAccount("acc1", true).length, 0);

      // N13: Group reminder MUST be blocked by default when allowGroupProactive is false!
      engine.recordUserActivity("acc1", "room:88");
      engine.addReminder("acc1", "room:88", {
        text: "群聊提醒不应绕过群门控",
        dueAt: new Date(nowMs + 5 * 60_000).toISOString(),
      });
      const groupEval = engine
        .evaluateAccount("acc1", true)
        .filter((t) => t.conversationKey === "room:88");
      assert.equal(
        groupEval.length,
        0,
        "Group reminder must respect group proactive policy (N13)",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Phase 1 N4/N5 & Topic Overflow Dedup Regressions", () => {
  it("N4 evicts deleted .md files from FTS5, N5 prunes >30d raw logs, and topic overflow removes duplicate lines from MEMORY.md", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p1-n4n5-"));
    let nowMs = Date.parse("2026-12-11T10:00:00Z");
    const mem = new MemoryService({ homeDir: tmp, now: () => nowMs });
    try {
      // N4: remember -> recall hits -> delete MEMORY.md on disk -> recall returns 0 hits!
      mem.remember("acc1", "dm:alice", "对方家里养了一只布偶猫叫团子");
      assert.ok(mem.recall("acc1", "dm:alice", "布偶猫").length >= 1);
      const p = mem.getConvPaths("acc1", "dm:alice");
      fs.unlinkSync(p.memoryFile);
      assert.equal(
        mem.recall("acc1", "dm:alice", "布偶猫").length,
        0,
        "Deleted MEMORY.md must be evicted from FTS5",
      );

      // R3: Topic overflow (>5 distinct facts in same topic) spills to topics/japan.md AND removes originals from MEMORY.md,
      // AND subsequent consecutive writes to the SAME spilled topic + another unrelated topic keep pointers intact without duplicating!
      const japanFacts = [
        "京都清水寺安排在上午看枫叶",
        "大阪道顿堀想吃章鱼烧和豚骨拉面",
        "东京秋叶原打算逛手办店和中古相机",
        "奈良公园想给小鹿喂鹿仙贝",
        "箱根预订了带私汤的温泉旅馆",
        "河口湖清晨准备拍富士山倒影",
      ];
      for (const f of japanFacts) {
        mem.remember("acc1", "dm:bob", f, { topic: "japan" });
      }
      // Consecutive writes #7 and #8 to already-spilled topic 'japan'
      mem.remember("acc1", "dm:bob", "冬天计划去北海道札幌看雪祭", {
        topic: "japan",
      });
      mem.remember("acc1", "dm:bob", "交通准备提前买新干线周游券", {
        topic: "japan",
      });
      // Unrelated write to MEMORY.md must NOT drop `- → topics/japan.md` pointer!
      mem.remember("acc1", "dm:bob", "平时喜欢周末打羽毛球");

      const bobFiles = mem.readEditableFiles("acc1", "dm:bob");
      assert.ok(
        bobFiles.memoryMd.includes("→ topics/japan.md"),
        "Spilled topic pointer must survive subsequent writes",
      );
      assert.ok(bobFiles.memoryMd.includes("打羽毛球"));
      assert.equal(
        bobFiles.memoryMd.includes("京都清水寺"),
        false,
        "Spilled topic facts must not duplicate in MEMORY.md",
      );
      assert.equal(
        bobFiles.memoryMd.includes("北海道札幌看雪祭"),
        false,
        "Subsequent writes to spilled topic must go only to topics/japan.md",
      );
      assert.equal(bobFiles.memoryMd.includes("新干线周游券"), false);
      assert.ok(bobFiles.topics["japan.md"]?.includes("京都清水寺"));
      assert.ok(bobFiles.topics["japan.md"]?.includes("北海道札幌看雪祭"));
      assert.ok(bobFiles.topics["japan.md"]?.includes("新干线周游券"));
      // FTS5 recall hits newly added spilled-topic facts immediately!
      assert.ok(
        mem
          .recall("acc1", "dm:bob", "北海道札幌看雪祭")
          .some((s) => s.text.includes("北海道")),
      );

      // N5: pruneAllConversations removes >30-day raw entries while keeping newest 12 tail lines
      for (let i = 1; i <= 20; i += 1) {
        const oldTs =
          i <= 8
            ? new Date(nowMs - 40 * 86_400_000).toISOString()
            : new Date(nowMs - 1 * 86_400_000).toISOString();
        mem.appendInbound("acc1", "dm:alice", {
          ...makeMsg(i, `raw-${i}`),
          sentAt: oldTs,
        });
      }
      const removed = mem.pruneAllConversations("acc1", 30);
      assert.equal(removed, 8);
      assert.equal(mem.readRawLines("acc1", "dm:alice").length, 12);
    } finally {
      mem.closeAll();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});

describe("Phase 1 Medium Hardening: CostGuard reservations/validation/local-day & FTS error surfacing", () => {
  it("handles corrupt cost JSON safely, rolls over by local timezone, and prevents concurrent budget overshoot via tryReserve", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p1-cost-"));
    try {
      // 2026-12-11T00:30:00+08:00 is 2026-12-10T16:30:00Z in UTC -> local day MUST be 2026-12-11!
      const localMidnightPlus30m = Date.parse("2026-12-11T00:30:00+08:00");
      const guard = new CostGuard({
        homeDir: tmp,
        config: { dailyBudgetUsd: 0.1, dailyCallCap: 1, utcOffsetHours: 8 },
        now: () => localMidnightPlus30m,
      });

      // Write corrupted JSON with NaN/null fields
      const usageFile = path.join(tmp, "accounts", "acc1", "cost-usage.json");
      fs.mkdirSync(path.dirname(usageFile), { recursive: true });
      fs.writeFileSync(
        usageFile,
        JSON.stringify({
          date: "2026-12-11",
          calls: "corrupt",
          spentUsd: null,
          byScope: "bad",
        }),
        "utf8",
      );

      const loaded = guard.getDailyUsage("acc1");
      assert.equal(loaded.date, "2026-12-11");
      assert.equal(loaded.calls, 0);
      assert.equal(loaded.spentUsd, 0);

      // Concurrent reservation blocks 2nd call while 1st is in-flight
      const r1 = guard.tryReserve("acc1", 0.001);
      assert.ok(r1);
      const r2 = guard.tryReserve("acc1", 0.001);
      assert.equal(
        r2,
        null,
        "Second concurrent call must be blocked by dailyCallCap=1 reservation",
      );
      guard.recordUsage(
        "acc1",
        "test",
        { promptTokens: 100, completionTokens: 50 },
        r1,
      );
      assert.equal(guard.getDailyUsage("acc1").calls, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("surfaces MemoryIndexError on broken FTS table instead of silently returning []", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p1-fts-err-"));
    const dbPath = path.join(tmp, "index.sqlite");
    const idx = new SqliteMemoryIndex(dbPath);
    try {
      // Force creation, then drop virtual table directly to simulate corruption
      idx.needsReindex("/fake/file.md", 1);
      const internalDb = (idx as unknown as { db: { exec(s: string): void } })
        .db;
      internalDb.exec("DROP TABLE memory_fts;");
      assert.throws(
        () => idx.search("dm:alice", "花生过敏"),
        (err: unknown) =>
          err instanceof MemoryIndexError &&
          err.code === "sqlite_corrupt_or_io",
      );
    } finally {
      idx.close();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});

describe("CompanionService hardening: backlog mood, compaction logs, proactive group switches", () => {
  it("does not let backlog replay mutate current mood (P1-6)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-backlog-mood-"));
    const companion = new CompanionService({ homeDir: tmp });
    try {
      const before = await companion.getMood("acc1");
      await companion.recordInbound("acc1", "dm:alice", {
        ...makeMsg(1, "真讨厌你，滚开，烦死了"),
        isBacklog: true,
      });
      const afterBacklog = await companion.getMood("acc1");
      assert.equal(afterBacklog.value, before.value);
      await companion.recordInbound("acc1", "dm:alice", {
        ...makeMsg(2, "真讨厌你，滚开，烦死了"),
      });
      const afterFresh = await companion.getMood("acc1");
      assert.ok(afterFresh.value < before.value);
    } finally {
      companion.shutdown();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("logs every summarize result and never swallows background compaction errors", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-compact-log-"));
    const logs: Array<{ level: string; scope: string; message: string }> = [];
    let mode: "fail" | "ok" = "fail";
    const companion = new CompanionService({
      homeDir: tmp,
      compactThresholdMessages: 2,
      backgroundLlmProvider: () => ({
        async complete() {
          if (mode === "fail") throw new Error("provider down");
          return {
            text: JSON.stringify({
              summary: "日志测试摘要",
              facts: [],
              reminders: [],
            }),
          };
        },
      }),
      onLog: (entry) => {
        logs.push({
          level: entry.level,
          scope: entry.scope,
          message: entry.message,
        });
      },
    });
    try {
      for (let i = 1; i <= 15; i += 1) {
        companion.memory.appendInbound(
          "acc1",
          "dm:alice",
          makeMsg(i, `日志消息${i}`),
        );
      }
      const failed = await companion.summarize("acc1", "dm:alice", {
        force: true,
      });
      assert.equal(failed.status, "failed_llm");
      assert.ok(
        logs.some(
          (l) =>
            l.scope === "memory" &&
            l.level === "error" &&
            l.message.includes("failed_llm"),
        ),
      );

      mode = "ok";
      const ok = await companion.summarize("acc1", "dm:alice", {
        force: true,
      });
      assert.equal(ok.status, "compacted");
      assert.ok(
        logs.some(
          (l) =>
            l.scope === "memory" &&
            l.level === "info" &&
            l.message.includes("compacted"),
        ),
      );

      // Background auto failure through recordInbound must also be logged.
      companion.memory.appendInbound("acc1", "dm:bob", {
        ...makeMsg(1, "新会话"),
        conversationRef: "bob",
      });
      companion.memory.appendInbound("acc1", "dm:bob", {
        ...makeMsg(2, "新会话2"),
        conversationRef: "bob",
      });
      mode = "fail";
      for (let i = 3; i <= 17; i += 1) {
        companion.memory.appendInbound("acc1", "dm:bob", {
          ...makeMsg(i, `bob消息${i}`),
          conversationRef: "bob",
        });
      }
      await companion.recordInbound("acc1", "dm:bob", {
        ...makeMsg(18, "bob最后"),
        conversationRef: "bob",
      });
      const deadline = Date.now() + 2000;
      while (
        !logs.some(
          (l) =>
            l.scope === "memory" &&
            l.level === "error" &&
            l.message.includes("failed_llm") &&
            l.message.includes("dm:bob"),
        ) &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.ok(
        logs.some(
          (l) =>
            l.scope === "memory" &&
            l.message.includes("failed_llm") &&
            l.message.includes("dm:bob"),
        ),
      );
    } finally {
      companion.shutdown();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("gates room reminders by allowGroupProactive and room silence by allowGroupSilence across all 4 combinations (P1-3)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-group-switches-"));
    try {
      for (const allowGroupProactive of [false, true]) {
        for (const allowGroupSilence of [false, true]) {
          const accId = `acc-${allowGroupProactive}-${allowGroupSilence}`;
          let nowMs = Date.parse("2026-12-11T10:00:00+08:00");
          const engine = new ProactiveEngine({
            homeDir: tmp,
            config: {
              quietHours: "23:00-08:00",
              idleMinutes: 60,
              allowGroupProactive,
              allowGroupSilence,
              utcOffsetHours: 8,
            },
            now: () => nowMs,
          });
          engine.recordUserActivity(accId, "room:88");
          engine.addReminder(accId, "room:88", {
            text: "群提醒",
            dueAt: new Date(nowMs + 5 * 60_000).toISOString(),
          });
          nowMs += 65 * 60_000;
          const reminderTriggers = engine
            .evaluateAccount(accId, true)
            .filter((t) => t.conversationKey === "room:88");
          assert.equal(
            reminderTriggers.some((t) => t.kind === "reminder"),
            allowGroupProactive,
            `reminder for proactive=${allowGroupProactive} silence=${allowGroupSilence}`,
          );
          if (!allowGroupProactive) {
            assert.equal(
              reminderTriggers.some((t) => t.kind === "silence"),
              allowGroupSilence,
              `silence for proactive=${allowGroupProactive} silence=${allowGroupSilence}`,
            );
          }

          // Silence-only check on a fresh conversation/engine state.
          const silAcc = `sil-${allowGroupProactive}-${allowGroupSilence}`;
          nowMs = Date.parse("2026-12-11T10:00:00+08:00");
          engine.recordUserActivity(silAcc, "room:99");
          nowMs += 65 * 60_000;
          const silTriggers = engine
            .evaluateAccount(silAcc, true)
            .filter((t) => t.conversationKey === "room:99");
          assert.equal(
            silTriggers.some((t) => t.kind === "silence"),
            allowGroupSilence,
            `silence-only for proactive=${allowGroupProactive} silence=${allowGroupSilence}`,
          );
          assert.equal(
            silTriggers.some((t) => t.kind === "reminder"),
            false,
          );
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("never auto-compacts backlog replay and suppresses mood/reminders on manual forced backlog compaction", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-backlog-compact-"));
    let llmCalls = 0;
    const companion = new CompanionService({
      homeDir: tmp,
      compactThresholdMessages: 1,
      backgroundLlmProvider: () => ({
        async complete() {
          llmCalls += 1;
          return {
            text: JSON.stringify({
              summary: "backlog摘要内容",
              facts: [{ text: "历史 backlog 事实", importance: 0.8 }],
              reminders: [
                {
                  text: "过期的历史提醒",
                  dueAt: new Date(Date.now() + 3_600_000).toISOString(),
                },
              ],
              moodDelta: {
                delta: -15,
                confidence: 0.9,
                reason: "history backlog",
                toneTag: "hurt",
              },
            }),
          };
        },
      }),
    });
    try {
      const beforeMood = await companion.getMood("acc1");
      for (let i = 1; i <= 15; i += 1) {
        await companion.recordInbound("acc1", "dm:alice", {
          ...makeMsg(i, `历史消息${i}`),
          isBacklog: true,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(
        llmCalls,
        0,
        "backlog replay must not auto-trigger compaction",
      );
      assert.equal(
        companion.memory.readEditableFiles("acc1", "dm:alice").summaryMd,
        "",
      );

      const forced = await companion.summarize("acc1", "dm:alice", {
        force: true,
      });
      assert.equal(forced.status, "compacted");
      assert.equal(llmCalls, 1);
      const files = companion.memory.readEditableFiles("acc1", "dm:alice");
      assert.match(files.summaryMd, /backlog摘要内容/);
      assert.match(files.memoryMd, /历史 backlog 事实/);
      const afterMood = await companion.getMood("acc1");
      assert.equal(afterMood.value, beforeMood.value);
      assert.equal(afterMood.level, beforeMood.level);
      assert.equal(afterMood.toneTag, beforeMood.toneTag);
      assert.equal(afterMood.reason, beforeMood.reason);
      const proactiveState = companion.proactive.getStateSnapshot("acc1");
      assert.equal(
        proactiveState.conversations["dm:alice"]?.reminders.length ?? 0,
        0,
      );
    } finally {
      companion.shutdown();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("suppresses mood/reminders on manual forced mixed backlog + live batch", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mixed-force-"));
    const companion = new CompanionService({
      homeDir: tmp,
      compactThresholdMessages: 1,
      backgroundLlmProvider: () => ({
        async complete() {
          return {
            text: JSON.stringify({
              summary: "混合批次摘要",
              facts: [{ text: "混合批次事实", importance: 0.8 }],
              reminders: [
                {
                  text: "混合批次提醒",
                  dueAt: new Date(Date.now() + 3_600_000).toISOString(),
                },
              ],
              moodDelta: {
                delta: -15,
                confidence: 0.9,
                reason: "mixed backlog",
                toneTag: "hurt",
              },
            }),
          };
        },
      }),
    });
    try {
      const beforeMood = await companion.getMood("acc1");
      for (let i = 1; i <= 5; i += 1) {
        await companion.recordInbound("acc1", "dm:alice", {
          ...makeMsg(i, `历史消息${i}`),
          isBacklog: true,
        });
      }
      await companion.recordInbound("acc1", "dm:alice", makeMsg(6, "日常记录"));
      const forced = await companion.summarize("acc1", "dm:alice", {
        force: true,
      });
      assert.equal(forced.status, "compacted");
      const files = companion.memory.readEditableFiles("acc1", "dm:alice");
      assert.match(files.summaryMd, /混合批次摘要/);
      assert.match(files.memoryMd, /混合批次事实/);
      const afterMood = await companion.getMood("acc1");
      assert.equal(afterMood.value, beforeMood.value);
      assert.equal(afterMood.level, beforeMood.level);
      assert.equal(afterMood.toneTag, beforeMood.toneTag);
      assert.equal(afterMood.reason, beforeMood.reason);
      const proactiveState = companion.proactive.getStateSnapshot("acc1");
      assert.equal(
        proactiveState.conversations["dm:alice"]?.reminders.length ?? 0,
        0,
      );
    } finally {
      companion.shutdown();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("suppresses mood/reminders on auto compacted mixed backlog + live batch", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mixed-auto-"));
    let llmCalls = 0;
    const companion = new CompanionService({
      homeDir: tmp,
      compactThresholdMessages: 4,
      backgroundLlmProvider: () => ({
        async complete() {
          llmCalls += 1;
          return {
            text: JSON.stringify({
              summary: "自动混合批次摘要",
              facts: [],
              reminders: [
                {
                  text: "自动混合批次提醒",
                  dueAt: new Date(Date.now() + 3_600_000).toISOString(),
                },
              ],
              moodDelta: {
                delta: -15,
                confidence: 0.9,
                reason: "mixed backlog auto",
                toneTag: "hurt",
              },
            }),
          };
        },
      }),
    });
    try {
      const beforeMood = await companion.getMood("acc1");
      for (let i = 1; i <= 3; i += 1) {
        await companion.recordInbound("acc1", "dm:alice", {
          ...makeMsg(i, `历史消息${i}`),
          isBacklog: true,
        });
      }
      for (let i = 4; i <= 16; i += 1) {
        await companion.recordInbound("acc1", "dm:alice", {
          ...makeMsg(i, `日常记录${i}`),
        });
      }
      const deadline = Date.now() + 2000;
      while (
        companion.memory.readEditableFiles("acc1", "dm:alice").summaryMd ===
          "" &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(llmCalls, 1);
      const files = companion.memory.readEditableFiles("acc1", "dm:alice");
      assert.match(files.summaryMd, /自动混合批次摘要/);
      const afterMood = await companion.getMood("acc1");
      assert.equal(afterMood.value, beforeMood.value);
      assert.equal(afterMood.level, beforeMood.level);
      assert.equal(afterMood.toneTag, beforeMood.toneTag);
      assert.equal(afterMood.reason, beforeMood.reason);
      const proactiveState = companion.proactive.getStateSnapshot("acc1");
      assert.equal(
        proactiveState.conversations["dm:alice"]?.reminders.length ?? 0,
        0,
      );
    } finally {
      companion.shutdown();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("maps unexpected summarize I/O failures to failed_llm with error logging", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-summarize-crash-"));
    const logs: Array<{ level: string; scope: string; message: string }> = [];
    const companion = new CompanionService({
      homeDir: tmp,
      onLog: (entry) => {
        logs.push({
          level: entry.level,
          scope: entry.scope,
          message: entry.message,
        });
      },
    });
    try {
      companion.memory.maybeCompact = async () => {
        throw new Error("disk full");
      };
      const result = await companion.summarize("acc1", "dm:alice", {
        force: true,
      });
      assert.equal(result.status, "failed_llm");
      assert.equal(result.compacted, false);
      assert.match(result.error ?? "", /disk full/);
      assert.ok(
        logs.some(
          (l) =>
            l.scope === "memory" &&
            l.level === "error" &&
            l.message.includes("failed_llm"),
        ),
      );
    } finally {
      companion.shutdown();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});

describe("CompanionService.buildContext", () => {
  it("keeps the batch being answered out of recentRawLines so the model reads it once", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-recent-raw-"));
    const companion = new CompanionService({ homeDir: tmp });
    try {
      const older = makeMsg(1, "在吗");
      const current = makeMsg(2, "在吗");
      // Two daemons on one home dir used to log the same message twice.
      await companion.recordInbound("acc1", "dm:alice", older);
      await companion.recordInbound("acc1", "dm:alice", older);
      await companion.recordInbound("acc1", "dm:alice", current);

      const context = await companion.buildContext({
        accountId: "acc1",
        selfDisplayName: "鱼小玖",
        conversationKey: "dm:alice",
        conversationType: "dm",
        conversationRef: "alice",
        messages: [current],
      });

      // Same text sent earlier stays: only the current message id is excluded.
      assert.deepEqual(context.recentRawLines, ["[alice] 在吗"]);
    } finally {
      companion.shutdown();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("includes full ISO timestamp, convSeq, and peer/me labels in raw recall fallback, ordered newest first with graceful fallback", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-raw-recall-"));
    const memory = new MemoryService({ homeDir: tmp });
    try {
      memory.appendInbound("acc1", "dm:alice", {
        ...makeMsg(10, "早上的火锅约定"),
        sentAt: "2026-12-27T01:05:00.000Z",
      });
      memory.appendOutbound("acc1", "dm:alice", {
        messageId: "m_11",
        conversationId: "c_alice",
        convSeq: "11",
        senderId: "acc1",
        clientMessageId: null,
        text: "晚上吃火锅没问题",
        sentAt: "2026-12-27T11:30:45.000Z",
        conversationType: "dm",
        conversationRef: "alice",
        replyTo: null,
      });
      memory.appendInbound("acc1", "dm:alice", {
        ...makeMsg(12, "那就八点火锅见"),
        sentAt: "2026-12-27T12:00:00.000Z",
      });
      // Different conversation & different account must stay isolated.
      memory.appendInbound("acc1", "dm:bob", {
        ...makeMsg(1, "Bob的火锅", "bob"),
        sentAt: "2026-12-27T12:05:00.000Z",
      });
      memory.appendInbound("acc2", "dm:alice", {
        ...makeMsg(1, "acc2的火锅"),
        sentAt: "2026-12-27T12:06:00.000Z",
      });

      const hits = memory.recall("acc1", "dm:alice", "火锅", 6);
      assert.equal(hits.length, 3);
      assert.equal(hits[0].source, "raw");
      assert.equal(
        hits[0].text,
        "[2026-12-27T12:00:00.000Z seq=12 peer] 那就八点火锅见",
      );
      assert.equal(
        hits[1].text,
        "[2026-12-27T11:30:45.000Z seq=11 me] 晚上吃火锅没问题",
      );
      assert.equal(
        hits[2].text,
        "[2026-12-27T01:05:00.000Z seq=10 peer] 早上的火锅约定",
      );

      // Legacy/partial raw JSONL lines missing ts, convSeq, or text degrade cleanly without crashing.
      const rawPath = memory.getConvPaths("acc1", "dm:alice").rawFile;
      fs.appendFileSync(
        rawPath,
        `${[
          JSON.stringify({
            dir: "in",
            messageId: "m_13",
            text: "缺时间缺序号火锅",
          }),
          JSON.stringify({
            dir: "out",
            messageId: "m_14",
            ts: "2026-12-27T13:00:00.000Z",
            text: "只有时间火锅",
          }),
          JSON.stringify({ dir: "in", messageId: "m_bad" }),
        ].join("\n")}\n`,
        "utf8",
      );
      const degraded = memory.recall("acc1", "dm:alice", "火锅", 10);
      assert.equal(degraded.length, 5);
      assert.equal(
        degraded[0].text,
        "[2026-12-27T13:00:00.000Z me] 只有时间火锅",
      );
      assert.equal(degraded[1].text, "[peer] 缺时间缺序号火锅");
      assert.ok(degraded.every((s) => !s.text.includes("undefined")));
    } finally {
      memory.closeAll();
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});
