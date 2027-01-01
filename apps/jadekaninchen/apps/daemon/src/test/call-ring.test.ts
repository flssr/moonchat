import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type {
  CallRequestResult,
  ConversationKey,
  RuntimeTurnInput,
} from "@jadekaninchen/core";
import {
  buildConversationAgentsMd,
  buildTurnPromptText,
} from "@jadekaninchen/runtime-acp";
import {
  asksForCall,
  type CallState,
  DEFAULT_CALL_CONFIG,
  type RingOutcome,
  whyNotRing,
  withRing,
} from "../calls/call-policy.js";
import type {
  CallProgram,
  RingRequest,
  RingResult,
} from "../calls/call-program.js";
import {
  ACCOUNT,
  AGENT,
  DM,
  OTHER_USER,
  startCallFixture,
  USER,
} from "./call-fixture.js";

const HOUR = 3_600_000;
const NOON = new Date(2026, 11, 29, 12).getTime();

function state(...rings: [hoursAgo: number, RingOutcome, asked?: boolean][]) {
  const base: CallState = {
    config: { ...DEFAULT_CALL_CONFIG, enabled: true },
    owner: USER,
    rings: [],
    noneOn: null,
  };
  return rings.reduce(
    (now, [ago, outcome, asked = false]) =>
      withRing(now, { at: NOON - ago * HOUR, outcome, asked }),
    base,
  );
}
const why = (of: CallState, change = {}) =>
  whyNotRing(of, { ms: NOON, quiet: false, asked: false, ...change });

describe("When an agent may ring", () => {
  it("is off until the user turns it on", () => {
    const off = { ...state(), config: DEFAULT_CALL_CONFIG };
    assert.equal(why(off), "off");
    assert.equal(why(off, { asked: true }), "off");
    assert.equal(why(state()), null);
  });

  it("keeps the limits, except when the user asks for the call", () => {
    assert.equal(why(state([1, "answered"])), "too-soon");
    assert.equal(why(state([2.9, "declined"])), "too-soon");
    assert.equal(why(state([4, "declined"])), null);
    assert.equal(why(state([9, "declined"], [4, "missed"])), "refused-today");
    assert.equal(why(state([9, "answered"], [4, "answered"])), "enough-today");
    assert.equal(why(state([9, "answered", true], [4, "answered"])), null);
    assert.equal(why(state([20, "declined"], [18, "declined"])), null);
    assert.equal(why(state(), { quiet: true }), "quiet-hours");
    const all = state([9, "declined"], [1, "declined"]);
    assert.equal(why(all, { quiet: true, asked: true }), null);
  });

  it("stays silent for the rest of a day without calls", () => {
    const none = { ...state(), noneOn: "2026-12-29" };
    assert.equal(why(none), "none-today");
    assert.equal(why(none, { asked: true }), "none-today");
    assert.equal(why(none, { ms: NOON + 24 * HOUR }), null);
  });

  it("knows a request from other talk about calls", () => {
    for (const text of [
      "给我打电话",
      "你给我打个视频电话吧",
      "好无聊，打个电话给我呗",
      "来个视频通话吧",
      "can you call me?",
      "電話して",
    ]) {
      assert.equal(asksForCall(text), true, text);
    }
    for (const text of [
      "别给我打电话",
      "你不要再给我打视频了",
      "刚才谁给我打电话",
      "妈妈昨天给我打了电话",
      "你为什么给我打电话",
      "我去打电话",
      "don't call me",
      "今天好累",
    ]) {
      assert.equal(asksForCall(text), false, text);
    }
  });
});

class FakeProgram {
  exists = true;
  ready = true;
  rings: { agent: string; user: string; request: RingRequest }[] = [];
  results: RingResult[] = [];
  stamp() {
    return String(this.ready);
  }
  async query() {
    return { ready: this.ready, portrait: "a.webp" };
  }
  ring(agent: string, user: string, request: RingRequest) {
    this.rings.push({ agent, user, request });
    const result = this.results.shift() ?? "missed";
    const shows = ["answered", "declined", "missed", "none-today"];
    return {
      ringing: Promise.resolve(shows.includes(result)),
      result: Promise.resolve(result),
    };
  }
}

type Turn = RuntimeTurnInput;
type Fixture = Awaited<ReturnType<typeof startCallFixture>>;

async function withCalls(
  run: (
    ctx: Fixture & {
      program: FakeProgram;
      turns: Turn[];
      receive: (
        text: string,
        from?: Partial<{ sender: string; room: string; quoted: string }>,
      ) => Promise<Turn>;
      settle: () => Promise<void>;
      answers: CallRequestResult[];
    },
  ) => Promise<void>,
  behave: (turn: Turn) => Promise<void> = async () => {},
): Promise<void> {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-call-ring-"));
  const program = new FakeProgram();
  const turns: Turn[] = [];
  const answers: CallRequestResult[] = [];
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 60));
  const fixture = await startCallFixture(homeDir, {
    callProgram: program as unknown as CallProgram,
    random: () => 0,
    onTurn: async (turn) => {
      turns.push(turn);
      const { call } = turn.tools;
      if (call) {
        turn.tools.call = async (reason) => {
          const answer = await call(reason);
          answers.push(answer);
          return answer;
        };
      }
      await behave(turn);
    },
  });
  const { daemon, events } = fixture;
  let seq = 50;
  try {
    // Quiet hours that never apply, whatever time the test runs at.
    daemon.calls!.configure(ACCOUNT, {
      enabled: true,
      quietHours: "00:00-00:00",
    });
    daemon.calls!.followUpEveryMs = 10;
    daemon.calls!.prepare(ACCOUNT);
    await settle();
    await run({
      ...fixture,
      program,
      turns,
      answers,
      settle,
      async receive(text, { sender = USER, room, quoted } = {}) {
        seq += 1;
        const before = turns.length;
        events().onMessage?.({
          messageId: `r${seq}`,
          conversationId: "c1",
          convSeq: String(seq),
          senderId: sender,
          clientMessageId: null,
          text,
          sentAt: new Date().toISOString(),
          unreadDelta: 1,
          conversationType: room ? "room" : "dm",
          conversationRef: room ?? sender,
          replyTo: quoted
            ? { messageId: "q", senderId: AGENT, text: quoted }
            : null,
        });
        await settle();
        return turns[before];
      },
    });
  } finally {
    await fixture.daemon.stop();
    fs.rmSync(homeDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 80,
    });
  }
}

const callNow = async ({ tools }: Turn) => {
  await tools.call?.("想问问你面试怎么样");
};

describe("Agents and calls", () => {
  it("know about calls only in the chat with their owner", async () => {
    await withCalls(async ({ receive, program, daemon }) => {
      const own = await receive("在吗");
      const text = buildConversationAgentsMd(own.context);
      assert.match(text, /视频通话/);
      assert.match(text, /really you/);
      assert.match(text, /set up on their computer and work now/);
      assert.match(text, /not had a call with each other yet/);
      assert.match(text, /mondchat_call/);

      const other = await receive("在吗", { sender: OTHER_USER });
      assert.doesNotMatch(buildConversationAgentsMd(other.context), /通话/);
      assert.equal(other.tools.call, undefined);
      const room = await receive("@小满 在吗", { room: "7", quoted: "嗨" });
      assert.ok(room, "answers in the group");
      assert.doesNotMatch(buildConversationAgentsMd(room.context), /通话/);
      assert.equal(room.tools.call, undefined);

      program.ready = false;
      await receive("在吗");
      const later = await receive("在吗");
      const unready = buildConversationAgentsMd(later.context);
      assert.match(unready, /not set up completely/);
      assert.equal(later.tools.call, undefined);

      program.ready = true;
      daemon.calls!.configure(ACCOUNT, { enabled: false });
      await receive("在吗");
      const off = await receive("在吗");
      assert.equal(off.tools.call, undefined);
      assert.match(
        buildConversationAgentsMd(off.context),
        /cannot ring them yourself/,
      );
    });
  });

  it("learn of a call in the next turn, also in a running session", async () => {
    await withCalls(async ({ receive, daemon, url, controlToken }) => {
      const res = await fetch(`${url}/api/call/record`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-jk-token": controlToken,
        },
        body: JSON.stringify({
          agent: AGENT,
          user: USER,
          callId: "0f0f0f0f-call-1",
          startedAt: new Date(Date.now() - 100_000).toISOString(),
          seconds: 49,
          summary: "对方说想养一只兔子。",
        }),
      });
      assert.equal(res.status, 200);
      const { context } = await receive("刚刚聊得好开心");
      const agents = buildConversationAgentsMd(context);
      assert.match(agents, /last call: \d{4}-\d\d-\d\d \d\d:\d\d, 49秒/);
      assert.match(agents, /养一只兔子/, "also among the facts");
      for (const includeRecentHistory of [true, false]) {
        const prompt = buildTurnPromptText(context, { includeRecentHistory });
        assert.match(prompt, /视频通话 .*49秒\] 对方说想养一只兔子/);
      }
      daemon.companion!.memory.appendOutbound(ACCOUNT, DM, {
        messageId: "o1",
        conversationId: "c1",
        convSeq: "90",
        senderId: AGENT,
        clientMessageId: null,
        text: "我也是",
        sentAt: new Date().toISOString(),
        conversationType: "dm",
        conversationRef: USER,
        replyTo: null,
      });
      const next = await receive("嗯");
      assert.deepEqual(next.context.callNews, [], "said only once");
    });
  });

  it("ring at the owner's request, and take a refusal", async () => {
    await withCalls(
      async ({ receive, program, answers, turns, settle, sent, daemon }) => {
        program.results = ["declined"];
        await receive("给我打电话");
        await settle();
        assert.deepEqual(program.rings, [
          {
            agent: AGENT,
            user: USER,
            request: {
              name: "小满",
              portrait: "a.webp",
              reason: "想问问你面试怎么样",
              test: false,
            },
          },
        ]);
        assert.equal(answers[0].ringing, true);
        assert.equal(turns.length, 2, "one turn to take it in");
        const [, after] = turns;
        assert.match(after.context.messages[0].text, /对方不想接/);
        assert.equal(after.tools.call, undefined, "without calling again");
        assert.equal(sent.length, 1, "at most one message");
        const line = daemon
          .companion!.memory.readRawLines(ACCOUNT, DM)
          .find((l) => l.text.startsWith("[来电 "));
        assert.match(line!.text, /面试怎么样），对方不想接$/);

        // Unasked, the pause applies.
        await receive("今天好累");
        assert.equal(program.rings.length, 1);
        assert.match(answers[1].message, /not long ago/);

        program.results = ["none-today"];
        await receive("给我打电话吧");
        assert.equal(program.rings.length, 2);
        await receive("给我打电话吧");
        assert.equal(program.rings.length, 2);
        assert.match(answers[3].message, /no more calls today/);
      },
      async (turn) => {
        await callNow(turn);
        if (turn.context.isProactive) {
          await turn.tools.sendMessage({ text: "好，那打字聊" });
          await assert.rejects(turn.tools.sendMessage({ text: "哼" }));
        }
      },
    );
  });

  it("do not count a ring that nobody could see", async () => {
    await withCalls(async ({ receive, program, answers }) => {
      program.results = ["full-screen", "answered"];
      await receive("在吗");
      assert.equal(answers[0].ringing, false);
      assert.match(answers[0].message, /full screen/);
      await receive("在吗");
      assert.equal(answers[1].ringing, true);
    }, callNow);
  });

  it("never ring because of anybody or anything else", async () => {
    await withCalls(async ({ receive, program, daemon, turns, answers }) => {
      await receive("给我打电话", { sender: OTHER_USER });
      await receive("@小满 给我打电话", { room: "7", quoted: "嗨" });
      assert.equal(program.rings.length, 0);

      // A quoted request is not one: outside the limits it gets no exception.
      daemon.calls!.configure(ACCOUNT, { quietHours: "00:00-23:59" });
      await receive("哈哈", { quoted: "给我打电话" });
      assert.equal(program.rings.length, 0);
      assert.match(answers[0].message, /quiet time/);
      daemon.calls!.configure(ACCOUNT, { quietHours: "00:00-00:00" });

      // A reminder is made from memory.
      const { proactive } = daemon.companion!;
      proactive.updateAccountConfig(ACCOUNT, { quietHours: "00:00-00:00" });
      proactive.addReminder(ACCOUNT, DM as ConversationKey, {
        text: "马上给对方打电话",
        dueAt: new Date().toISOString(),
      });
      const before = turns.length;
      await daemon.runProactiveTick();
      assert.equal(turns.length, before + 1);
      assert.equal(turns[before].tools.call, undefined);
      assert.equal(program.rings.length, 0);
    }, callNow);
  });

  it("may choose a call when the chat has been quiet", async () => {
    await withCalls(async ({ receive, program, daemon, settle }) => {
      await receive("晚安");
      program.rings = [];
      const { proactive } = daemon.companion!;
      proactive.updateAccountConfig(ACCOUNT, {
        quietHours: "00:00-00:00",
        idleMinutes: 0,
      });
      const file = path.join(
        daemon.store.homeDir,
        "accounts",
        ACCOUNT,
        "call-state.json",
      );
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify({ ...saved, rings: [] }));
      program.results = ["answered"];
      assert.equal(await daemon.runProactiveTick(), 0);
      await settle();
      assert.equal(program.rings.length, 1);
      const [state] = Object.values(
        proactive.getStateSnapshot(ACCOUNT).conversations,
      );
      assert.equal(state.dailyCount, 1, "counts like a message");
    }, callNow);
  });

  it("are set and tried from the settings page", async () => {
    await withCalls(async ({ url, controlToken, program }) => {
      const ask = async (method: string, tail = "", body?: object) => {
        const res = await fetch(`${url}/api/accounts/${ACCOUNT}/calls${tail}`, {
          method,
          headers: {
            "content-type": "application/json",
            "x-jk-token": controlToken,
          },
          body: body && JSON.stringify(body),
        });
        const reply = (await res.json()) as {
          owner: string;
          result: string;
          config: Record<string, unknown>;
        };
        return { status: res.status, body: reply };
      };
      const { body } = await ask("GET");
      assert.equal(body.owner, USER);
      assert.equal(body.config.enabled, true);
      const saved = await ask("PUT", "", {
        enabled: false,
        quietHours: "22:00-09:30",
        maxPerDay: 99,
      });
      assert.deepEqual(saved.body.config, {
        enabled: false,
        quietHours: "22:00-09:30",
        maxPerDay: 5,
      });
      assert.equal((await ask("PUT", "", { quietHours: "25:00" })).status, 400);
      assert.equal((await ask("POST", "/test")).body.result, "ringing");
      assert.equal(program.rings[0].request.test, true);
      program.results = ["do-not-disturb"];
      const quiet = await ask("POST", "/test");
      assert.equal(quiet.body.result, "do-not-disturb");
    });
  });
});
