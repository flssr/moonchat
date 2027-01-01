// When the sound of each answer arrived, against how much sound it was. Numbers only. After a silence in the middle of an
// answer this tells a line that held the sound back (then much of it comes at once) from a service that made it slowly.
const SOON_MS = 300;
const MOST = 400; // pieces listed when copied

export class Arrivals {
  constructor() {
    this.answers = []; // each [{ at, ms, gap }], gap: ms of silence that this piece ended
  }

  begin() { if (this.answers.at(-1)?.length !== 0) this.answers.push([]); }

  piece(seconds, gap, now = performance.now()) {
    if (!this.answers.length) this.begin();
    this.answers.at(-1).push({ at: now, ms: seconds * 1000, gap: gap * 1000 });
  }

  /** "line", "slow", or "" if the answer ended too soon after it to tell. */
  static cause(pieces, i) {
    const late = pieces[i].at - pieces[i - 1].at - pieces[i - 1].ms; // the sound before it lasted that long
    if (pieces.at(-1).at - pieces[i].at < SOON_MS && pieces.length - i < 3) return "";
    const soon = pieces.slice(i).filter((p) => p.at - pieces[i].at <= SOON_MS).reduce((sum, p) => sum + p.ms, 0);
    return soon >= (late + SOON_MS) * 0.7 ? "line" : "slow";
  }

  details() {
    const heard = this.answers.filter((a) => a.length);
    if (!heard.length) return [];
    const causes = { line: 0, slow: 0, "": 0 };
    for (const a of heard) a.forEach((p, i) => { if (i && p.gap) causes[Arrivals.cause(a, i)]++; });
    const lines = [`断开之后：声音一下子补来 ${causes.line} 次（像网络），仍然慢慢来 ${causes.slow} 次（像生成慢或网速不够），看不出 ${causes[""]} 次`];
    let left = MOST;
    heard.forEach((a, i) => {
      const span = a.at(-1).at - a[0].at;
      const sound = a.reduce((sum, p) => sum + p.ms, 0);
      const list = a.slice(0, left).map((p) => `${Math.round(p.at - a[0].at)}:${Math.round(p.ms)}${p.gap ? "!" : ""}`).join(" ");
      left -= Math.min(left, a.length);
      lines.push(`第 ${i + 1} 段声音 ${Math.round(sound)} 毫秒，用 ${Math.round(span)} 毫秒收完。到达时间:声音长度（! 前面断过）：${list}`);
    });
    return lines;
  }
}
