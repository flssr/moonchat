import { createHash } from "node:crypto";
import { splitOutboundText } from "./text-splitter.js";

export interface BuiltinSticker {
  /** Asset name in Biz `BuiltinStickers.NAMES`; the wire id is derived from it. */
  asset: string;
  /** Name the agent reads and writes, since the model cannot see the picture. */
  name: string;
  meaning: string;
}

export const BUILTIN_STICKERS: readonly BuiltinSticker[] = [
  { asset: "01-happy", name: "开心", meaning: "高兴、期待" },
  { asset: "02-laugh", name: "大笑", meaning: "笑出眼泪、太好笑了" },
  { asset: "03-love", name: "爱心", meaning: "抱着爱心，喜欢、爱你" },
  { asset: "04-hello", name: "打招呼", meaning: "挥手，你好、再见" },
  { asset: "05-thanks", name: "感谢", meaning: "双手合十，谢谢、拜托" },
  { asset: "06-shy", name: "害羞", meaning: "捂脸脸红、不好意思" },
  { asset: "07-sad", name: "难过", meaning: "抱膝含泪，低落、委屈" },
  { asset: "08-cry", name: "大哭", meaning: "嚎啕大哭、崩溃" },
  { asset: "09-annoyed", name: "生气", meaning: "抱臂鼓气、不满" },
  { asset: "10-surprised", name: "惊讶", meaning: "吓一跳、没想到" },
  { asset: "11-confused", name: "疑惑", meaning: "歪头问号、没听懂" },
  { asset: "12-sleepy", name: "犯困", meaning: "裹被子打哈欠，困了、晚安" },
  { asset: "13-thinking", name: "思考", meaning: "托下巴，让我想想" },
  { asset: "14-facepalm", name: "无奈", meaning: "扶额流汗，哭笑不得" },
  { asset: "15-sorry", name: "抱歉", meaning: "低头鞠躬、对不起" },
  { asset: "16-cheer", name: "加油", meaning: "举拳打气、庆祝" },
];

/** Mirrors Java `UUID.nameUUIDFromBytes`, which Biz uses to derive built-in sticker ids. */
export function builtinStickerId(asset: string): string {
  const hash = createHash("md5")
    .update(`mondchat:builtin-sticker:${asset}`)
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  return hash
    .toString("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

const NAME_BY_ID = new Map(
  BUILTIN_STICKERS.map((s) => [builtinStickerId(s.asset), s.name]),
);
const ID_BY_NAME = new Map([...NAME_BY_ID].map(([id, name]) => [name, id]));

const WIRE_MARKER =
  /^\[sticker:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]$/;
// Models often swap in full-width punctuation when writing Chinese.
const NAMED_MARKER = /[[【]表情[:：]([^\]】\n]{1,20})[\]】]/g;

/** Turns a wire sticker message into the named form agents understand; other text is unchanged. */
export function describeStickerText(text: string): string {
  const id = WIRE_MARKER.exec(text.trim())?.[1];
  if (!id) return text;
  return `[表情:${NAME_BY_ID.get(id) ?? "自定义图片"}]`;
}

/**
 * Splits agent text into sendable messages. Clients only render a sticker when it is the whole
 * message, so each named marker becomes its own chunk. Unknown names are dropped and reported.
 */
export function splitOutboundMessages(text: string): {
  chunks: string[];
  unknownStickers: string[];
} {
  const chunks: string[] = [];
  const unknownStickers: string[] = [];
  let start = 0;
  for (const match of text.matchAll(NAMED_MARKER)) {
    chunks.push(...splitOutboundText(text.slice(start, match.index)));
    start = match.index + match[0].length;
    const name = match[1].trim();
    const id = ID_BY_NAME.get(name);
    if (id) chunks.push(`[sticker:${id}]`);
    else unknownStickers.push(name);
  }
  chunks.push(...splitOutboundText(text.slice(start)));
  return { chunks, unknownStickers };
}
