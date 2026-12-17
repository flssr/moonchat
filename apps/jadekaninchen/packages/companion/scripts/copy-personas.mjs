// Copies the bundled sample personas into `dist/personas` after TypeScript emits.
// `persona-service` resolves `<package>/dist/personas` for packaged builds, so the
// markdown files must travel with `dist/` even when `personas/` is not packaged.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const sourceDir = path.join(packageDir, "personas");
const targetDir = path.join(packageDir, "dist", "personas");

const personaFiles = fs
  .readdirSync(sourceDir)
  .filter((name) => name.endsWith(".md"));
if (personaFiles.length === 0) {
  throw new Error(`No persona markdown files found in ${sourceDir}`);
}

fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(targetDir, { recursive: true });
for (const name of personaFiles) {
  fs.copyFileSync(path.join(sourceDir, name), path.join(targetDir, name));
}

console.log(
  `[companion] Copied ${personaFiles.length} persona file(s) into dist/personas.`,
);
