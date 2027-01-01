// Where the time goes between the user's last word and the first sound of the answer. Only numbers, no words.
// Doubao's docs give no times and no parameter for the end of speech, so the end of the user's voice is measured here.
import { describeDelays } from "./pcm.js";

const LOUD_PACKETS = 3; // of 20 ms in a row: shorter is a click
const LOWEST = 200; // of 32768, about -44 dBFS: the docs want background noise below that

export class ReplyTimes {
  constructor(ai = "豆包", hint = "（火山建议 -31.7 到 -23.9，至少 -37）") {
    Object.assign(this, { ai, hint });
    this.turns = [];
    this.floor = LOWEST;
    this.run = 0;
    this.levels = [];
    this.spokeAt = 0; // the end of the last packet with a voice in it
    this.recognizedAt = 0;
    this.releasedAt = 0;
    this.gap = 0;
  }

  /** Every packet of the microphone, 16-bit samples. */
  packet(samples, now = performance.now()) {
    if (this.packetAt) this.gap = Math.max(this.gap, now - this.packetAt);
    this.packetAt = now;
    let sum = 0;
    for (const v of samples) sum += v * v;
    const level = Math.sqrt(sum / samples.length);
    this.floor = Math.max(20, level < this.floor ? level : this.floor * 1.002); // doubles in 7 s, so it follows a noisier room
    this.run = level > Math.max(LOWEST, this.floor * 3) ? this.run + 1 : 0;
    if (this.run < LOUD_PACKETS) return;
    this.spokeAt = now;
    this.levels.push(level);
  }

  recognized(now = performance.now()) {
    const { turn } = this;
    // It may come after the answer has begun. Then it must not be counted for the next one.
    if (turn && !turn.recognized && this.spokeAt <= turn.created) turn.late = true;
    else this.recognizedAt = now;
  }

  created(now = performance.now()) {
    this.turn = { spoke: this.spokeAt, recognized: this.recognizedAt, created: now };
    this.spokeAt = this.recognizedAt = 0;
  }

  text(now = performance.now()) { if (this.turn) this.turn.text ??= now; }

  /** The first sound of an answer. ahead: seconds until the player gets to it. Returns whether it was the first. */
  sound(ahead, now = performance.now()) {
    const { turn } = this;
    if (!turn || turn.sound) return false;
    turn.sound = now;
    turn.heard = (this.releasedAt ? now : Infinity) + ahead * 1000;
    turn.ahead = ahead * 1000;
    this.turns.push(turn);
    return true;
  }

  /** The player was held until the character was on the screen. */
  released(now = performance.now()) {
    this.releasedAt ||= now;
    for (const turn of this.turns) if (turn.heard === Infinity) turn.heard = now + turn.ahead;
  }

  get answers() { return this.turns.filter((t) => t.spoke && t.heard < Infinity); }

  last() {
    const turn = this.turns.at(-1);
    return turn?.spoke && turn.heard < Infinity ? `${this.ai}：最近一次从你停下到听见 ${Math.round(turn.heard - turn.spoke)} 毫秒` : "";
  }

  /** For the summary on the screen. */
  lines() {
    const { answers } = this;
    if (!answers.length) return this.turns.length ? [`${this.ai}开口了，但之前没有量到你的声音，算不出等待时间`] : [];
    return [`从你停下到听见 ${describeDelays(answers.map((t) => Math.round(t.heard - t.spoke)))}，共 ${answers.length} 次`, ...answers.map((t, i) => `第 ${i + 1} 次：${this.#parts(t)}`)];
  }

  #parts(t) {
    const ms = (from, to) => Math.max(0, Math.round(to - from));
    const known = t.recognized && t.recognized >= t.spoke;
    const parts = known ? [["等识别完", t.spoke, t.recognized], ["等它决定回答", t.recognized, t.created]] : [[t.recognized ? "等它决定回答（你还在出声时就识别完了）" : "等它决定回答（识别结果来得更晚）", t.spoke, t.created]];
    parts.push(["等它生成声音", t.created, t.sound], ["在本机等播放", t.sound, t.heard]);
    return parts.map(([name, from, to]) => `${name} ${ms(from, to)}`).join(" + ") + " 毫秒";
  }

  /** Only for the copied result. */
  details() {
    const own = this.turns.filter((t) => !t.spoke).length;
    const sorted = this.levels.toSorted((a, b) => a - b);
    const lines = [`麦克风两包之间最长 ${Math.round(this.gap)} 毫秒（正常约 20）`];
    if (sorted.length) lines.push(`你说话的音量中位数 ${(20 * Math.log10(sorted[sorted.length >> 1] / 32768)).toFixed(1)} dBFS${this.hint}，底噪约 ${(20 * Math.log10(this.floor / 32768)).toFixed(1)} dBFS`);
    if (own) lines.push(`另有 ${own} 次回答之前没有量到你的声音，没有计入`);
    return lines;
  }
}
