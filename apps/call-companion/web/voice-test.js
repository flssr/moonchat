// Volcano's voice without GPT-Live and the microphone: fixed sentences take the same way as in a call, at the same pace.
import { onHostMessage, tellHost } from "./host.js";
import { Speech } from "./speech.js";

const CHARACTER_MS = 200; // about how fast GPT-Live's text comes
const BEFORE_MS = 1000; // the user speaks before each reply
const LAST_WAIT_MS = 8000;

// [seconds nobody speaks before it, reply]. Short ones, numbers, a sentence without a comma, and 20 s of silence.
const REPLIES = [
  [1, "好的，我们来试一下声音。今天天气不错，很适合出去走一走。"],
  [2, "嗯，明白。"],
  [3, "当然可以！先把水烧开，再放面条，煮三分钟就好了。"],
  [20, "说得对，其实很多事情慢慢来就好。不用着急，先把最重要的那一件做完，剩下的明天再说。"],
  [4, "价格是128元，明天下午3点半以前都有效。"],
  [8, "我觉得这个想法很不错我们可以先从最简单的部分开始做起。"],
  [2, "没问题，那我们下次再聊，祝你今天过得开心。晚安！"],
];
export const CHARACTERS = REPLIES.reduce((sum, [, text]) => sum + text.length, 0);
export const SECONDS = Math.round(REPLIES.reduce((sum, [pause, text]) => sum + pause + BEFORE_MS / 1000 + (text.length * CHARACTER_MS) / 1000, 0));

/** progress(text) is called along the way. Returns { stop, done }, done with { lines, details } or null if it was stopped. */
export function testVoice({ silent, progress, faster = 1 }) {
  const speech = new Speech(silent);
  speech.release();
  let problem = "";
  let stop;
  const stopped = new Promise((resolve) => { stop = () => resolve(true); });
  const stopListening = onHostMessage((message) => {
    if (message.type === "speech-failed") {
      problem = message.error;
      stop();
    } else speech.onMessage(message);
  });
  // True if it was stopped meanwhile.
  const pause = (ms) => Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, ms, false))]);
  const run = async () => {
    tellHost("speech-test");
    let at = 0; // on the timeline of the text
    for (const [i, [quiet, text]] of REPLIES.entries()) {
      progress(`第 ${i + 1} / ${REPLIES.length} 句${quiet > 9 ? `，先安静 ${quiet} 秒` : ""}`);
      if (await pause((quiet * 1000) / faster)) return;
      speech.soon();
      if (await pause(BEFORE_MS / faster)) return;
      const from = at + quiet * 1000 + BEFORE_MS;
      at = from + text.length * CHARACTER_MS;
      for (const [n, character] of [...text].entries()) {
        speech.say({ delta: character, start_ms: from + n * CHARACTER_MS, end_ms: from + (n + 1) * CHARACTER_MS });
        if (await pause(CHARACTER_MS / faster)) return;
      }
    }
    const until = performance.now() + LAST_WAIT_MS;
    do { if (await pause(200)) return; } while (performance.now() < until && !speech.finished);
  };
  const done = run().then(() => {
    const byUser = !problem && !speech.finished;
    speech.close(problem ? "火山引擎出错" : "停止测试");
    stopListening();
    tellHost("ended", { connected: true });
    const lines = speech.summary();
    if (problem) lines.unshift(problem);
    return { lines: [byUser ? "测试已停止" : "测试结束", ...lines], details: speech.silences() };
  });
  return { stop, done };
}
