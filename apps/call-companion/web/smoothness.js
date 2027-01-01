// How smooth the start of a call is: from the click on 开始通话 until 10 s after the connection. Numbers only.
const AFTER_MS = 10000;
const STEPS = { microphone: "麦克风打开", session: "会话建好", sent: "开始送声音", connected: "接通", shown: "看到角色", greeted: "收到招呼", heard: "听见第一声", understood: "认出你的第一个字", answered: "收到第一次回答" };
const SEEN_MS = 100;
const SLOW_FRAME_MS = 34; // under 30 pictures a second

export class Smoothness {
  /** pictures: false when nothing moves in the call. */
  constructor(pictures = true) {
    this.pictures = pictures;
    this.from = performance.now();
    this.marks = {}; // connected, shown: ms after the click
    this.frames = []; // { at, ms } of the slow ones
    this.tasks = [];
    this.count = 0;
    let before = this.from;
    const frame = (now) => {
      if (this.over) return;
      if (now - before > SLOW_FRAME_MS) this.frames.push({ at: Math.round(before - this.from), ms: Math.round(now - before) });
      this.count++;
      before = now;
      if (this.marks.connected && now - this.from > this.marks.connected + AFTER_MS) return this.stop();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    this.observer = new PerformanceObserver((list) => {
      for (const { startTime, duration } of list.getEntries()) if (startTime >= this.from) this.tasks.push({ at: Math.round(startTime - this.from), ms: Math.round(duration) });
    });
    this.observer.observe({ type: "longtask" });
  }

  /** For the summary on the screen, only if there was something to notice. */
  line(gaps) {
    const longest = Math.max(0, ...this.frames.map((f) => f.ms));
    const heard = gaps.filter((s) => s >= 0.05);
    const parts = [];
    if (this.pictures && longest >= SEEN_MS) parts.push(`画面最长停了 ${longest} 毫秒`);
    if (heard.length) parts.push(`声音断了 ${heard.length} 次，最长 ${Math.round(Math.max(...heard) * 1000)} 毫秒`);
    return parts.length ? [`有卡顿：${parts.join("，")}`] : [];
  }

  /** Only for the copied result. */
  details(gaps) {
    const list = (items) => items.slice(0, 12).map((f) => `第 ${f.at} 毫秒停 ${f.ms}`).join("，") || "无";
    const steps = Object.keys(STEPS).filter((name) => name in this.marks).sort((a, b) => this.marks[a] - this.marks[b]);
    return [
      `从点开始算，毫秒：${steps.map((name) => `${STEPS[name]} ${this.marks[name]}`).join("，")}`,
      `接通后 10 秒内画了 ${this.count} 帧，超过 ${SLOW_FRAME_MS} 毫秒的有 ${this.frames.length} 帧：${list(this.frames)}`,
      `页面忙不过来 ${this.tasks.length} 次：${list(this.tasks)}`,
      `声音中途断开 ${gaps.length} 次${gaps.length ? `：${gaps.slice(0, 12).map((s) => Math.round(s * 1000)).join("、")} 毫秒` : ""}`,
    ];
  }

  /** later: ms until it happens. */
  mark(name, later = 0) { this.marks[name] ??= Math.round(performance.now() - this.from + later); }

  stop() {
    this.over = true;
    this.observer.disconnect();
  }
}
