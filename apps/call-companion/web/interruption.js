// Decides whether what the user says while the AI speaks is meant to stop it.

const STOP = /停(?![车电留])|别(说|讲|念|读)|不(要|用)(再)?(说|讲|念|读)|闭嘴|等(一)?[下等会]|打住|够了|安静|不对|不是|\b(stop|wait)\b/i;
const FILLER = /好的|是的|没错|知道了|明白了?|可以|真的|okay|ok|yeah|yes|uh|um|mm+|hm+|oh|[嗯啊哦噢喔呃额哎唉诶欸呀哈嘿哼唔喂对好是行吧呢吗了的]/gi;
const PUNCTUATION = /[\p{P}\p{S}\s]+/gu;

// 3 is the shortest usual question, 为什么. A Latin word counts as 2.
const ENOUGH = 3;
// Of someone who was already speaking when the reply began: mostly the end of their own sentence.
const ENOUGH_EARLY = 8;
const STOP_LENGTH = 8; // a stop word only counts in a short remark
const ECHO = 0.6; // so much of it was just said by the AI

const size = (text) => text.replace(/[a-z0-9']+/gi, "字字").replace(PUNCTUATION, "").length;

/**
 * "stop": a stop word. "speech": more than an interjection. Both interrupt.
 * "short": an interjection, or not enough yet. "echo": the AI's own words, back from the loudspeakers.
 */
export function judge(text, spoken, early = false) {
  const said = text.replace(PUNCTUATION, "").toLowerCase();
  const source = spoken.replace(PUNCTUATION, "").toLowerCase();
  const own = new Array(said.length).fill(true);
  for (let i = 0; i + 1 < said.length; i++) if (source.includes(said.slice(i, i + 2))) own[i] = own[i + 1] = false;
  const rest = [...said].filter((_, i) => own[i]).join("");
  const echo = said.length > 1 && rest.length <= said.length * (1 - ECHO);
  const words = echo ? rest : text;
  if (size(words) <= STOP_LENGTH && STOP.test(words)) return "stop";
  if (echo) return "echo";
  return size(text.replace(FILLER, "")) >= (early ? ENOUGH_EARLY : ENOUGH) ? "speech" : "short";
}
