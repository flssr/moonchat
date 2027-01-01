// Plays 16-bit mono PCM at 24 kHz as it arrives in base64. A tag tells apart what may have to be dropped on its own.
import { Arrivals } from "./arrivals.js";

const RATE = 24000;

// How long the first sound of an answer waits for the next ones, in seconds. The pieces come from far away and not evenly.
export const LEAD = { least: 0.05, first: 0.15, most: 0.4 };
const SPARE_S = 0.03;
const REMEMBERED = 4; // answers

export class PcmPlayer {
  /**
   * held: nothing is heard until release(), and then all of it from the start.
   * uneven: the pieces come from a far server, each answer faster than it is spoken. How long the first sound waits then
   * follows how late the pieces of the last answers were. Not for a live stream such as the voice changer.
   */
  constructor(silent, held = false, uneven = false) {
    this.uneven = uneven;
    this.lead = uneven ? LEAD.first : LEAD.least;
    this.late = []; // for each of the last answers: how late its latest piece was, against its first
    this.arrivals = new Arrivals();
    this.gaps = []; // seconds of silence inside an answer because a piece came too late
    this.context = new AudioContext({ sampleRate: RATE });
    if (held) this.context.suspend().catch(() => {}); // its clock stands still too. Fails if the call is over already
    this.out = this.context.createMediaStreamDestination();
    this.stream = this.out.stream; // for the mouth
    this.volume = this.context.createGain();
    this.volume.connect(this.out);
    if (!silent) this.volume.connect(this.context.destination);
    this.playing = new Set();
    this.next = 0;
    this.rest = new Uint8Array();
  }

  release() { this.context.resume().catch(() => {}); }

  /** Seconds of sound still to be played. */
  get ahead() { return Math.max(0, this.next - this.context.currentTime); }

  /** Seconds since the last sound ended, 0 while there is some or before the first. */
  get quiet() { return this.next ? Math.max(0, this.context.currentTime - this.next) : 0; }

  play(audio, tag) {
    if (tag !== this.tag) this.rest = new Uint8Array();
    if (tag !== this.tag) this.begin(); // or a part of an answer
    this.tag = tag;
    const more = Uint8Array.fromBase64(audio);
    const bytes = new Uint8Array(this.rest.length + more.length);
    bytes.set(this.rest);
    bytes.set(more, this.rest.length);
    const count = bytes.length >> 1;
    this.rest = bytes.slice(count * 2);
    if (!count) return;
    const buffer = this.context.createBuffer(1, count, RATE);
    buffer.copyToChannel(Float32Array.from(new Int16Array(bytes.buffer, 0, count), (v) => v / 32768), 0);
    this.#schedule(buffer, tag, this.uneven ? this.#measure(buffer.duration) : this.lead);
  }

  /** Seconds until a sound that arrives now is heard. */
  get wait() { return this.ahead || this.lead; }

  /** The next piece is the first of an answer. */
  begin() {
    this.due = 0;
    this.arrivals.begin();
    if (!this.uneven || !this.late.length) return;
    this.lead = Math.min(LEAD.most, Math.max(LEAD.least, Math.max(...this.late) + SPARE_S));
  }

  /** Notes how late this piece is. Returns how long it has to wait if nothing is playing. */
  #measure(duration) {
    const now = performance.now() / 1000;
    let { lead } = this;
    let gap = 0;
    if (!this.due) {
      this.due = now;
      this.late.push(0);
      if (this.late.length > REMEMBERED) this.late.shift();
    } else {
      this.late[this.late.length - 1] = Math.max(this.late.at(-1), now - this.due);
      const missing = this.context.currentTime - this.next;
      if (this.next && missing > 0) {
        lead = Math.min(LEAD.most, Math.max(LEAD.least, missing + SPARE_S)); // the next one may be as late
        gap = missing + lead;
        this.gaps.push(gap);
      }
    }
    this.due += duration;
    this.arrivals.piece(duration, gap, now * 1000);
    return lead;
  }

  #schedule(buffer, tag, lead = LEAD.least) {
    const node = this.context.createBufferSource();
    node.buffer = buffer;
    node.connect(this.volume);
    if (this.next <= this.context.currentTime) this.next = this.context.currentTime + lead;
    const sound = { node, buffer, tag, start: this.next };
    node.onended = () => this.playing.delete(sound);
    this.playing.add(sound);
    node.start(this.next);
    this.next += buffer.duration;
  }

  /** Seconds with this tag that have not been heard yet. */
  left(tag) {
    const now = this.context.currentTime;
    let left = 0;
    for (const sound of this.playing) if (sound.tag === tag) left += Math.max(0, sound.start + sound.buffer.duration - Math.max(now, sound.start));
    return left;
  }

  /** Turns the sound down or up without a click. */
  setVolume(volume) { this.volume.gain.setTargetAtTime(volume, this.context.currentTime, 0.03); }

  /** Drops the sound with these tags. What comes after it is heard right away. */
  drop(tags) {
    const kept = [...this.playing].filter((sound) => !tags.has(sound.tag));
    const { tag, rest } = this;
    this.stop();
    if (!tags.has(tag)) this.rest = rest;
    for (const sound of kept) this.#schedule(sound.buffer, sound.tag);
  }

  stop() {
    this.next = 0;
    this.rest = new Uint8Array();
    for (const { node } of this.playing) node.stop();
    this.playing.clear();
  }

  close() {
    this.stop();
    this.context.close();
  }
}

/** "最短–最长 毫秒，中位数 …" */
export function describeDelays(delays) {
  const sorted = delays.toSorted((a, b) => a - b);
  const half = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[half] : Math.round((sorted[half - 1] + sorted[half]) / 2);
  return `${sorted[0]}–${sorted.at(-1)} 毫秒，中位数 ${median}`;
}
