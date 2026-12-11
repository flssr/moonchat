import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_DIR, '../../../..');
const SOURCE_SVG = path.join(REPO_ROOT, 'integrations', 'jadekaninchen', 'icon.svg');
const OUT_DIR = path.join(DESKTOP_DIR, 'build');

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function parseHexColor(hex, fallback) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return fallback;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Signed distance to rounded rectangle centered at (cx, cy) with half-size (hx, hy) and radius r
function sdRoundedBox(px, py, cx, cy, hx, hy, r) {
  const qx = Math.abs(px - cx) - (hx - r);
  const qy = Math.abs(py - cy) - (hy - r);
  const mx = Math.max(qx, 0);
  const my = Math.max(qy, 0);
  return Math.hypot(mx, my) + Math.min(Math.max(qx, qy), 0) - r;
}

// Distance from point (px, py) to line segment (ax, ay)-(bx, by)
function distSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

/**
 * Renders `integrations/jadekaninchen/icon.svg` (24x24 viewBox) with 4x supersampling
 * onto a sleek dark rounded app badge (#0f1318).
 */
function renderIconRgba(size, accentRgb) {
  const bgRgb = [15, 19, 24]; // #0f1318
  const borderRgb = [36, 46, 62];
  const out = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          // Map pixel sample to 24x24 viewBox (with gentle padding so stroke stays crisp)
          const u = ((x + (sx + 0.5) / ss) / size) * 24;
          const v = ((y + (sy + 0.5) / ss) / size) * 24;

          // Outer dark rounded tile
          const dTile = sdRoundedBox(u, v, 12, 12, 11.4, 11.4, 5.0);
          if (dTile > 0) {
            continue;
          }

          // Subtle inner rim
          let pr = bgRgb[0];
          let pg = bgRgb[1];
          let pb = bgRgb[2];
          if (dTile > -0.65) {
            pr = borderRgb[0];
            pg = borderRgb[1];
            pb = borderRgb[2];
          }

          // Geometry directly from integrations/jadekaninchen/icon.svg:
          // <rect x="2.5" y="4.5" width="19" height="13" rx="3.5" stroke="#4a7dff" stroke-width="1.6"/>
          // <path d="M7 20.2l3.4-2.7" stroke="#4a7dff" stroke-width="1.6" stroke-linecap="round"/>
          // <circle cx="8.2" cy="11" r="1.35"/> <circle cx="12" cy="11" r="1.35"/> <circle cx="15.8" cy="11" r="1.35"/>
          const su = (u - 12) * 1.08 + 12;
          const sv = (v - 12) * 1.08 + 12;

          const dRect = Math.abs(sdRoundedBox(su, sv, 12, 11, 9.5, 6.5, 3.5)) - 0.8;
          const dTail = distSegment(su, sv, 7.0, 20.2, 10.4, 17.5) - 0.8;
          const dDot1 = Math.hypot(su - 8.2, sv - 11.0) - 1.35;
          const dDot2 = Math.hypot(su - 12.0, sv - 11.0) - 1.35;
          const dDot3 = Math.hypot(su - 15.8, sv - 11.0) - 1.35;

          const dFg = Math.min(dRect, dTail, dDot1, dDot2, dDot3);
          if (dFg <= 0) {
            pr = accentRgb[0];
            pg = accentRgb[1];
            pb = accentRgb[2];
          }

          rAcc += pr;
          gAcc += pg;
          bAcc += pb;
          aAcc += 255;
        }
      }

      const samples = ss * ss;
      const idx = (y * size + x) * 4;
      const alpha = Math.round(aAcc / samples);
      if (alpha === 0) {
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
        out[idx + 3] = 0;
      } else {
        // Un-premultiply by covered subsamples
        const covered = aAcc / 255;
        out[idx] = Math.min(255, Math.round(rAcc / covered));
        out[idx + 1] = Math.min(255, Math.round(gAcc / covered));
        out[idx + 2] = Math.min(255, Math.round(bAcc / covered));
        out[idx + 3] = alpha;
      }
    }
  }
  return out;
}

/**
 * Wraps PNG buffers into a standard Windows multi-resolution `.ico` file (PNG-in-ICO format).
 */
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;
  for (const { size, png } of entries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

export function generateDesktopIcons() {
  if (!fs.existsSync(SOURCE_SVG)) {
    throw new Error(`Source SVG icon not found: ${SOURCE_SVG}`);
  }
  const svgContent = fs.readFileSync(SOURCE_SVG, 'utf8');
  const colorMatch = svgContent.match(/stroke="(#[0-9a-f]{6})"/i);
  const accentRgb = parseHexColor(colorMatch?.[1], [74, 125, 255]);

  fs.mkdirSync(OUT_DIR, { recursive: true });

  const sizes = [16, 32, 48, 64, 128, 256];
  const entries = sizes.map((size) => ({
    size,
    png: encodePng(size, size, renderIconRgba(size, accentRgb)),
  }));

  const png256 = entries.find((e) => e.size === 256).png;
  const icoBuf = encodeIco(entries);

  const pngOut = path.join(OUT_DIR, 'icon.png');
  const icoOut = path.join(OUT_DIR, 'icon.ico');
  fs.writeFileSync(pngOut, png256);
  fs.writeFileSync(icoOut, icoBuf);

  return { pngOut, icoOut, sourceSvg: SOURCE_SVG };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = generateDesktopIcons();
  console.log(`Generated icons from ${res.sourceSvg}:\n  - ${res.pngOut}\n  - ${res.icoOut}`);
}
