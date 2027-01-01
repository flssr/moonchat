// What the user says in the last moment before a Doubao session is ready would be lost. It is kept here and sent once
// the session is there. The docs refuse sound that comes faster than it was spoken, so the delay is not made up by sending
// faster: the pauses between words are left out until nothing waits any more.
export const KEEP = { packets: 75 }; // of 20 ms
const LOUD_PACKETS = 3; // in a row: shorter is a click
const BEFORE = 10; // packets kept in front of the first word: it starts quietly
const LOWEST = 200; // of 32768, as in reply-times.js

export class FirstWords {
  constructor() {
    this.waiting = []; // { samples, loud }
    this.floor = LOWEST;
    this.run = 0;
    this.kept = this.lost = this.longest = 0; // packets: sent late, spoken too early for that, the longest queue
  }

  #weigh(samples) {
    let sum = 0;
    for (const v of samples) sum += v * v;
    const level = Math.sqrt(sum / samples.length);
    this.floor = Math.max(20, level < this.floor ? level : this.floor * 1.002);
    return { samples, loud: level > Math.max(LOWEST, this.floor * 3) };
  }

  /** Before the session is ready. */
  hold(samples) {
    const packet = this.#weigh(samples);
    this.waiting.push(packet);
    this.run = packet.loud ? this.run + 1 : 0;
    if (this.run >= LOUD_PACKETS) this.voice = true;
    while (this.waiting.length > KEEP.packets) if (this.waiting.shift().loud) this.lost++;
  }

  /** The session is ready. Whether the user has spoken already. */
  begin() {
    const first = this.voice ? this.waiting.findIndex((p) => p.loud) : -1;
    this.waiting = first < 0 ? [] : this.waiting.slice(Math.max(0, first - BEFORE));
    this.kept = this.longest = this.waiting.length;
    return first >= 0;
  }

  /** Takes one packet and gives the one to send now. */
  next(samples) {
    if (!this.waiting.length) return samples;
    this.waiting.push(this.#weigh(samples));
    const sent = this.waiting.shift();
    // Of a pause, the first packet stays, so that words don't run into each other.
    if (!sent.loud) while (this.waiting.length && !this.waiting[0].loud) this.waiting.shift();
    return sent.samples;
  }

  clear() { this.waiting = []; }

  details() {
    const ms = (packets) => packets * 20;
    return `接通前说的话：${this.kept ? `留住了 ${ms(this.kept)} 毫秒，接通后补发` : "没有"}${this.lost ? `；更早的 ${ms(this.lost)} 毫秒没有留住` : ""}${this.waiting.length ? `；挂断时还差 ${ms(this.waiting.length)} 毫秒没有发完` : ""}`;
  }
}
