import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ACCOUNT,
  AGENT,
  DM,
  OTHER_DM,
  OTHER_USER,
  startCallFixture,
  USER,
} from "./call-fixture.js";

type Fixture = Awaited<ReturnType<typeof startCallFixture>>;
type Reply = { status: number; body: Record<string, unknown> };

async function withFixture(
  run: (
    ctx: Fixture & {
      homeDir: string;
      callToken: string;
      request: (
        method: string,
        pathname: string,
        body?: unknown,
        token?: string,
      ) => Promise<Reply>;
    },
  ) => Promise<void>,
): Promise<void> {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-call-route-"));
  const fixture = await startCallFixture(homeDir);
  const accessFile = path.join(homeDir, "call-access.json");
  const access = JSON.parse(fs.readFileSync(accessFile, "utf8"));
  try {
    await run({
      ...fixture,
      homeDir,
      callToken: access.token,
      async request(method, pathname, body, token = access.token) {
        const res = await fetch(
          `http://${access.host}:${access.port}${pathname}`,
          {
            method,
            headers: {
              "content-type": "application/json",
              ...(token ? { "x-jk-token": token } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          },
        );
        return {
          status: res.status,
          body: (await res.json()) as Record<string, unknown>,
        };
      },
    });
  } finally {
    await fixture.daemon.stop();
    assert.equal(fs.existsSync(accessFile), false, "removed on stop");
    fs.rmSync(homeDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 80,
    });
  }
}

const CONTEXT = `/api/call/context?agent=${AGENT}&user=${USER}`;
const RECORD = {
  agent: AGENT,
  user: USER,
  callId: "0f0f0f0f-call-1",
  startedAt: "2026-12-28T12:00:00.000Z",
  seconds: 200,
  summary: "聊了面试，约好周末去观星。",
  facts: ["用户周五要去第二轮面试"],
  mood: { delta: 6, toneTag: "touched", reason: "聊得很开心" },
};

describe("Call routes", () => {
  it("gives the context of exactly one private chat", async () => {
    await withFixture(async ({ request }) => {
      const { status, body } = await request("GET", CONTEXT);
      assert.equal(status, 200);
      assert.equal(body.displayName, "小满");
      assert.match(JSON.stringify(body.persona), /喜欢观星/);
      assert.ok((body.facts as string[]).includes("用户养了一只叫团子的橘猫"));
      const recent = body.recent as { dir: string; text: string }[];
      assert.deepEqual(
        recent.map((line) => line.dir),
        ["in", "out", "in"],
      );
      assert.ok(Date.parse(body.lastMessageAt as string) < Date.now());
      assert.doesNotMatch(JSON.stringify(body), /鞋盒/);

      const without = await request("GET", `${CONTEXT}&memory=off`);
      assert.deepEqual(Object.keys(without.body), ["displayName", "persona"]);

      const other = await request(
        "GET",
        `/api/call/context?agent=${AGENT}&user=${OTHER_USER}`,
      );
      assert.match(JSON.stringify(other.body), /鞋盒/);
      assert.doesNotMatch(JSON.stringify(other.body), /团子|面试/);
    });
  });

  it("recalls only from that chat", async () => {
    await withFixture(async ({ request }) => {
      const ask = (query: string) =>
        request("POST", "/api/call/recall", {
          agent: AGENT,
          user: USER,
          query,
        });
      const found = (await ask("团子最近怎么样")).body.snippets as string[];
      assert.ok(found.length <= 4 && found.some((s) => s.includes("团子")));
      const secret = await ask("鞋盒里的信");
      assert.doesNotMatch(JSON.stringify(secret.body), /鞋盒/);
    });
  });

  it("opens nothing but the call routes with the call token", async () => {
    await withFixture(async ({ request, callToken, controlToken }) => {
      assert.notEqual(callToken, controlToken);
      assert.equal((await request("GET", CONTEXT, undefined, "")).status, 401);
      assert.equal(
        (await request("GET", CONTEXT, undefined, "wrong")).status,
        401,
      );
      for (const pathname of ["/api/status", "/api/accounts", "/api/config"]) {
        assert.equal((await request("GET", pathname)).status, 401, pathname);
      }
      assert.equal(
        (await request("GET", CONTEXT, undefined, controlToken)).status,
        200,
      );
    });
  });

  it("rejects unknown agents and malformed input", async () => {
    await withFixture(async ({ request, daemon }) => {
      const unknown = `/api/call/context?agent=100000999&user=${USER}`;
      assert.equal((await request("GET", unknown)).status, 404);
      const traversal = `/api/call/context?agent=${AGENT}&user=../x`;
      assert.equal((await request("GET", traversal)).status, 400);
      const bad = [
        { callId: "x" },
        { seconds: -1 },
        { seconds: 1.5 },
        { startedAt: "yesterday" },
        { summary: "" },
        { summary: "长".repeat(401) },
        { facts: Array(9).fill("事实") },
        { facts: [5] },
        { mood: { delta: "much" } },
      ];
      for (const change of bad) {
        const res = await request("POST", "/api/call/record", {
          ...RECORD,
          ...change,
        });
        assert.equal(res.status, 400, JSON.stringify(change).slice(0, 60));
      }
      const huge = { ...RECORD, summary: "x".repeat(40_000) };
      const res = await request("POST", "/api/call/record", huge).catch(
        () => null,
      );
      assert.ok(res === null || res.status === 413);
      assert.equal(
        daemon.companion!.memory.readRawLines(ACCOUNT, DM).length,
        3,
      );
    });
  });

  it("stores a call once, in its chat only, where the chat sees it", async () => {
    await withFixture(async ({ request, daemon, resets }) => {
      const { memory, mood } = daemon.companion!;
      const moodBefore = mood.getSnapshot(ACCOUNT).value;
      const first = await request("POST", "/api/call/record", RECORD);
      assert.deepEqual(first.body, { ok: true, stored: true });
      const again = await request("POST", "/api/call/record", RECORD);
      assert.deepEqual(again.body, { ok: true, stored: false });

      const lines = memory.readRawLines(ACCOUNT, DM);
      assert.equal(lines.length, 4);
      assert.match(
        lines[3].text,
        /^\[视频通话 2026-12-28 \d\d:00，3分20秒\] 聊了面试，约好周末去观星。$/,
      );
      assert.equal(lines[3].convSeq, "");
      assert.equal(lines[3].ts, "2026-12-28T12:03:20.000Z");
      assert.equal(memory.readRawLines(ACCOUNT, OTHER_DM).length, 0);
      assert.equal(mood.getSnapshot(ACCOUNT).value, moodBefore + 6);
      assert.deepEqual(resets, [DM]);

      const prompt = memory.buildPromptMemory(ACCOUNT, DM, "面试");
      assert.ok(prompt.facts.includes("用户周五要去第二轮面试"));
      assert.match(prompt.recentRawLines.at(-1) ?? "", /视频通话/);
      assert.deepEqual(prompt.callNews, [lines[3].text]);
    });
  });

  it("tells voice calls from video calls", async () => {
    await withFixture(async ({ request, daemon }) => {
      const { memory } = daemon.companion!;
      await request("POST", "/api/call/record", { ...RECORD, kind: "voice" });
      const text = memory.readRawLines(ACCOUNT, DM).at(-1)!.text;
      assert.match(text, /^\[语音通话 2026-12-28 \d\d:00，3分20秒\] 聊了面试/);
      assert.deepEqual(
        memory.buildPromptMemory(ACCOUNT, DM, "面试").callNews,
        [text],
        "remembered like any other call",
      );
    });
  });

  it("keeps calls as entries that can be changed and deleted", async () => {
    await withFixture(async ({ request, daemon }) => {
      const { memory } = daemon.companion!;
      await request("POST", "/api/call/record", RECORD);
      // Nearly the same words at another time are another call.
      await request("POST", "/api/call/record", {
        ...RECORD,
        callId: "0f0f0f0f-call-2",
        startedAt: "2026-12-28T15:30:00.000Z",
      });
      const { memoryMd } = memory.readEditableFiles(ACCOUNT, DM);
      const entries = memoryMd
        .split("\n")
        .filter((l) => l.includes("] [视频通话 "));
      assert.equal(entries.length, 2);

      memory.writeEditableFiles(ACCOUNT, DM, {
        memoryMd: memoryMd
          .replace(`${entries[0]}\n`, "")
          .replace(entries[1], entries[1].replace("周末", "下个月")),
      });
      const [first, second] = memory
        .readRawLines(ACCOUNT, DM)
        .slice(-2)
        .map((l) => l.text);
      assert.doesNotMatch(first, /面试|观星/, "deleted: only that it was");
      assert.match(second, /下个月去观星/);
      const found = JSON.stringify(memory.recall(ACCOUNT, DM, "周末去观星"));
      assert.doesNotMatch(found, /约好周末/);
    });
  });

  it("still compacts chat messages around a call", async () => {
    await withFixture(async ({ request, daemon }) => {
      await request("POST", "/api/call/record", RECORD);
      const { memory } = daemon.companion!;
      for (let i = 4; i < 70; i += 1) {
        memory.appendInbound(ACCOUNT, DM, {
          messageId: `m${i}`,
          conversationId: "c1",
          convSeq: String(i),
          senderId: USER,
          clientMessageId: null,
          text: `第 ${i} 条`,
          sentAt: new Date().toISOString(),
          unreadDelta: 1,
          conversationType: "dm",
          conversationRef: USER,
          replyTo: null,
        });
      }
      let asked = "";
      const llm = {
        complete: async (input: { messages: { content: string }[] }) => {
          asked = input.messages.map((m) => m.content).join("\n");
          return {
            text: JSON.stringify({ summary: "聊过面试", facts: [] }),
          };
        },
      };
      const result = await memory.maybeCompact(ACCOUNT, DM, llm);
      assert.equal(result.compacted, true);
      // 70 lines, of which the newest 12 stay raw and the call has no sequence.
      assert.equal(result.throughSeq, 57);
      const transcript = asked.slice(asked.indexOf("<new_messages"));
      assert.match(transcript, /视频通话.*面试/, "the call is summarized too");
    });
  });
});
