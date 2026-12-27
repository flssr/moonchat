import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_DIR, "../..");
const MONOREPO_ROOT = path.resolve(WORKSPACE_ROOT, "../..");
const DEFAULT_PAYLOAD_DIR = path.join(
  WORKSPACE_ROOT,
  "release",
  "win-unpacked",
);
const DEFAULT_OUTPUT_DIR = path.join(WORKSPACE_ROOT, "release");
const SETUP_ISS = path.join(DESKTOP_DIR, "installer", "setup.iss");
const CHINESE_ISL = path.join(
  MONOREPO_ROOT,
  "desktop",
  "installer",
  "lang",
  "ChineseSimplified.isl",
);

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

export function resolveIscc(explicitPath = process.env.ISCC) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) {
      throw new Error(`ISCC not found at ${explicitPath}`);
    }
    return explicitPath;
  }

  const finder = process.platform === "win32" ? "where" : "which";
  const found = spawnSync(finder, ["iscc"], { encoding: "utf8" });
  if (!found.error && found.status === 0) {
    const candidate = (found.stdout ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fs.existsSync(line));
    if (candidate) return candidate;
  }

  const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const pf = process.env.ProgramFiles ?? "C:\\Program Files";
  const candidates = [
    path.join(pf86, "Inno Setup 6", "ISCC.exe"),
    path.join(pf, "Inno Setup 6", "ISCC.exe"),
    path.join(pf86, "Inno Setup 7", "ISCC.exe"),
    path.join(pf, "Inno Setup 7", "ISCC.exe"),
  ];
  const hit = candidates.find((candidate) => fs.existsSync(candidate));
  if (!hit) {
    throw new Error(
      "ISCC.exe not found; install Inno Setup 6 or set ISCC=/path/to/ISCC.exe",
    );
  }
  return hit;
}

export function extractNumericVersion(version) {
  const match = String(version ?? "")
    .trim()
    .match(/^(\d+\.\d+\.\d+)/);
  if (!match) {
    throw new Error(`Invalid semver version for installer: "${version}"`);
  }
  return match[1];
}

export function buildInstaller({
  payloadDir = DEFAULT_PAYLOAD_DIR,
  outputDir = DEFAULT_OUTPUT_DIR,
  version,
  displayVersion,
  outputBaseFilename,
  isccPath,
} = {}) {
  const exePath = path.join(payloadDir, "Jadekaninchen.exe");
  if (!fs.existsSync(exePath)) {
    throw new Error(`Packaged Jadekaninchen.exe missing in ${payloadDir}`);
  }
  if (!fs.existsSync(SETUP_ISS)) {
    throw new Error(`Installer script missing: ${SETUP_ISS}`);
  }
  if (!fs.existsSync(CHINESE_ISL)) {
    throw new Error(`Chinese language file missing: ${CHINESE_ISL}`);
  }

  const pkg = JSON.parse(
    fs.readFileSync(path.join(WORKSPACE_ROOT, "package.json"), "utf8"),
  );
  const rawVersion = (version ?? pkg.version ?? "").trim();
  const numericVersion = extractNumericVersion(rawVersion);
  const resolvedDisplay = (displayVersion ?? rawVersion).trim();
  const resolvedBaseName = (
    outputBaseFilename ?? `Jadekaninchen-Setup-${numericVersion}`
  ).trim();

  fs.mkdirSync(outputDir, { recursive: true });
  const iscc = resolveIscc(isccPath);

  const res = spawnSync(
    iscc,
    [
      `/DPayloadDir=${path.resolve(payloadDir)}`,
      `/DOutputDir=${path.resolve(outputDir)}`,
      `/DMyAppVersion=${numericVersion}`,
      `/DMyAppVerName=Jadekaninchen ${resolvedDisplay}`,
      `/DOutputBaseFilename=${resolvedBaseName}`,
      `/DChineseIslPath=${path.resolve(CHINESE_ISL)}`,
      SETUP_ISS,
    ],
    { stdio: "inherit" },
  );
  if (res.error) {
    throw new Error(`Failed to invoke ISCC (${iscc}): ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`ISCC failed with exit code ${res.status ?? "null"}`);
  }

  const installerPath = path.join(outputDir, `${resolvedBaseName}.exe`);
  if (!fs.existsSync(installerPath) || fs.statSync(installerPath).size === 0) {
    throw new Error(`Installer artifact missing or empty: ${installerPath}`);
  }
  return { installerPath, numericVersion, displayVersion: resolvedDisplay };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const result = buildInstaller({
    payloadDir: getArgValue(args, "--payload-dir"),
    outputDir: getArgValue(args, "--output-dir"),
    version: getArgValue(args, "--version"),
    displayVersion: getArgValue(args, "--display-version"),
    outputBaseFilename: getArgValue(args, "--output-base"),
    isccPath: getArgValue(args, "--iscc"),
  });
  console.log(`[installer] Built ${result.installerPath}`);
}
