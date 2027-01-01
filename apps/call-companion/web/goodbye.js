// Ends a call after a goodbye: the AI finishes its own first, then a countdown that a word or a click stops.
const SAID_MS = 2500; // without an answer, the user has finished after this long
const LATE_MS = 1500; // the last words of the user may be recognised after the AI has begun
const QUIET_MS = 2000; // longer than the pauses of a voice that arrives in pieces
const ANSWER_MS = 8000; // the AI says nothing more
export const COUNT_MS = 5000;
const SPOKE_MS = 1500;
const GIVE_UP_MS = 20000; // it never gets quiet around the user
const VOICE = 0.08; // of the mouth, as in expressions.js
const STEP_MS = 200;

const SAID_BYE = /(拜{2,}|掰掰|再见|回见|晚安|挂(了|啦|咯|断)|(下次|回头|改天|明天|晚点|有空)再(聊|说|打|见)|(聊|说|谈)到(这|此)|good ?bye|bye|see you|good ?night)/i;
const SENDS_TO_REST = /(你|那|快|就|先|早点|赶紧|好好)+(也|可以|就|先|去|快|早点|赶紧|好好)*(休息|歇息|歇着|歇|睡觉|睡|忙)(去)?(吧|啦|了吧|一下吧|一会儿?吧)|去(休息|歇息|歇着|睡觉|睡)吧/;
const I_LEAVE = /我(就|也|得|要|该|先|准备|真的|现在|先去)+(去)?(睡|睡觉|休息|忙|走|吃饭|上班|上课|出门|下线|撤)(了|啦|咯)/;
const NOT_NOW = /(别|不要|不用|不想|不准|不许|先不|没有?|不是)(急着|想|要|马上|现在|着急)*(挂|走|睡|休息|歇|说?再见|拜拜|道别)|等(一下|一等|等|会儿?)|昨|前天|刚才|刚刚|上次|以前|小时候|那天|每天|平时|总是|经常|如果|要是|假如|怎么说|什么意思|为什么|怎么|是不是|要不要|能不能|会不会|想不想|有没有|他|她|它们|(说|唱|讲|叫)(了|过|的)?[“"'「]?(拜拜|再见|晚安)|[吗嘛么呢?？]\s*$/;
const NEAR = /休息|歇|睡|挂|再聊|拜|再见|晚安|忙|走了|撤|下线|结束|到这|bye|night/i;
const FILLER = /^(嗯|哦|噢|啊|好|好的|好嘞|好呀|好啊|行|ok|okay|哈|呵|呀|啦|了|的)*$/i;

/** "yes", "perhaps" (worth asking a model) or "no". Only the end of what was said counts. */
export function judge(said) {
  const text = said.trim();
  const parts = text.split(/(?<=[。！？!?；;\n])/).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
  const end = parts.slice(-2).join("").slice(-40);
  if (!NEAR.test(end)) return "no";
  if (NOT_NOW.test(end.replace(/[。！!，,、~～…\s]+$/u, ""))) return "no";
  if (SAID_BYE.test(end) || SENDS_TO_REST.test(end) || I_LEAVE.test(end)) return end.length <= 30 ? "yes" : "perhaps";
  return "perhaps";
}

const bare = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");

export class Goodbye {
  /**
   * level(): how loud the AI is heard. loud(): whether the user is making a sound. ask(lines): whether a model takes it for
   * a goodbye. count(seconds) shows the countdown, or null for none. end() hangs up.
   */
  constructor({ level, loud, ask, count, end }) {
    Object.assign(this, { level, loud, ask, count, end });
    this.lines = [];
    this.state = "";
    this.turn = 0;
    this.timer = setInterval(() => this.#step(performance.now()), STEP_MS);
  }

  said(me, text) {
    const now = performance.now();
    const last = this.lines.at(-1);
    if (me) {
      // Late words belong to the line before the answer.
      const mine = last?.me ? last : now - this.answerAt < LATE_MS ? this.lines.at(-2) : null;
      const fresh = !mine?.me;
      const line = fresh ? { me, text } : mine;
      if (fresh) this.lines.push(line);
      else line.text += text;
      this.wordAt = now;
      // "好的" to the farewell of the AI is no wish to go on.
      if (fresh && this.state && FILLER.test(bare(text))) {
        this.filler = true;
        if (this.state === "counting") this.#leave(now);
        return;
      }
      if (this.filler && !fresh && FILLER.test(bare(line.text))) return;
      this.filler = false;
      this.stop();
      this.open = line;
    } else {
      if (last && !last.me) last.text += text;
      else {
        this.lines.push({ me, text });
        this.answerAt = now;
      }
      this.aiWordAt = now;
      this.answered = true;
    }
    this.lines.splice(0, this.lines.length - 8);
  }

  /** The call goes on. */
  stop() {
    this.turn++;
    this.open = null;
    this.state = "";
    this.answered = false;
    this.count(null);
  }

  close() {
    this.stop();
    clearInterval(this.timer);
    this.closed = true;
  }

  #leave(now) {
    this.state = "leaving";
    this.since = now;
    this.count(null);
  }

  async #decide(line) {
    const { turn } = this;
    let verdict = judge(line.text);
    if (verdict === "perhaps") verdict = (await this.ask(this.lines.slice(-6)).catch(() => false)) ? "yes" : "no";
    if (verdict === "yes" && turn === this.turn && !this.closed) this.#leave(performance.now());
  }

  #step(now) {
    if (this.level() > VOICE) {
      this.soundAt = now;
      this.answered = true;
    }
    if (this.open && (!this.lines.at(-1).me || now - this.wordAt > SAID_MS)) {
      const line = this.open;
      this.open = null;
      this.#decide(line);
    }
    if (!this.state) return;
    const quiet = now - Math.max(this.soundAt ?? 0, this.aiWordAt ?? 0, this.wordAt ?? 0) > QUIET_MS;
    if (!quiet) {
      if (this.state === "counting") this.#leave(now); // it has something to add
      return;
    }
    if (this.state === "leaving") {
      if (!this.answered && now - this.since < ANSWER_MS) return;
      this.state = "counting";
      this.since = now;
      this.loudAt = 0;
    }
    if (this.loud()) this.loudAt = now;
    const left = COUNT_MS - (now - this.since);
    if (left > 0) return this.count(Math.ceil(left / 1000));
    if (now - this.loudAt > SPOKE_MS) {
      this.close();
      this.end();
    } else if (now - this.since > GIVE_UP_MS) this.stop();
    else this.count(1); // the user has just made a sound: what it was may still arrive
  }
}

/** Whether somebody is speaking into this stream, compared with how loud it is around them. */
export class Ear {
  constructor(stream) {
    this.context = new AudioContext();
    this.source = this.context.createMediaStreamSource(stream);
    this.analyser = this.context.createAnalyser();
    this.source.connect(this.analyser);
    this.samples = new Float32Array(this.analyser.fftSize);
    this.floor = 0.02;
  }

  loud() {
    this.analyser.getFloatTimeDomainData(this.samples);
    const level = Math.sqrt(this.samples.reduce((sum, v) => sum + v * v, 0) / this.samples.length);
    this.floor = Math.max(0.001, level < this.floor ? level : this.floor * 1.05);
    return level > Math.max(0.01, this.floor * 3);
  }

  close() { this.context.close(); }
}
