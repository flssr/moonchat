// Keeps the voice back until it may be heard, then plays it from its first sound. In pauses it catches up.
const LOUD = 0.003;
const BEFORE = 38; // blocks of 128 samples kept from before the first sound: about 100 ms
const PAUSE = 56; // after so many quiet blocks, about 150 ms, the rest of a pause is left out

registerProcessor("hold", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.kept = [];
    this.begun = false; // something was heard
    this.held = true;
    this.quiet = 0;
    this.port.onmessage = () => { this.held = false; };
  }

  process([input], [output]) {
    if (this.over) return false;
    const block = Float32Array.from(input[0] ?? new Float32Array(128));
    block.loud = block.some((v) => Math.abs(v) > LOUD);
    this.begun ||= block.loud;
    this.kept.push(block);
    if (!this.begun && this.kept.length > BEFORE) this.kept.shift();
    if (this.held) return true;
    let next = this.begun ? this.kept.shift() : null;
    while (next) {
      this.quiet = next.loud ? 0 : this.quiet + 1;
      if (this.quiet <= PAUSE) break;
      next = this.kept.shift();
    }
    // Nothing left that is late: from here on the voice can be heard directly.
    if (!next) {
      this.over = true;
      this.port.postMessage("over");
      return false;
    }
    for (const channel of output) channel.set(next);
    return true;
  }
});
