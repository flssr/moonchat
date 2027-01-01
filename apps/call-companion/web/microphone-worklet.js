// Cuts the microphone into 20 ms packets of 16-bit PCM, the rhythm Doubao asks for.
const SAMPLES = 320; // at 16 kHz

registerProcessor("packets", class extends AudioWorkletProcessor {
  packet = new Int16Array(SAMPLES);
  filled = 0;

  process([[channel]]) {
    // Without input there is still time passing, so it counts as silence.
    for (let i = 0; i < 128; i++) {
      this.packet[this.filled++] = Math.max(-1, Math.min(1, channel?.[i] ?? 0)) * 32767;
      if (this.filled < SAMPLES) continue;
      this.port.postMessage(this.packet);
      this.filled = 0;
    }
    return true;
  }
});
