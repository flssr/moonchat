import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const SOURCE_ICO = path.join(DESKTOP_DIR, "assets", "icon.ico");
const OUT_DIR = path.join(DESKTOP_DIR, "build");

function extractPng256(ico) {
  const count = ico.readUInt16LE(4);
  for (let i = 0; i < count; i += 1) {
    const entry = 6 + i * 16;
    // ICO stores a 256px side as 0.
    if (ico[entry] !== 0) continue;
    const offset = ico.readUInt32LE(entry + 12);
    const data = ico.subarray(offset, offset + ico.readUInt32LE(entry + 8));
    if (data.toString("latin1", 1, 4) === "PNG") return data;
  }
  throw new Error(`No 256px PNG image in ${SOURCE_ICO}`);
}

export function generateDesktopIcons() {
  const pngOut = path.join(OUT_DIR, "icon.png");
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(pngOut, extractPng256(fs.readFileSync(SOURCE_ICO)));
  return { pngOut, sourceIco: SOURCE_ICO };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const res = generateDesktopIcons();
  console.log(`Extracted ${res.pngOut} from ${res.sourceIco}`);
}
