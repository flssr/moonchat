import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const siteDir = path.join(root, "site");
const requiredFiles = [
  "index.html",
  "styles.css",
  "app.js",
  "sky.js",
  "assets/mondchat-logo.svg",
];
let failed = false;

function fail(message) {
  console.error(message);
  failed = true;
}

for (const rel of requiredFiles) {
  const file = path.join(siteDir, rel);
  if (
    !fs.existsSync(file) ||
    !fs.statSync(file).isFile() ||
    fs.statSync(file).size === 0
  ) {
    fail(`Missing or empty required site file: site/${rel}`);
  }
}

function listJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

if (fs.existsSync(siteDir) && fs.statSync(siteDir).isDirectory()) {
  for (const file of listJsFiles(siteDir)) {
    const result = spawnSync(process.execPath, ["--check", file], {
      encoding: "utf8",
    });
    if (result.status !== 0) {
      const rel = path.relative(root, file).split(path.sep).join("/");
      fail(
        `Syntax check failed for ${rel}:\n${result.stderr || result.stdout}`,
      );
    }
  }
}

const indexPath = path.join(siteDir, "index.html");
if (fs.existsSync(indexPath)) {
  const rawHtml = fs.readFileSync(indexPath, "utf8");
  // Strip comments and inline script/style bodies while keeping opening tags (e.g. <script src>).
  const html = rawHtml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /(<(?:script|style)\b[^>]*>)[\s\S]*?(<\/(?:script|style)>)/gi,
      "$1$2",
    );
  const refs = [...html.matchAll(/\b(?:href|src)\s*=\s*(["'])(.*?)\1/gi)].map(
    (m) => m[2].trim(),
  );
  for (const ref of refs) {
    if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) continue;
    const clean = ref.split("#")[0].split("?")[0];
    if (!clean) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(clean);
    } catch {
      fail(
        `site/index.html contains a malformed percent-encoded reference: ${ref}`,
      );
      continue;
    }
    if (clean.includes("\\") || decoded.includes("\\")) {
      fail(`site/index.html reference must use forward slashes: ${ref}`);
      continue;
    }
    const target = decoded.startsWith("/")
      ? path.resolve(siteDir, `.${decoded}`)
      : path.resolve(siteDir, decoded);
    if (target !== siteDir && !target.startsWith(siteDir + path.sep)) {
      fail(`site/index.html references a path outside site/: ${ref}`);
    } else if (
      !fs.existsSync(target) ||
      !fs.statSync(target).isFile() ||
      fs.statSync(target).size === 0
    ) {
      fail(`site/index.html references a missing or empty local file: ${ref}`);
    }
  }
}

if (failed) process.exit(1);
console.log(
  `site checks passed (${requiredFiles.length} key files, local refs, JS syntax)`,
);
