// Writes the call and message sounds of MondChat as WAV files. Usage: node make-sounds.js FOLDER
'use strict';
const fs = require('fs');
const path = require('path');

const RATE = 44100;
const TAU = Math.PI * 2;
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

// Each voice is a sum of decaying partials: [frequency ratio, level, decay in seconds].
const VOICES = {
  marimba: { attack: 0.002, partials: [[1, 1, 0.26], [3.93, 0.28, 0.08], [9.2, 0.08, 0.03]] },
  uke: { attack: 0.002, partials: [[1, 1, 0.34], [2, 0.6, 0.26], [3, 0.42, 0.19], [4, 0.24, 0.14], [5, 0.16, 0.1], [6, 0.1, 0.07]] },
  bubble: { attack: 0.004, glide: 0.35, partials: [[1, 1, 0.13], [2, 0.22, 0.07]] },
  pixel: { attack: 0.003, partials: [[1, 1, 0.16], [3, 0.3, 0.13], [5, 0.15, 0.1], [7, 0.08, 0.07]] },
  softWood: { attack: 0.014, partials: [[1, 1, 0.3], [2, 0.14, 0.16], [3.93, 0.03, 0.05]] },
  softBubble: { attack: 0.016, glide: 0.2, partials: [[1, 1, 0.2], [2, 0.08, 0.1]] },
  softPixel: { attack: 0.016, partials: [[1, 1, 0.24], [2, 0.12, 0.14], [3, 0.09, 0.1]] },
  bass: { attack: 0.004, partials: [[1, 1, 0.2], [2, 0.4, 0.12], [3, 0.15, 0.07]] },
};

// Percussion is filtered noise: [decay in seconds, keep of the low part].
const DRUMS = { shaker: [0.022, 0], clap: [0.055, 0.55] };

function addDrum(buf, name, start, level) {
  const [decay, body] = DRUMS[name];
  const from = Math.round(start * RATE);
  let seed = 7919 + from;
  let last = 0;
  for (let i = 0; i < decay * 7 * RATE && from + i < buf.l.length; i++) {
    seed = (seed * 48271) % 2147483647;
    const white = (seed / 2147483647) * 2 - 1;
    const s = (white - last * (1 - body)) * Math.exp(-i / RATE / decay) * Math.min(1, i / 60) * level;
    last = white;
    buf.l[from + i] += s;
    buf.r[from + i] += s;
  }
}

function addNote(buf, voice, midi, start, level, pan = 0) {
  const { attack, partials, glide = 0 } = VOICES[voice];
  const from = Math.round(start * RATE);
  const longest = Math.max(...partials.map((p) => p[2]));
  const count = Math.min(buf.l.length - from, Math.round(longest * 6 * RATE));
  const left = Math.cos(((pan + 1) * Math.PI) / 4) * level;
  const right = Math.sin(((pan + 1) * Math.PI) / 4) * level;
  for (const [ratio, amp, decay] of partials) {
    const step = (TAU * hz(midi) * ratio) / RATE;
    let phase = 0;
    for (let i = 0; i < count; i++) {
      const t = i / RATE;
      const env = Math.min(1, t / attack) * Math.exp(-t / decay);
      const s = Math.sin(phase) * amp * env;
      phase += step * (1 - glide * Math.exp(-t / 0.018));
      buf.l[from + i] += s * left;
      buf.r[from + i] += s * right;
    }
  }
}

function reverb(input, mix, offset) {
  const out = new Float64Array(input.length);
  for (const ms of [29.7, 37.1, 41.1, 43.7]) {
    const d = Math.round((ms * RATE) / 1000) + offset;
    const line = new Float64Array(d);
    let low = 0;
    for (let i = 0, p = 0; i < input.length; i++, p = (p + 1) % d) {
      const y = line[p];
      low = y * 0.6 + low * 0.4;
      line[p] = input[i] + low * 0.76;
      out[i] += y / 4;
    }
  }
  for (const ms of [5, 1.7]) {
    const d = Math.round((ms * RATE) / 1000) + offset;
    const line = new Float64Array(d);
    for (let i = 0, p = 0; i < out.length; i++, p = (p + 1) % d) {
      const y = line[p] - 0.7 * out[i];
      line[p] = out[i] + 0.7 * y;
      out[i] = y;
    }
  }
  return input.map((s, i) => s + out[i] * mix);
}

function render(spec) {
  const tail = spec.loop ? 3 : 0;
  const size = Math.round((spec.seconds + tail) * RATE);
  const buf = { l: new Float64Array(size), r: new Float64Array(size) };
  for (const n of spec.notes) addNote(buf, ...n);
  for (const d of spec.drums || []) addDrum(buf, ...d);
  let l = reverb(buf.l, spec.room, 0);
  let r = reverb(buf.r, spec.room, 23);
  const keep = Math.round(spec.seconds * RATE);
  if (spec.loop) {
    // Fold the ringing tail onto the start, so that the loop has no seam.
    for (const ch of [l, r]) for (let i = keep; i < size; i++) ch[i % keep] += ch[i];
  } else {
    const fade = Math.round(0.08 * RATE);
    for (const ch of [l, r]) for (let i = 0; i < fade; i++) ch[keep - 1 - i] *= i / fade;
  }
  l = l.slice(0, keep);
  r = r.slice(0, keep);
  let peak = 0;
  for (let i = 0; i < keep; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  const wav = Buffer.alloc(44 + keep * 4);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + keep * 4, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(keep * 4, 40);
  const gain = (spec.peak / peak) * 32767;
  for (let i = 0; i < keep; i++) {
    wav.writeInt16LE(Math.round(l[i] * gain), 44 + i * 4);
    wav.writeInt16LE(Math.round(r[i] * gain), 46 + i * 4);
  }
  return wav;
}

// Melody notes are [beat, midi, level]; neighbours are panned apart a little for width.
const tune = (voice, beat, list, pan = 0) =>
  list.map(([b, m, v = 1], i) => [voice, m, b * beat, v * 0.5, pan + (i % 2 ? 0.18 : -0.18)]);
// A strum spreads its strings by a few milliseconds.
const strum = (beat, list, level) =>
  list.flatMap(([b, midis]) => midis.map((m, i) => ['uke', m, b * beat + i * 0.012, level, (i - 1.5) * 0.2]));
const hits = (name, beat, list, level) => list.map((b) => [name, b * beat, level]);
const every = (count, step = 1, first = 0) => Array.from({ length: count }, (_, i) => first + i * step);

const A = 60 / 132 / 2;
const B = 60 / 144 / 2;
const C = 60 / 156 / 2;
const CHORD = { C: [60, 64, 67, 72], F: [60, 65, 69, 72], G: [62, 67, 71, 74] };

const SETS = {
  bounce: {
    // Marimba and ukulele in C major with shaker and claps.
    ring: { seconds: 32 * A, loop: true, room: 0.06, peak: 0.8, notes: [
      ...tune('marimba', A, [[0, 79], [1, 76], [3, 79], [4, 84], [6, 79, 0.8], [8, 81], [9, 77], [11, 81], [12, 84], [14, 81, 0.8],
        [16, 79], [17, 83], [19, 86], [20, 83], [22, 79, 0.8], [24, 84], [25, 84, 0.8], [26, 88], [28, 84]]),
      ...strum(A, [[2, CHORD.C], [6, CHORD.C], [10, CHORD.F], [14, CHORD.F], [18, CHORD.G], [22, CHORD.G], [26, CHORD.C], [28, CHORD.C]], 0.13),
      ...tune('bass', A, [[0, 48], [4, 55, 0.8], [8, 53], [12, 48, 0.8], [16, 55], [20, 50, 0.8], [24, 48], [28, 48]])],
      drums: [...hits('shaker', A, every(30), 0.05), ...hits('clap', A, [2, 6, 10, 14, 18, 22, 26, 28], 0.13)] },
    message: { seconds: 1, room: 0.08, peak: 0.42, notes: tune('softWood', 0.15, [[0, 67, 0.8], [1, 72]]) },
    wait: { seconds: 16 * A, loop: true, room: 0.06, peak: 0.42, notes: [
      ...tune('uke', A, [[0, 72], [1, 76], [2, 79], [4, 76, 0.8], [5, 79, 0.8], [8, 72], [9, 77], [10, 81], [12, 79, 0.8], [13, 76, 0.8]]),
      ...tune('bass', A, [[0, 48, 0.6], [4, 55, 0.5], [8, 53, 0.6], [12, 48, 0.5]])],
      drums: hits('shaker', A, every(8, 2), 0.025) },
  },
  bubble: {
    // Popping bubbles in D major over a plucked bass.
    ring: { seconds: 32 * B, loop: true, room: 0.05, peak: 0.8, notes: [
      ...tune('bubble', B, [[0, 74], [1, 78], [2, 81], [4, 81], [5, 83], [6, 81], [8, 79], [9, 83], [10, 86], [12, 83], [14, 79],
        [16, 81], [17, 76], [18, 81], [20, 85], [22, 81], [24, 86], [26, 81], [27, 83], [28, 86]]),
      ...tune('uke', B, [[2, 66, 0.35], [6, 69, 0.35], [10, 67, 0.35], [14, 71, 0.35], [18, 69, 0.35], [22, 73, 0.35], [26, 69, 0.35], [28, 74, 0.35]]),
      ...tune('bass', B, [[0, 50], [3, 57, 0.7], [4, 50, 0.8], [8, 55], [11, 59, 0.7], [12, 55, 0.8], [16, 57], [19, 52, 0.7], [20, 57, 0.8], [24, 50], [28, 50]])],
      drums: [...hits('shaker', B, every(15, 2, 1), 0.05), ...hits('clap', B, [4, 12, 20, 28], 0.1)] },
    message: { seconds: 0.8, room: 0.08, peak: 0.42, notes: tune('softBubble', 0.14, [[0, 62, 0.8], [1, 69]]) },
    wait: { seconds: 16 * B, loop: true, room: 0.06, peak: 0.42, notes: [
      ...tune('bubble', B, [[0, 69], [1, 74], [2, 78], [4, 74, 0.7], [8, 71], [9, 74], [10, 79], [12, 78, 0.7]]),
      ...tune('bass', B, [[0, 50, 0.5], [8, 55, 0.5]])] },
  },
  pixel: {
    // A cheerful little game tune in F major.
    ring: { seconds: 32 * C, loop: true, room: 0.03, peak: 0.68, notes: [
      ...tune('pixel', C, [[0, 77], [1, 81], [2, 84], [3, 89], [5, 84], [6, 86], [8, 82], [9, 86], [10, 89], [11, 86], [13, 82], [14, 84],
        [16, 81], [17, 84], [18, 89], [19, 84], [21, 81], [22, 79], [24, 79], [25, 84], [26, 88], [27, 84], [28, 89]]),
      ...tune('bass', C, [[0, 53], [2, 60, 0.7], [4, 53], [6, 60, 0.7], [8, 58], [10, 53, 0.7], [12, 58], [14, 53, 0.7],
        [16, 53], [18, 60, 0.7], [20, 53], [22, 60, 0.7], [24, 48], [26, 55, 0.7], [28, 53]])],
      drums: [...hits('shaker', C, every(29), 0.04), ...hits('clap', C, [4, 12, 20, 28], 0.09)] },
    message: { seconds: 0.9, room: 0.06, peak: 0.42, notes: tune('softPixel', 0.14, [[0, 65, 0.8], [1, 72]]) },
    wait: { seconds: 20 * C, loop: true, room: 0.04, peak: 0.34, notes: [
      ...tune('pixel', C, [[0, 72], [1, 77], [2, 81], [3, 77], [4, 84, 0.8], [10, 70], [11, 74], [12, 77], [13, 74], [14, 81, 0.8]]),
      ...tune('bass', C, [[0, 53, 0.5], [10, 58, 0.5]])] },
  },
};

const out = path.resolve(process.argv[2] || 'sounds');
fs.mkdirSync(out, { recursive: true });
for (const [set, sounds] of Object.entries(SETS))
  for (const [name, spec] of Object.entries(sounds)) fs.writeFileSync(path.join(out, set + '-' + name + '.wav'), render(spec));
