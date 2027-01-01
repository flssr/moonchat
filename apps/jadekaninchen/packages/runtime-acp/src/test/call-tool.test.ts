import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { RuntimeToolHandlers } from "@jadekaninchen/core";
import { McpTurnBridge } from "../index.js";

const SERVER = fileURLToPath(new URL("../mcp-stdio-bin.js", import.meta.url));

interface Reply {
  result: {
    tools?: { name: string }[];
    content?: { text: string }[];
    isError?: boolean;
  };
}

/** Talks to the real MCP server, as the agent's program does. */
async function withServer(
  handlers: Partial<RuntimeToolHandlers>,
  enabled: boolean,
  run: (
    ask: (method: string, params?: object) => Promise<Reply>,
  ) => Promise<void>,
): Promise<void> {
  const bridge = new McpTurnBridge("dm:200");
  const url = await bridge.start();
  bridge.setActiveTurn(handlers as RuntimeToolHandlers);
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      JK_BRIDGE_URL: url,
      JK_BRIDGE_TOKEN: bridge.token,
      JK_CONV_KEY: "dm:200",
      JK_ENABLE_CALL_TOOL: enabled ? "1" : "",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = readline
    .createInterface({ input: child.stdout })
    [Symbol.asyncIterator]();
  let id = 0;
  try {
    await run(async (method, params = {}) => {
      id += 1;
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
      return JSON.parse((await lines.next()).value);
    });
  } finally {
    child.kill();
    await bridge.stop();
  }
}

const callWith = (reason: string) => ({
  name: "mondchat_call",
  arguments: { reason },
});

describe("mondchat_call", () => {
  it("reaches the daemon with its reason and brings the answer back", async () => {
    const reasons: string[] = [];
    const call = async (reason: string) => {
      reasons.push(reason);
      return { ringing: true, message: "It is ringing now." };
    };
    await withServer({ call }, true, async (ask) => {
      const { result } = await ask("tools/list");
      assert.ok(result.tools?.some((t) => t.name === "mondchat_call"));
      const answer = await ask("tools/call", callWith("想问问\n面试怎么样"));
      assert.match(answer.result.content?.[0].text ?? "", /ringing now/);
      assert.ok(!answer.result.isError);
      assert.ok((await ask("tools/call", callWith(" "))).result.isError);
    });
    assert.deepEqual(reasons, ["想问问 面试怎么样"]);
  });

  it("is not offered, and does nothing, where it isn't allowed", async () => {
    await withServer({}, false, async (ask) => {
      const { result } = await ask("tools/list");
      assert.ok(!result.tools?.some((t) => t.name === "mondchat_call"));
      const answer = await ask("tools/call", callWith("喂"));
      assert.ok(answer.result.isError);
    });
  });
});
