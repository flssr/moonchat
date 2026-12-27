import { BUILTIN_STICKERS, type TurnContext } from "@jadekaninchen/core";

export function buildConversationAgentsMd(context: TurnContext): string {
  const lines: string[] = [
    "# Jadekaninchen Conversation Sandbox",
    "",
    `- Conversation: \`${context.conversationKey}\` (${context.conversationType})`,
    `- Account Display Name: ${context.selfDisplayName || context.accountId}`,
    "",
    "## Rules",
    "1. You are replying inside a single MondChat conversation. Use the injected MCP tools:",
    "   - `mondchat_unread`: read the incoming unread messages for this conversation.",
    "   - `mondchat_send`: send your reply to this conversation.",
    "2. Only text passed to `mondchat_send` reaches the chat. Anything you write as a normal answer is discarded and nobody sees it, so every reply, in every turn, needs a `mondchat_send` call. If you decide not to reply (especially in group chat), simply do NOT call it.",
    "3. Keep replies concise and natural for IM chat (MondChat enforces 500 UTF-16 code units per message).",
    "4. Host filesystem (`fs`) and `terminal` tools are disabled by policy. Do not attempt to access local files or other conversations.",
    "",
    "## Stickers",
    "MondChat has built-in stickers. `[表情:名字]` in a message is a sticker; use its meaning to understand the sender's feeling and respond to it.",
    "To send one, write the same marker in your `mondchat_send` text, e.g. `辛苦啦[表情:加油]`. It is delivered as a separate picture message.",
    "Send one on your own initiative when it fits the mood, at most one per reply, and not in every reply. A sticker alone is a valid reply. Only these names exist:",
    ...BUILTIN_STICKERS.map((s) => `- \`[表情:${s.name}]\`: ${s.meaning}`),
    "`[表情:自定义图片]` is a user's own sticker whose content you cannot see; do not guess it and do not send it.",
  ];

  if (context.persona?.content) {
    lines.push("", "## Persona", context.persona.content.trim());
  }
  if (context.mood && context.mood.level !== "normal") {
    lines.push(
      "",
      "## Mood Guidance",
      `<mood level="${context.mood.level}"${context.mood.toneTag ? ` tone="${context.mood.toneTag}"` : ""}${context.mood.reason ? ` reason="${context.mood.reason}"` : ""}>`,
      "Reflect this tone naturally without announcing your numeric mood score.",
      "</mood>",
    );
  }
  if (context.memorySummary) {
    lines.push(
      "",
      "## Memory Summary",
      '<memory data-only="true">',
      context.memorySummary.trim(),
      "</memory>",
    );
  }
  if (context.memoryFacts.length > 0) {
    lines.push(
      "",
      "## Key Facts",
      '<memory data-only="true">',
      ...context.memoryFacts.map((f) => `- ${f}`),
      "</memory>",
    );
  }

  return `${lines.join("\n")}\n`;
}

export function buildTurnPromptText(context: TurnContext): string {
  const formatted = context.messages
    .map((m) => {
      const replyPrefix = m.replyTo
        ? `[reply to ${m.replyTo.senderId}: "${m.replyTo.text.slice(0, 60)}"] `
        : "";
      return `- [${m.convSeq}] sender=${m.senderId} (msgId=${m.messageId}): ${replyPrefix}${m.text}`;
    })
    .join("\n");

  return [
    `New incoming MondChat message(s) in ${context.conversationKey}:`,
    formatted,
    "",
    "You may inspect details with `mondchat_unread`. To reply, call `mondchat_send`; text written outside that tool is never delivered.",
    "If no reply is needed, finish without calling `mondchat_send`.",
  ].join("\n");
}

export const UNSENT_REPLY_REMINDER = [
  "Your last answer was NOT delivered, because you did not call `mondchat_send`.",
  "If it was meant for the chat, call `mondchat_send` now with that reply.",
  "If you had decided not to reply, finish without calling any tool.",
].join("\n");
