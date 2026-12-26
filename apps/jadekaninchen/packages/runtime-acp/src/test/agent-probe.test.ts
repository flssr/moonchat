import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseWindowsShortcutTarget } from "../agent-probe.js";
import {
  resolveCommandPath,
  resolveSpawnSpec,
  sanitizeChildEnv,
  withNodeRuntimeOnPath,
} from "../index.js";

function makeLinkInfoLink(base: string, suffix = ""): Buffer {
  const baseBytes = Buffer.from(base, "latin1");
  const suffixBytes = Buffer.from(suffix, "latin1");
  const headerSize = 0x1c;
  const baseOffset = headerSize;
  const suffixOffset = baseOffset + baseBytes.length + 1;
  const infoSize = suffixOffset + suffixBytes.length + 1;
  const buffer = Buffer.alloc(76 + infoSize);
  buffer.writeUInt32LE(0x4c, 0);
  buffer.writeUInt32LE(0x02, 20);
  buffer.writeUInt32LE(infoSize, 76);
  buffer.writeUInt32LE(headerSize, 80);
  buffer.writeUInt32LE(0x01, 84);
  buffer.writeUInt32LE(baseOffset, 76 + 16);
  buffer.writeUInt32LE(suffixOffset, 76 + 24);
  baseBytes.copy(buffer, 76 + baseOffset);
  suffixBytes.copy(buffer, 76 + suffixOffset);
  return buffer;
}

function makeUnicodeLinkInfoLink(base: string, suffix: string): Buffer {
  const baseBytes = Buffer.from(`${base}\0`, "utf16le");
  const suffixBytes = Buffer.from(`${suffix}\0`, "utf16le");
  const headerSize = 0x24;
  const baseOffset = headerSize;
  const suffixOffset = baseOffset + baseBytes.length;
  const infoSize = suffixOffset + suffixBytes.length;
  const buffer = Buffer.alloc(76 + infoSize);
  buffer.writeUInt32LE(0x4c, 0);
  buffer.writeUInt32LE(0x02, 20);
  buffer.writeUInt32LE(infoSize, 76);
  buffer.writeUInt32LE(headerSize, 80);
  buffer.writeUInt32LE(0x01, 84);
  buffer.writeUInt32LE(baseOffset, 76 + 16);
  buffer.writeUInt32LE(suffixOffset, 76 + 24);
  buffer.writeUInt32LE(baseOffset, 76 + 28);
  buffer.writeUInt32LE(suffixOffset, 76 + 32);
  baseBytes.copy(buffer, 76 + baseOffset);
  suffixBytes.copy(buffer, 76 + suffixOffset);
  return buffer;
}

function makeStringDataLink(
  name: string,
  relative: string,
  unicode: boolean,
): Buffer {
  const encoding = unicode ? "utf16le" : "latin1";
  const nameBytes = Buffer.from(name, encoding);
  const relativeBytes = Buffer.from(relative, encoding);
  const buffer = Buffer.alloc(
    76 + 2 + nameBytes.length + 2 + relativeBytes.length,
  );
  buffer.writeUInt32LE(0x4c, 0);
  buffer.writeUInt32LE(0x04 | 0x08 | (unicode ? 0x80 : 0), 20);
  let offset = 76;
  buffer.writeUInt16LE(name.length, offset);
  offset += 2;
  nameBytes.copy(buffer, offset);
  offset += nameBytes.length;
  buffer.writeUInt16LE(relative.length, offset);
  offset += 2;
  relativeBytes.copy(buffer, offset);
  return buffer;
}

function baseWindowsEnv(
  root: string,
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    PATH: "",
    APPDATA: path.join(root, "roaming"),
    LOCALAPPDATA: path.join(root, "local"),
    USERPROFILE: path.join(root, "home"),
    PROGRAMDATA: path.join(root, "programdata"),
    PROGRAMFILES: path.join(root, "pf"),
    "PROGRAMFILES(X86)": path.join(root, "pf86"),
    SYSTEMDRIVE: root.slice(0, 2),
    COMSPEC: "C:\\Windows\\System32\\cmd.exe",
    ...overrides,
  };
}

describe("child environment helpers", () => {
  it("appends the bundled Node dir as fallback without duplicating PATH", () => {
    const nodeDir = path.dirname(process.execPath);
    const withNode = withNodeRuntimeOnPath({ PATH: "/custom/bin" });
    const dirs = (withNode.PATH ?? "").split(path.delimiter);
    assert.equal(dirs[0], "/custom/bin");
    assert.equal(dirs.at(-1), nodeDir);
    assert.deepEqual(withNodeRuntimeOnPath(withNode), withNode);
    assert.equal(withNodeRuntimeOnPath({}).PATH, nodeDir);
  });

  it("replaces case-equivalent extra env keys on Windows", () => {
    const env = sanitizeChildEnv(
      { Path: "C:\\system" },
      { PATH: "C:\\custom" },
      [],
      "win32",
    );
    assert.equal(env.Path, undefined);
    assert.equal(env.PATH, "C:\\custom");
    assert.deepEqual(
      Object.keys(env).filter((key) => key.toUpperCase() === "PATH"),
      ["PATH"],
    );
  });
});

describe("Windows .lnk shortcut target parsing", () => {
  it("reads LinkInfo base + common suffix and joins missing separators", () => {
    const link = makeLinkInfoLink("C:\\Apps", "bin\\dsh.cmd");
    assert.equal(parseWindowsShortcutTarget(link), "C:\\Apps\\bin\\dsh.cmd");
    assert.equal(parseWindowsShortcutTarget(Buffer.alloc(10)), null);
  });

  it("reads Unicode LinkInfo offsets", () => {
    const link = makeUnicodeLinkInfoLink("C:\\工具\\", "agent.exe");
    assert.equal(parseWindowsShortcutTarget(link), "C:\\工具\\agent.exe");
  });

  it("skips HasName before RelativePath", () => {
    for (const unicode of [false, true]) {
      const link = makeStringDataLink(
        "Shortcut description",
        "..\\tools\\agy.exe",
        unicode,
      );
      assert.equal(parseWindowsShortcutTarget(link), "..\\tools\\agy.exe");
    }
  });

  it("rejects malformed LinkInfo sizes", () => {
    const zeroSize = Buffer.alloc(76 + 0x1c);
    zeroSize.writeUInt32LE(0x4c, 0);
    zeroSize.writeUInt32LE(0x02, 20);
    zeroSize.writeUInt32LE(0, 76);
    zeroSize.writeUInt32LE(0x1c, 80);
    assert.equal(parseWindowsShortcutTarget(zeroSize), null);

    const oversized = Buffer.alloc(76 + 0x1c);
    oversized.writeUInt32LE(0x4c, 0);
    oversized.writeUInt32LE(0x02, 20);
    oversized.writeUInt32LE(0x100, 76);
    oversized.writeUInt32LE(0x1c, 80);
    assert.equal(parseWindowsShortcutTarget(oversized), null);
  });
});

describe("Windows agent probing", {
  skip: process.platform !== "win32",
}, () => {
  it("resolves known install locations without PATH", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jk-probe-known-"));
    try {
      const env = baseWindowsEnv(root);
      const agyPath = path.join(
        env.LOCALAPPDATA as string,
        "agy",
        "bin",
        "agy.exe",
      );
      const codexAcpPath = path.join(
        env.APPDATA as string,
        "npm",
        "codex-acp.cmd",
      );
      const opencodePath = path.join(
        env.LOCALAPPDATA as string,
        "Programs",
        "ai.opencode.desktop",
        "resources",
        "opencode-cli.exe",
      );
      for (const file of [agyPath, codexAcpPath, opencodePath]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "stub");
      }

      assert.deepEqual(resolveCommandPath("agy", { env, platform: "win32" }), {
        path: agyPath,
        source: "probe",
      });
      assert.deepEqual(
        resolveCommandPath("opencode", { env, platform: "win32" }),
        { path: opencodePath, source: "probe" },
      );
      assert.deepEqual(
        resolveCommandPath("codex-acp", { env, platform: "win32" }),
        { path: codexAcpPath, source: "probe" },
      );

      const spec = resolveSpawnSpec("codex-acp", ["--stdio"], {
        env,
        platform: "win32",
      });
      assert.equal(spec.command, "C:\\Windows\\System32\\cmd.exe");
      assert.equal(spec.windowsVerbatimArguments, true);
      assert.ok(spec.args.at(-1)?.includes(codexAcpPath));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("ignores extensionless shims on PATH and prefers spawnable .cmd", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jk-probe-shim-"));
    try {
      const binDir = path.join(root, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const extensionless = path.join(binDir, "codex-acp");
      const cmdPath = path.join(binDir, "codex-acp.cmd");
      const dottedCmdPath = path.join(binDir, "my.agent.cmd");
      fs.writeFileSync(extensionless, "#!/bin/sh\n");
      fs.writeFileSync(cmdPath, "@echo off\r\n");
      fs.writeFileSync(dottedCmdPath, "@echo off\r\n");
      const env = baseWindowsEnv(root, { PATH: binDir });

      const resolved = resolveCommandPath("codex-acp", {
        env,
        platform: "win32",
      });
      assert.equal(resolved?.path.toLowerCase(), cmdPath.toLowerCase());
      assert.equal(resolved?.source, "path");
      const dotted = resolveCommandPath("my.agent", { env, platform: "win32" });
      assert.equal(dotted?.path.toLowerCase(), dottedCmdPath.toLowerCase());
      const spec = resolveSpawnSpec("codex-acp", [], {
        env,
        platform: "win32",
      });
      assert.equal(spec.command, "C:\\Windows\\System32\\cmd.exe");
      assert.ok(spec.args.at(-1)?.includes("codex-acp.cmd"));

      fs.rmSync(cmdPath);
      assert.equal(
        resolveCommandPath("codex-acp", { env, platform: "win32" }),
        null,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds dsh and opencode via Start Menu shortcuts when PATH is empty", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jk-probe-shortcut-"));
    try {
      const env = baseWindowsEnv(root);
      const installDir = path.join(root, "apps", "DeepSeek Harness");
      const appExe = path.join(installDir, "DeepSeek Harness.exe");
      const dshPath = path.join(
        installDir,
        "resources",
        "runtime",
        "cli",
        "bin",
        "dsh.cmd",
      );
      fs.mkdirSync(path.dirname(dshPath), { recursive: true });
      fs.writeFileSync(appExe, "stub");
      fs.writeFileSync(dshPath, "stub");
      const opencodeDir = path.join(root, "OpenCode");
      const opencodeExe = path.join(opencodeDir, "OpenCode.exe");
      const opencodeCli = path.join(
        opencodeDir,
        "resources",
        "opencode-cli.exe",
      );
      fs.mkdirSync(path.dirname(opencodeCli), { recursive: true });
      fs.writeFileSync(opencodeExe, "stub");
      fs.writeFileSync(opencodeCli, "stub");
      const startMenuDir = path.join(
        env.APPDATA as string,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
      );
      fs.mkdirSync(startMenuDir, { recursive: true });
      fs.writeFileSync(
        path.join(startMenuDir, "DeepSeek Harness.lnk"),
        makeLinkInfoLink(appExe),
      );
      fs.writeFileSync(
        path.join(startMenuDir, "OpenCode.lnk"),
        makeLinkInfoLink(opencodeExe),
      );

      assert.deepEqual(resolveCommandPath("dsh", { env, platform: "win32" }), {
        path: dshPath,
        source: "probe",
      });
      assert.deepEqual(
        resolveCommandPath("opencode", { env, platform: "win32" }),
        { path: opencodeCli, source: "probe" },
      );
      const spec = resolveSpawnSpec("dsh", ["--profile", "acp"], {
        env,
        platform: "win32",
      });
      assert.equal(spec.command, "C:\\Windows\\System32\\cmd.exe");
      assert.ok(spec.args.at(-1)?.includes(dshPath));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects UNC and device shortcut targets", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jk-probe-unc-"));
    try {
      const env = baseWindowsEnv(root);
      const startMenuDir = path.join(
        env.APPDATA as string,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
      );
      fs.mkdirSync(startMenuDir, { recursive: true });
      const targets = [
        "\\\\server\\share\\DeepSeek Harness.exe",
        "\\\\?\\C:\\tools\\DeepSeek Harness.exe",
        "\\\\.\\pipe\\DeepSeek Harness.exe",
      ];
      for (const [index, target] of targets.entries()) {
        fs.writeFileSync(
          path.join(startMenuDir, `DeepSeek Harness ${index}.lnk`),
          makeLinkInfoLink(target),
        );
      }
      assert.equal(resolveCommandPath("dsh", { env, platform: "win32" }), null);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("skips oversized shortcuts and does not scan shortcuts for unknown commands", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jk-probe-limits-"));
    try {
      const env = baseWindowsEnv(root);
      const installDir = path.join(root, "DeepSeek Harness");
      const appExe = path.join(installDir, "DeepSeek Harness.exe");
      const dshPath = path.join(
        installDir,
        "resources",
        "runtime",
        "cli",
        "bin",
        "dsh.cmd",
      );
      fs.mkdirSync(path.dirname(dshPath), { recursive: true });
      fs.writeFileSync(appExe, "stub");
      fs.writeFileSync(dshPath, "stub");
      const startMenuDir = path.join(
        env.APPDATA as string,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
      );
      fs.mkdirSync(startMenuDir, { recursive: true });
      const oversized = Buffer.concat([
        makeLinkInfoLink(appExe),
        Buffer.alloc(70 * 1024),
      ]);
      fs.writeFileSync(
        path.join(startMenuDir, "DeepSeek Harness.lnk"),
        oversized,
      );
      const unknownExe = path.join(root, "tools", "unknown-agent.exe");
      fs.mkdirSync(path.dirname(unknownExe), { recursive: true });
      fs.writeFileSync(unknownExe, "stub");
      fs.writeFileSync(
        path.join(startMenuDir, "unknown-agent.lnk"),
        makeLinkInfoLink(unknownExe),
      );
      assert.equal(resolveCommandPath("dsh", { env, platform: "win32" }), null);
      assert.equal(
        resolveCommandPath("unknown-agent", { env, platform: "win32" }),
        null,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers PATH over installer probes", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jk-probe-path-"));
    try {
      const binDir = path.join(root, "bin");
      const localAppData = path.join(root, "local");
      const probed = path.join(localAppData, "agy", "bin", "agy.exe");
      const onPath = path.join(binDir, "agy.exe");
      for (const file of [probed, onPath]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "stub");
      }
      const env = baseWindowsEnv(root, {
        PATH: binDir,
        LOCALAPPDATA: localAppData,
      });
      const resolved = resolveCommandPath("agy", { env, platform: "win32" });
      assert.equal(resolved?.path.toLowerCase(), onPath.toLowerCase());
      assert.equal(resolved?.source, "path");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("POSIX agent probing", { skip: process.platform === "win32" }, () => {
  it("resolves ~/.local/bin agents without PATH", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jk-probe-posix-"));
    try {
      const agyPath = path.join(root, ".local", "bin", "agy");
      fs.mkdirSync(path.dirname(agyPath), { recursive: true });
      fs.writeFileSync(agyPath, "#!/bin/sh\n");
      fs.chmodSync(agyPath, 0o755);
      const env: NodeJS.ProcessEnv = { PATH: "", HOME: root };
      assert.deepEqual(resolveCommandPath("agy", { env, platform: "linux" }), {
        path: agyPath,
        source: "probe",
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
