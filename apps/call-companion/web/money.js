// What is left to pay a call with, as far as it can be known. Volcano is asked by the native window (host/Balance.cs);
// OpenAI tells nobody, so there it is what the user typed in, less the estimates of the calls since.
import { tellHost } from "./host.js";

const LOW_MINUTES = 5;
const MANY_MINUTES = 600;
const ENOUGH_S = 30; // before the characters of a call say how many there are in a minute
const $ = (id) => document.getElementById(id);
const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

let known = { openai: null, volcano: null, canAsk: false };
let minutes = null; // that the balance is good for, by estimate
let warned = false;

const dollars = (value) => `$${Math.max(0, value).toFixed(2)}`;
const yuan = (value) => `¥${value.toFixed(2)}`;

$("openai-left").onchange = () => {
  const { value } = $("openai-left");
  if (value !== "" && !$("openai-left").checkValidity()) return $("openai-left").reportValidity();
  tellHost("type-balance", { amount: value === "" ? null : Number(value) });
};
$("billing-ask").onclick = () => {
  setText("volcano-left", "正在查…");
  tellHost("ask-balance");
};
$("billing-set").onclick = () => tellHost("set-billing-key");
$("billing-delete").onclick = () => tellHost("delete-billing-key");

/** The settings. message: { openai: { left, at } or null, volcano: { left, at } or { problem, at } or null, canAsk } */
export function show(message) {
  known = message;
  const { openai, volcano, canAsk } = known;
  if (document.activeElement !== $("openai-left")) $("openai-left").value = openai ? Math.max(0, openai.left).toFixed(2) : "";
  setText("openai-left-about", openai ? `${openai.at} 填的，之后每次通话按估算扣掉。充值或在别处用过，就按账单页重新填。` : "OpenAI 不提供查询余额的接口。照账单页填一次，通话时就能看到大约还剩多少。");
  setText("volcano-left", !canAsk ? "没有设置" : !volcano ? "还没有查" : volcano.problem ? "没查到" : `${yuan(volcano.left)}（${volcano.at} 查的）`);
  setText("volcano-left-about", canAsk && volcano?.problem ? `${volcano.problem}。通话不受影响。` : "是账户的可用余额，通话中每分钟查一次。不包括资源包，扣费也可能晚一些才算进去。");
  setText("billing-set", canAsk ? "更换查询密钥…" : "设置查询密钥…");
  $("billing-ask").hidden = $("billing-delete").hidden = !canAsk;
}

export function begin() {
  minutes = null;
  warned = false;
}

const enough = () => (minutes === null ? "" : minutes >= MANY_MINUTES ? "，够 10 小时以上" : `，约够 ${Math.floor(minutes)} 分钟`);

/** One line for the call: what it has cost, what is left, and for how long. */
export function inCall(type, seconds, characters, sharing) {
  const total = seconds.audio + seconds.video;
  const parts = [type.unpriced ?? `已用约 ${type.cost(seconds, characters)}`];
  const left = [];
  if (type.dollars && known.openai) {
    const rest = known.openai.left - type.dollars(seconds);
    left.push(rest / type.dollarsAMinute(sharing));
    parts.push(`OpenAI 余额约 ${dollars(rest)}（估算）`);
  }
  if (type.yuan && known.canAsk && known.volcano) {
    const { left: rest, at, problem } = known.volcano;
    // Billed later, so this call may not be in it yet.
    const rate = type.yuanAMinute?.(sharing) ?? (total > ENOUGH_S ? (type.yuan(seconds, characters) / total) * 60 : 0);
    if (!problem && rate > 0) left.push((rest - type.yuan(seconds, characters)) / rate);
    parts.push(problem ? "火山余额没查到" : `火山余额 ${yuan(rest)}（${at} 查的）`);
  }
  minutes = left.length ? Math.max(0, Math.min(...left)) : null;
  return parts.join(" · ") + enough();
}

export function more(type) {
  if (type.yuan && known.canAsk && known.volcano?.problem) return `火山余额没查到：${known.volcano.problem}`;
  if (type.dollars && !known.openai) return "想看大约还剩多少，可以在通话设置里填 OpenAI 余额。";
  return type.yuan && !known.canAsk ? "想看火山引擎余额，可以在通话设置里设置查询密钥。" : "";
}

/** What to say, once a call, when it won't last much longer. The call itself goes on. */
export function low() {
  if (warned || minutes === null || minutes >= LOW_MINUTES) return "";
  warned = true;
  return `按估算，余额大约还够 ${Math.floor(minutes)} 分钟`;
}

export function after(type) {
  const parts = [];
  if (type.dollars && known.openai) parts.push(`OpenAI 约 ${dollars(known.openai.left)}（估算）`);
  if (type.yuan && known.canAsk && known.volcano) parts.push(known.volcano.problem ? "火山引擎没查到" : `火山引擎 ${yuan(known.volcano.left)}（${known.volcano.at} 查的，这次可能还没算进去）`);
  return parts.join("；");
}
