/** Offline stand-in for `claude -p` in stream-json mode, driven by MOCK_CLAUDE_MODE. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

const MODE = process.env.MOCK_CLAUDE_MODE ?? "normal";
const args = process.argv.slice(2);
const send = (message: unknown) =>
  process.stdout.write(`${JSON.stringify(message)}\n`);
const argAfter = (flag: string) => args[args.indexOf(flag) + 1];

if (args.includes("--version")) {
  process.stdout.write("2.1.358 (Claude Code)\n");
  process.exit(0);
}

const expand = (value: string) =>
  value.replace(/\$\{(\w+)\}/g, (_all, name) => process.env[name] ?? "");

async function callTool(
  name: string,
  toolArgs: Record<string, unknown>,
  times = 1,
): Promise<string[]> {
  const config = JSON.parse(argAfter("--mcp-config")).mcpServers.mondchat;
  const child = spawn(config.command, config.args, {
    env: Object.fromEntries(
      Object.entries(config.env as Record<string, string>).map(([k, v]) => [
        k,
        expand(v),
      ]),
    ),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = readline
    .createInterface({ input: child.stdout })
    [Symbol.asyncIterator]();
  const replies: string[] = [];
  for (let id = 1; id <= times; id += 1) {
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: toolArgs } })}\n`,
    );
    replies.push(String((await lines.next()).value));
  }
  child.kill();
  return replies;
}

const callSend = (text: string, times = 1) =>
  callTool("mondchat_send", { text }, times);
const callSummarize = () => callTool("mondchat_summarize", {});

function writeText(text: string): void {
  send({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "text_delta", text },
    },
  });
}

const finish = (extra: Record<string, unknown> = {}) =>
  send({ type: "result", subtype: "success", is_error: false, ...extra });

let turns = 0;

async function handleTurn(prompt: string): Promise<void> {
  turns += 1;
  send({
    type: "system",
    subtype: "init",
    session_id: "claude-session-1",
    tools: ["mcp__mondchat__mondchat_send", "mcp__mondchat__mondchat_unread"],
  });
  if (process.env.MOCK_CLAUDE_AUDIT_FILE) {
    fs.writeFileSync(
      process.env.MOCK_CLAUDE_AUDIT_FILE,
      JSON.stringify({
        args,
        env: process.env,
        turns,
        prompt,
        pid: process.pid,
        systemPrompt: fs.readFileSync(argAfter("--system-prompt-file"), "utf8"),
      }),
    );
  }
  if (MODE === "hang") return;
  if (MODE === "auth-error") {
    send({ type: "assistant", error: "authentication_failed", message: {} });
    finish({ is_error: true, result: "Not logged in · Please run /login" });
    return;
  }
  if (MODE === "unsent" && turns === 1) {
    writeText("忘了用工具");
    finish();
    return;
  }
  if (MODE === "flood" && turns === 1) {
    // The result only comes after the interrupt, like in the real CLI.
    await callSend("刷屏", 4);
    return;
  }
  if (!args.includes("--mcp-config")) {
    finish({
      result: ` 摘要：${prompt} `,
      usage: { input_tokens: 12, output_tokens: 3 },
    });
    return;
  }
  await callSend(`收到第${turns}条`);
  if (MODE === "slow-tool") await callSummarize();
  writeText("<silence/>");
  finish();
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "user") {
    void handleTurn(message.message.content[0].text);
    return;
  }
  if (message.type !== "control_request") return;
  send({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: message.request_id,
      response: {
        models: [
          { value: "default", resolvedModel: "claude-opus-5-6" },
          {
            value: "opus",
            resolvedModel: "claude-opus-5-6",
            displayName: "Opus",
            supportedEffortLevels: ["low", "high"],
          },
          {
            value: "haiku",
            resolvedModel: "claude-haiku-5-5",
            displayName: "Haiku",
          },
        ],
      },
    },
  });
  if (message.request.subtype === "interrupt") {
    finish({ subtype: "error_during_execution", is_error: true });
  }
});

if (args[0] === "auth") {
  const loggedIn = MODE !== "auth-error";
  send({ loggedIn, authMethod: loggedIn ? "api_key" : "none" });
  process.exit(loggedIn ? 0 : 1);
}
