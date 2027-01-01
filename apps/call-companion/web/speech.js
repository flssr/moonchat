// Volcano Engine reads out what GPT-Live answers. The native host holds that key and the connections, cuts the text into
// parts and hands back their sound in order. This page plays it, a little behind GPT-Live, and decides when the user
// interrupts it.
import { toneOf } from "./expressions.js";
import { tellHost } from "./host.js";
import { judge } from "./interruption.js";
import { describeDelays, PcmPlayer } from "./pcm.js";

// On GPT-Live's timeline: a longer pause in its text starts a new reply, one in the user's a new remark.
const REPLY_GAP_MS = 500;
const REMARK_GAP_MS = 800;
// GPT-Live may go on for a moment after the user has interrupted it. That isn't spoken, unless it lasts longer than this.
const TAIL_GAP_MS = 300;
const TAIL_MS = 1000;
const QUIETER = 0.35; // while it isn't clear yet whether the user interrupts
const QUIETER_MS = 1200;
const ECHO_LENGTH = 150; // characters
const PAUSE_S = 0.3; // a longer one inside a reply is counted
const SOON_MS = 1000; // how often the host is told that the user is speaking
const LONGEST_THOUGHT_MS = 15000; // a longer time from the user's words to the reply has another reason

const NOT_INTERRUPTING = { short: "短应答", echo: "回声", late: "开始回答之前说的，识别得晚" };

export class Speech {
  /** onCut: called when the user has interrupted. */
  constructor(silent, onCut = () => {}) {
    this.onCut = onCut;
    this.player = new PcmPlayer(silent, true, true);
    this.stream = this.player.stream;
    this.replies = []; // still being spoken, and the last one
    this.next = 1;
    this.said = "";
    this.remark = null; // what the user is saying: { from, to, pieces, verdict }
    this.sent = 0; // characters
    this.charged = 0;
    this.toned = 0; // parts with a voice instruction
    this.delays = [];
    this.details = [];
    this.pauses = [];
    this.spoken = 0; // parts
    this.cut = new Map(); // why: how many parts
    this.unspoken = 0; // characters
    this.ignored = new Map(); // verdict: how many remarks
    this.single = "";
    this.silent = new Map(); // parts that had no sound at first: { tries: [message], heard }
    this.quiet = { starts: [], ends: [] }; // ms of silence in Volcano's sound
    this.waits = []; // for the first sound of each reply: { from: on GPT-Live's timeline, ours: ms }
    this.userEnds = []; // on GPT-Live's timeline
    this.soonAt = -Infinity;
  }

  /** The user is speaking, so there will be something to say. */
  soon() {
    if (performance.now() - this.soonAt < SOON_MS) return;
    this.soonAt = performance.now();
    tellHost("speech-soon");
  }

  release() { this.player.release(); }

  /** Takes a transcript delta of the AI. */
  say({ delta, start_ms, end_ms }) {
    let reply = this.replies.at(-1);
    start_ms ??= reply?.to ?? 0;
    if (!reply || start_ms > reply.to + (reply.cutBy ? TAIL_GAP_MS : REPLY_GAP_MS) || start_ms > reply.cutBy?.to + TAIL_MS) {
      reply = { id: this.next++, from: start_ms, to: start_ms, characters: 0, parts: [], cutBy: null, sentence: "", tone: "" };
      this.replies = this.replies.filter((r) => !this.#over(r));
      this.replies.push(reply);
    }
    reply.to = Math.max(reply.to, end_ms ?? start_ms);
    if (reply.cutBy) {
      this.unspoken += delta.length; // the rest of what the user cut off
      return;
    }
    reply.characters += delta.length;
    this.said = (this.said + delta).slice(-ECHO_LENGTH);
    // The first words that show a tone decide for the whole reply.
    reply.sentence = (/[。！？!?\n]$/.test(reply.sentence) ? "" : reply.sentence) + delta;
    reply.tone ||= toneOf(reply.sentence);
    tellHost("speech-say", { reply: reply.id, text: delta, tone: reply.tone });
  }

  /** Takes a transcript delta of the user. Only words from after the reply being heard began can interrupt it. */
  userSpoke({ delta, start_ms, end_ms }) {
    this.soon();
    this.userEnds.push(end_ms ?? start_ms);
    if (!this.remark || start_ms > this.remark.to + REMARK_GAP_MS) this.#nextRemark({ from: start_ms, to: start_ms, pieces: [] });
    const { remark } = this;
    remark.to = Math.max(remark.to, end_ms ?? start_ms);
    remark.pieces.push({ delta, start_ms });
    const reply = this.replies.find((r) => !r.cutBy && !this.#over(r));
    if (!reply) return;
    const during = remark.pieces.filter((p) => p.start_ms > reply.from);
    if (!during.length) {
      if (!remark.interrupted) remark.verdict = "late";
      return;
    }
    const verdict = judge(during.map((p) => p.delta).join(""), this.said, remark.from <= reply.from);
    if (!remark.interrupted) remark.verdict = verdict;
    clearTimeout(this.louder);
    this.player.setVolume(verdict === "short" ? QUIETER : 1);
    if (verdict === "short") this.louder = setTimeout(() => this.player.setVolume(1), QUIETER_MS);
    if (verdict !== "stop" && verdict !== "speech") return;
    remark.interrupted = true;
    const before = this.replies.filter((r) => r.from < during[0].start_ms); // a later one may already answer this
    this.#drop(before, remark, verdict === "stop" ? "你叫停" : "你说话打断");
    tellHost("speech-stop", { upTo: before.at(-1).id });
    if (before.length === this.replies.length) this.onCut(); // otherwise the words that wait are already a new answer
  }

  /** Takes a message of the host. False if it wasn't for this. */
  onMessage(message) {
    const reply = this.replies.find((r) => r.id === message.reply && !r.cutBy);
    const part = this.replies.flatMap((r) => r.parts).find((p) => p.id === message.part);
    switch (message.type) {
      case "speech-part": reply?.parts.push({ id: message.part, characters: message.characters, seconds: 0, ended: false }); return true;
      case "speech-audio":
        if (!reply) return true; // sent before the host heard about the stop
        if (!part.seconds && reply.parts.some((p) => p.seconds) && this.player.quiet > PAUSE_S) this.pauses.push(Math.round(this.player.quiet * 1000));
        this.player.play(message.audio, part.id);
        part.seconds += (message.audio.length * 3) / 4 / 48000;
        return true;
      case "speech-end":
        if (!part || part.ended) return true;
        part.ended = true;
        if (!message.heard) this.#count("火山引擎没有返回声音", part.characters);
        part.silent = !message.heard;
        if (this.silent.has(part.id)) this.silent.get(part.id).heard = message.heard;
        return true;
      case "speech-silent": {
        const { part: id, characters } = message;
        if (!this.silent.has(id)) this.silent.set(id, { characters, tries: [], heard: false });
        this.silent.get(id).tries.push(message);
        return true;
      }
      case "speech-times": {
        this.quiet.starts.push(message.lead);
        this.quiet.ends.push(message.tail);
        if (!message.first) return true;
        const [collected, waited, sounded] = message.times;
        const all = collected + waited + sounded;
        this.delays.push(all);
        const answered = this.replies.find((r) => r.id === message.reply);
        if (answered && !answered.timed) {
          answered.timed = true;
          this.waits.push({ from: answered.from, ours: all });
        }
        this.details.push(`${all}（凑够一段 ${collected} + 等会话 ${waited} + 等出声 ${sounded}）`);
        return true;
      }
      case "speech-usage": Object.assign(this, { sent: message.sent, charged: message.charged, toned: message.toned }); return true;
      case "speech-single": this.single = message.reason; return true;
      default: return false;
    }
  }

  /** Everything has been heard. */
  get finished() { return this.replies.every((r) => this.#over(r)) && this.player.ahead === 0; }

  figures() {
    return `火山引擎：已发送 ${this.sent} 字` + (this.details.length ? `，最近一次开口等了 ${this.details.at(-1)} 毫秒` : "");
  }

  /** Only numbers: nothing of what was said. */
  summary() {
    // Volcano reports the charge when a part ends, too late for one cut off by a failure or by hanging up.
    const missing = this.charged < this.sent ? "（没读完的最后一句可能没算进来）" : "";
    const lines = [`火山引擎：发送 ${this.sent} 字，火山已确认计费 ${this.charged} 字${missing}`];
    const list = (map, name = (key) => key) => [...map].map(([key, count]) => `${name(key)} ${count}`).join("，");
    const cut = [...this.cut.values()].reduce((sum, n) => sum + n, 0);
    lines.push(`分成 ${this.spoken + cut} 段，读完 ${this.spoken} 段` + (cut ? `；没读完 ${cut} 段：${list(this.cut)}` : "") + (this.unspoken ? `；约 ${this.unspoken} 字没读出来` : ""));
    if (this.ignored.size) lines.push(`你说话但没有打断：${list(this.ignored, (key) => NOT_INTERRUPTING[key])}`);
    if (this.delays.length) lines.push(`从收到文字到开口 ${describeDelays(this.delays)}，共 ${this.delays.length} 次：${this.details.join("；")}`);
    // Only now, because the user's words may come later than the reply. GPT-Live's part is an estimate: when its text
    // arrives isn't exactly when it would have been heard.
    const waits = this.waits.map(({ from, ours }) => ({ live: from - Math.max(...this.userEnds.filter((end) => end <= from)), ours })).filter((w) => w.live <= LONGEST_THOUGHT_MS);
    if (waits.length) {
      const one = ({ live, ours }) => `${live + ours}（GPT-Live ${live} + 我们 ${ours}）`;
      lines.push(`从你说完到出声，估算 ${describeDelays(waits.map((w) => w.live + w.ours))}：${waits.map(one).join("；")}`);
    }
    if (this.silent.size) {
      const saved = [...this.silent.values()].filter((s) => s.heard).length;
      lines.push(`火山引擎第一次没有返回声音 ${this.silent.size} 段：重试后读出 ${saved} 段，没读出 ${this.silent.size - saved} 段（详情在“复制结果”里）`);
    }
    if (this.quiet.starts.length) lines.push(`火山声音自带的静音：开头 ${describeDelays(this.quiet.starts)}，结尾 ${describeDelays(this.quiet.ends)}（已跳过大部分）`);
    if (this.pauses.length) lines.push(`回答中途停顿超过 0.3 秒：${this.pauses.length} 次，最长 ${Math.max(...this.pauses)} 毫秒`);
    if (this.toned) lines.push(`带语气提示的有 ${this.toned} 段`);
    if (this.single) lines.push(`只用了一个连接，第二个没有成功：${this.single}`);
    return lines;
  }

  /** For whoever looks for the reason of a silent part. No text either. */
  silences() {
    return [...this.silent].flatMap(([id, { characters, tries, heard }]) => tries.map((t) =>
      `没声音：第 ${id} 段第 ${t.attempt} 次，${characters} 字；会话已开 ${t.age} 毫秒；同时另有 ${t.parallel} 个会话在合成；发完文字后 ${t.after} 毫秒；最后事件 ${t.last || "无"}；状态码 ${t.status || "无"}；${t.reason}；Connect-Id ${t.connection}；这一段最后${heard ? "读出来了" : "没读出来"}`));
  }

  // Everything GPT-Live has written of it so far has been heard.
  #over(reply) {
    if (reply.cutBy) return true;
    return reply.parts.reduce((sum, p) => sum + p.characters, 0) === reply.characters && reply.parts.every((p) => this.#heard(p));
  }

  #heard(part) {
    if (part.ended && !part.counted && this.player.left(part.id) === 0) {
      part.counted = true;
      if (!part.silent) this.spoken++;
    }
    return Boolean(part.counted);
  }

  #drop(replies, cutBy, why) {
    const tags = new Set();
    for (const reply of replies) {
      if (this.#over(reply)) continue;
      let waiting = reply.characters; // not cut into parts yet
      for (const part of reply.parts) {
        waiting -= part.characters;
        tags.add(part.id);
        if (this.#heard(part)) continue;
        const left = this.player.left(part.id);
        const whole = part.ended ? part.seconds : Math.max(part.seconds, part.characters * 0.2);
        this.#count(why, whole ? Math.round((part.characters * (left + whole - part.seconds)) / whole) : part.characters);
      }
      if (waiting) this.#count(why, waiting);
      reply.cutBy = cutBy;
    }
    this.player.drop(tags);
  }

  #count(why, characters) {
    this.cut.set(why, (this.cut.get(why) ?? 0) + 1);
    this.unspoken += characters;
  }

  #nextRemark(remark) {
    const verdict = this.remark?.verdict;
    if (verdict in NOT_INTERRUPTING) this.ignored.set(verdict, (this.ignored.get(verdict) ?? 0) + 1);
    this.remark = remark;
  }

  close(why) {
    clearTimeout(this.louder);
    this.#drop(this.replies, { to: Infinity }, why);
    this.#nextRemark(null);
    tellHost("speech-close");
    this.player.close();
  }
}
