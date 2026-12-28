import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeStableBuildNumber } from "./write-mondchat-manifest.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

const SEMVER_RE = /^\d+\.\d+\.\d+$/;

const JADEKANINCHEN_JSON_FILES = [
  "apps/jadekaninchen/package.json",
  "apps/jadekaninchen/apps/daemon/package.json",
  "apps/jadekaninchen/apps/desktop/package.json",
  "apps/jadekaninchen/packages/core/package.json",
  "apps/jadekaninchen/packages/companion/package.json",
  "apps/jadekaninchen/packages/runtime-acp/package.json",
];

const JADEKANINCHEN_CARGO_TOML = "apps/jadekaninchen/apps/desktop/Cargo.toml";
const JADEKANINCHEN_CARGO_LOCK = "apps/jadekaninchen/Cargo.lock";
const MONDCHAT_PUBSPEC = "desktop/pubspec.yaml";

export function validateReleaseArgs(product, version) {
  if (product !== "mondchat" && product !== "jadekaninchen") {
    throw new Error(
      `Unsupported product "${product}". Expected "mondchat" or "jadekaninchen".`,
    );
  }
  const cleanVersion = String(version ?? "").trim();
  if (!SEMVER_RE.test(cleanVersion)) {
    throw new Error(
      `Release version must be strict X.Y.Z semver, got: "${version}"`,
    );
  }
  return {
    product,
    version: cleanVersion,
    tag: `${product}-v${cleanVersion}`,
  };
}

function replaceCargoPackageVersion(content, version) {
  const lines = content.split(/\r?\n/);
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  let inPackage = false;
  let updated = false;

  const next = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inPackage = trimmed === "[package]";
      return line;
    }
    if (inPackage && !updated && /^version\s*=\s*"[^"]+"/.test(trimmed)) {
      updated = true;
      return line.replace(/version\s*=\s*"[^"]+"/, `version = "${version}"`);
    }
    return line;
  });

  if (!updated) {
    throw new Error("Could not locate [package] version in Cargo.toml");
  }
  return next.join(newline);
}

function replaceCargoLockPackageVersion(content, packageName, version) {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  let matchedPackage = false;
  let updated = false;

  const next = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed === `name = "${packageName}"`) {
      matchedPackage = true;
      return line;
    }
    if (matchedPackage && !updated && /^version\s*=\s*"[^"]+"/.test(trimmed)) {
      updated = true;
      matchedPackage = false;
      return line.replace(/version\s*=\s*"[^"]+"/, `version = "${version}"`);
    }
    if (trimmed.startsWith("[[package]]")) {
      matchedPackage = false;
    }
    return line;
  });

  if (!updated) {
    throw new Error(`Could not locate "${packageName}" version in Cargo.lock`);
  }
  return next.join(newline);
}

export function bumpMondchatVersion(
  repoRoot,
  version,
  { dryRun = false } = {},
) {
  const pubspecPath = path.join(repoRoot, MONDCHAT_PUBSPEC);
  const raw = fs.readFileSync(pubspecPath, "utf8");
  const buildCode = computeStableBuildNumber(version);
  const next = raw.replace(/^(version:\s*)(\S+)/m, `$1${version}+${buildCode}`);
  if (next === raw && !raw.includes(`version: ${version}+${buildCode}`)) {
    throw new Error(`Could not find version field in ${MONDCHAT_PUBSPEC}`);
  }
  if (!dryRun) {
    fs.writeFileSync(pubspecPath, next, "utf8");
  }
  return {
    version,
    buildCode,
    changedFiles: [MONDCHAT_PUBSPEC],
  };
}

export function bumpJadekaninchenVersion(
  repoRoot,
  version,
  { dryRun = false } = {},
) {
  const changedFiles = [];

  for (const rel of JADEKANINCHEN_JSON_FILES) {
    const full = path.join(repoRoot, rel);
    const raw = fs.readFileSync(full, "utf8");
    const parsed = JSON.parse(raw);
    parsed.version = version;
    const next = `${JSON.stringify(parsed, null, 2)}\n`;
    if (!dryRun) {
      fs.writeFileSync(full, next, "utf8");
    }
    changedFiles.push(rel);
  }

  const cargoPath = path.join(repoRoot, JADEKANINCHEN_CARGO_TOML);
  const nextCargo = replaceCargoPackageVersion(
    fs.readFileSync(cargoPath, "utf8"),
    version,
  );
  if (!dryRun) {
    fs.writeFileSync(cargoPath, nextCargo, "utf8");
  }
  changedFiles.push(JADEKANINCHEN_CARGO_TOML);

  const lockPath = path.join(repoRoot, JADEKANINCHEN_CARGO_LOCK);
  if (fs.existsSync(lockPath)) {
    // Keep Cargo.lock in sync so `cargo fetch --locked` and CI release builds stay deterministic.
    const nextLock = replaceCargoLockPackageVersion(
      fs.readFileSync(lockPath, "utf8"),
      "jadekaninchen-desktop",
      version,
    );
    if (!dryRun) {
      fs.writeFileSync(lockPath, nextLock, "utf8");
    }
    changedFiles.push(JADEKANINCHEN_CARGO_LOCK);
  }

  return { version, changedFiles };
}

function runGit(repoRoot, args) {
  const res = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (res.error) {
    throw new Error(`Failed to execute git: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${res.status}): ${(res.stderr || res.stdout).trim()}`,
    );
  }
  return (res.stdout ?? "").trim();
}

export function prepareRelease({
  repoRoot = DEFAULT_REPO_ROOT,
  product,
  version,
  dryRun = false,
  allowDirty = false,
  allowBranch = false,
  noGit = false,
}) {
  const validated = validateReleaseArgs(product, version);

  if (!noGit) {
    const branch = runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (!allowBranch && branch !== "main") {
      throw new Error(
        `Releases must be cut from "main" (currently on "${branch}"). Pass --allow-branch to override or switch to main.`,
      );
    }
    const status = runGit(repoRoot, ["status", "--porcelain"]);
    if (!allowDirty && status.length > 0) {
      throw new Error(
        "Working tree has uncommitted changes. Commit/stash them first or pass --allow-dirty.",
      );
    }
    const existingTag = runGit(repoRoot, ["tag", "-l", validated.tag]);
    if (existingTag === validated.tag) {
      throw new Error(`Tag "${validated.tag}" already exists locally.`);
    }
    const remoteTag = runGit(repoRoot, [
      "ls-remote",
      "--tags",
      "origin",
      `refs/tags/${validated.tag}`,
    ]);
    if (remoteTag.length > 0) {
      throw new Error(
        `Tag "${validated.tag}" already exists on origin. Use a new version; existing release tags are immutable.`,
      );
    }
  }

  const bump =
    product === "mondchat"
      ? bumpMondchatVersion(repoRoot, validated.version, { dryRun })
      : bumpJadekaninchenVersion(repoRoot, validated.version, { dryRun });

  const displayName = product === "mondchat" ? "MondChat" : "Jadekaninchen";
  const commitMessage = `发布 ${displayName} v${validated.version}`;

  if (!noGit && !dryRun) {
    runGit(repoRoot, ["add", ...bump.changedFiles]);
    runGit(repoRoot, ["commit", "-m", commitMessage]);
    runGit(repoRoot, [
      "tag",
      "-a",
      validated.tag,
      "-m",
      `${displayName} v${validated.version}`,
    ]);
  }

  return {
    ...validated,
    ...bump,
    commitMessage,
    pushCommand: `git push origin main --follow-tags`,
  };
}

function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((arg) => arg.startsWith("--")));
  const positional = args.filter((arg) => !arg.startsWith("--"));

  if (positional.length < 2 || flags.has("--help")) {
    console.log(
      "Usage: node .github/scripts/release.mjs <mondchat|jadekaninchen> <X.Y.Z> [--dry-run] [--allow-dirty] [--allow-branch] [--no-git]",
    );
    process.exit(flags.has("--help") ? 0 : 1);
  }

  const [product, version] = positional;
  const result = prepareRelease({
    product,
    version,
    dryRun: flags.has("--dry-run"),
    allowDirty: flags.has("--allow-dirty"),
    allowBranch: flags.has("--allow-branch"),
    noGit: flags.has("--no-git"),
  });

  console.log(
    `[release] ${flags.has("--dry-run") ? "Dry run" : "Prepared"} ${result.tag}`,
  );
  console.log(`[release] Files: ${result.changedFiles.join(", ")}`);
  if (!flags.has("--dry-run") && !flags.has("--no-git")) {
    console.log(`[release] Commit created: ${result.commitMessage}`);
    console.log(`[release] Tag created: ${result.tag}`);
    console.log(`[release] Next step: ${result.pushCommand}`);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    console.error(
      `[release] ERROR: ${error instanceof Error ? error.message : error}`,
    );
    process.exit(1);
  }
}
