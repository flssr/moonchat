import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const skippedDirs = new Set([
  '.git',
  '.gradle',
  '.idea',
  '.pnpm-store',
  '.thinkrail',
  '.vscode',
  'build',
  'CA-docs',
  'coverage',
  'dist',
  'node_modules',
  'old_docs',
  'release',
  'staged-resources',
  'target',
  '.dart_tool',
]);
let failed = false;
let linkCount = 0;

function fail(message) {
  console.error(message);
  failed = true;
}

function walk(dir, onFile) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && skippedDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, onFile);
    else if (entry.isFile()) onFile(full);
  }
}

if (fs.existsSync(path.join(root, 'integrations'))) {
  fail('Forbidden directory present: integrations/ (legacy OneBot bridge and DSH plugin were removed)');
}

const reportsDir = path.join(root, 'docs/reports');
if (fs.existsSync(reportsDir)) {
  const drafts = fs.readdirSync(reportsDir).filter((name) => name !== '.gitkeep');
  if (drafts.length > 0) {
    fail(`docs/reports/ must not contain one-off drafts: ${drafts.join(', ')}`);
  }
}

function stripCode(content) {
  return content.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

walk(root, (file) => {
  if (!file.endsWith('.md')) return;
  const relFile = path.relative(root, file).split(path.sep).join('/');
  const raw = fs.readFileSync(file, 'utf8');
  const content = stripCode(raw);
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    for (const match of lines[i].matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      let dest = match[1].trim();
      if (dest.startsWith('<')) {
        const end = dest.indexOf('>');
        if (end > 0) dest = dest.slice(1, end);
      } else {
        dest = dest.split(/\s+/)[0];
      }
      if (!dest || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(dest)) continue;
      const clean = dest.split('#')[0].split('?')[0];
      if (!clean) continue;
      linkCount += 1;
      let decoded;
      try {
        decoded = decodeURIComponent(clean);
      } catch {
        decoded = clean;
      }
      const target = decoded.startsWith('/')
        ? path.resolve(root, `.${decoded}`)
        : path.resolve(path.dirname(file), decoded);
      if (target !== root && !target.startsWith(root + path.sep)) {
        fail(`${relFile}:${i + 1}: link escapes repository: ${dest}`);
      } else if (!fs.existsSync(target)) {
        fail(`${relFile}:${i + 1}: broken relative link: ${dest}`);
      }
    }
  }
});

if (failed) process.exit(1);
console.log(`docs checks passed (${linkCount} relative links resolved, no forbidden paths)`);
