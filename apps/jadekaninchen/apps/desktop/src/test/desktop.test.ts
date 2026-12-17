import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  acquireSingleInstance,
  attachNavigationGuards,
  BACKGROUND_CLOSE_MARKER_FILE,
  focusMainWindow,
  handleWindowCloseToTray,
  installLoopbackTokenInjector,
  isExactOriginMatch,
  parseLoopbackOrigin,
  startDaemonWithRecovery,
  TRAY_MENU_LABELS,
  type BeforeSendHeadersListenerLike,
} from "../app-lifecycle.js";
import { DesktopControlClient } from "../control-client.js";
import {
  buildDaemonSpawnEnv,
  DaemonLauncher,
  DaemonVersionMismatchError,
  verifyVersionLockstep,
} from "../daemon-launcher.js";
import { writeCrashDiagnosticLog } from "../diagnostics.js";
import { checkForUpdates, compareSemver } from "../updater.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

describe("Phase 2: Electron Desktop Shell Isolation, Lifecycle & Control API Contract", () => {
  it("isolates Electron dependency strictly inside apps/desktop and keeps headless packages Electron-free", () => {
    const headlessPackages = [
      path.join(REPO_ROOT, "package.json"),
      path.join(REPO_ROOT, "packages/core/package.json"),
      path.join(REPO_ROOT, "packages/companion/package.json"),
      path.join(REPO_ROOT, "packages/runtime-acp/package.json"),
      path.join(REPO_ROOT, "packages/runtime-direct-llm/package.json"),
      path.join(REPO_ROOT, "apps/daemon/package.json"),
    ];
    for (const pkgPath of headlessPackages) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      assert.equal(
        Boolean(pkg.dependencies?.electron),
        false,
        `Unexpected electron dep in ${pkgPath}`,
      );
      assert.equal(
        Boolean(pkg.devDependencies?.electron),
        false,
        `Unexpected electron devDep in ${pkgPath}`,
      );
    }

    const desktopPkg = JSON.parse(
      fs.readFileSync(
        path.join(REPO_ROOT, "apps/desktop/package.json"),
        "utf8",
      ),
    ) as { devDependencies?: Record<string, string> };
    assert.ok(
      desktopPkg.devDependencies?.electron,
      "apps/desktop must declare electron",
    );
  });

  it("#6/#7/#9 enforces CJS preload without forwarding/token, loopback loadURL + header injection, launch error dialog, and ELECTRON_RUN_AS_NODE=1", () => {
    assert.throws(
      () => new DesktopControlClient({ baseUrl: "http://192.168.1.50:17890" }),
      /loopback/i,
    );
    const client = new DesktopControlClient({
      baseUrl: "http://127.0.0.1:17890",
    });
    assert.equal(client.url, "http://127.0.0.1:17890");

    // #6: Preload must compile as CommonJS (.cjs) under sandbox: true, with NO token and NO HTTP/control proxy
    const preloadCjsPath = path.join(
      REPO_ROOT,
      "apps/desktop/dist/preload.cjs",
    );
    assert.ok(fs.existsSync(preloadCjsPath), "dist/preload.cjs must exist");
    const preloadCjs = fs.readFileSync(preloadCjsPath, "utf8");
    assert.ok(
      preloadCjs.includes('require("electron")'),
      'preload.cjs must use CommonJS require("electron")',
    );
    assert.equal(
      /^\s*import\s+/m.test(preloadCjs),
      false,
      "preload.cjs must not contain ESM import",
    );
    assert.equal(
      preloadCjs.includes("jk:request"),
      false,
      "preload.cjs must not expose HTTP forwarding proxy",
    );
    assert.equal(
      preloadCjs.includes("jk:control"),
      false,
      "preload.cjs must not expose control forwarding proxy",
    );
    assert.equal(
      /x-jk-token|controlToken/i.test(preloadCjs),
      false,
      "preload.cjs must never touch control token",
    );
    assert.ok(
      preloadCjs.includes("getAppMeta"),
      "preload.cjs must retain boot metadata IPC",
    );

    // #6 & #7: Verify secure BrowserWindow flags, loopback loadURL, onBeforeSendHeaders, NO custom protocol, and error dialog
    const mainSrc = fs.readFileSync(
      path.join(REPO_ROOT, "apps/desktop/src/main.ts"),
      "utf8",
    );
    assert.ok(mainSrc.includes("./preload.cjs"));
    assert.ok(mainSrc.includes("contextIsolation: true"));
    assert.ok(mainSrc.includes("nodeIntegration: false"));
    assert.ok(mainSrc.includes("sandbox: true"));
    assert.ok(mainSrc.includes("dialog.showErrorBox"));
    assert.ok(mainSrc.includes("dialog.showMessageBox"));
    assert.ok(mainSrc.includes("app.exit(1)"));
    assert.ok(mainSrc.includes("installLoopbackTokenInjector"));
    assert.ok(mainSrc.includes("attachNavigationGuards"));
    assert.ok(mainSrc.includes("win.loadURL(`${activeOrigin}/`)"));
    assert.ok(mainSrc.includes("acquireSingleInstance"));
    assert.equal(
      mainSrc.includes("jk-app"),
      false,
      "Custom jk-app:// protocol must be removed",
    );
    assert.equal(
      mainSrc.includes("registerSchemesAsPrivileged"),
      false,
      "Custom scheme registration must be removed",
    );
    assert.equal(
      mainSrc.includes("protocol.handle"),
      false,
      "Custom protocol handler must be removed",
    );
    assert.equal(
      mainSrc.includes("jk:request"),
      false,
      "IPC HTTP proxy handler must be removed",
    );
    assert.equal(
      mainSrc.includes("jk:control"),
      false,
      "IPC control proxy handler must be removed",
    );
    assert.equal(TRAY_MENU_LABELS.OPEN_MAIN, "打开主界面");
    assert.equal(TRAY_MENU_LABELS.QUIT_AND_STOP, "退出（停止托管守护进程）");

    // #9: Daemon launcher sets ELECTRON_RUN_AS_NODE=1 and passes ephemeral token via env
    const env = buildDaemonSpawnEnv(
      { PATH: "/usr/bin" },
      { controlToken: "ephemeral_tok", omitTokenFromPidFile: true },
    );
    assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(env.JK_CONTROL_TOKEN, "ephemeral_tok");
    assert.equal(env.JK_OMIT_PID_TOKEN, "1");
  });

  it("injects X-JK-Token strictly for the exact daemon loopback origin and clears old listener on port rotation", () => {
    const calls: Array<{
      filter: { urls: string[] } | null;
      listener: BeforeSendHeadersListenerLike | null;
    }> = [];
    let activeFilter: { urls: string[] } | null = null;
    let activeListener: BeforeSendHeadersListenerLike | null = null;

    const fakeWebRequest = {
      onBeforeSendHeaders(
        arg1: { urls: string[] } | null,
        arg2?: BeforeSendHeadersListenerLike | null,
      ) {
        if (arg1 === null) {
          calls.push({ filter: null, listener: null });
          activeFilter = null;
          activeListener = null;
          return;
        }
        calls.push({ filter: arg1, listener: arg2 ?? null });
        activeFilter = arg1;
        activeListener = arg2 ?? null;
      },
    };

    const runRequest = (
      url: string,
      initialHeaders: Record<string, string> = {},
    ) => {
      assert.ok(
        activeListener,
        "Expected an active onBeforeSendHeaders listener",
      );
      let out: Record<string, string> = {};
      activeListener({ url, requestHeaders: initialHeaders }, (res) => {
        out = res.requestHeaders ?? {};
      });
      return out;
    };

    // Rejects non-loopback or missing-port URLs
    assert.throws(
      () => parseLoopbackOrigin("http://192.168.1.50:17890"),
      /non-loopback/i,
    );
    assert.throws(
      () => parseLoopbackOrigin("https://127.0.0.1:17890"),
      /http:\/\//i,
    );
    assert.throws(() => parseLoopbackOrigin("http://127.0.0.1"), /port/i);

    // 1. Install for ephemeral daemon port 51234
    const first = installLoopbackTokenInjector(
      fakeWebRequest,
      "http://127.0.0.1:51234",
      "secret_tok_1",
    );
    assert.equal(first.targetOrigin, "http://127.0.0.1:51234");
    assert.equal(
      calls[0].filter,
      null,
      "Must clear previous listener before registering",
    );
    assert.deepEqual(activeFilter, { urls: ["http://127.0.0.1:51234/*"] });

    // Exact origin receives X-JK-Token
    const okHeaders = runRequest("http://127.0.0.1:51234/api/status", {
      Accept: "application/json",
    });
    assert.equal(okHeaders["X-JK-Token"], "secret_tok_1");
    assert.equal(okHeaders.Accept, "application/json");

    // Different port, different hostname, different scheme, or external origin MUST NOT receive X-JK-Token
    const forbiddenUrls = [
      "http://127.0.0.1:17890/api/status",
      "http://localhost:51234/api/status",
      "https://127.0.0.1:51234/api/status",
      "https://evil.example/api/status",
      "http://127.0.0.1:51235/",
    ];
    for (const badUrl of forbiddenUrls) {
      const headers = runRequest(badUrl, { "x-jk-token": "spoofed" });
      assert.equal(
        headers["X-JK-Token"],
        undefined,
        `Must not inject X-JK-Token for ${badUrl}`,
      );
      assert.equal(
        headers["x-jk-token"],
        undefined,
        `Must strip stray x-jk-token for ${badUrl}`,
      );
    }

    // 2. Daemon restarts on new ephemeral port 62345 -> old listener cleared via null, old port no longer receives token
    const second = installLoopbackTokenInjector(
      fakeWebRequest,
      "http://127.0.0.1:62345",
      "secret_tok_2",
    );
    assert.equal(second.targetOrigin, "http://127.0.0.1:62345");
    assert.equal(
      calls[2].filter,
      null,
      "Must uninstall previous port listener before rebinding",
    );
    assert.deepEqual(activeFilter, { urls: ["http://127.0.0.1:62345/*"] });

    const oldPortHeaders = runRequest("http://127.0.0.1:51234/api/status");
    assert.equal(
      oldPortHeaders["X-JK-Token"],
      undefined,
      "Old daemon port must never receive new token",
    );
    const newPortHeaders = runRequest("http://127.0.0.1:62345/api/status");
    assert.equal(newPortHeaders["X-JK-Token"], "secret_tok_2");
  });

  it("blocks cross-origin will-navigate and denies all window.open popups via navigation guards", () => {
    let allowedOrigin = "http://127.0.0.1:51234";
    type NavFn = (event: { preventDefault(): void }, url: string) => void;
    type OpenFn = (details: { url: string }) => { action: "deny" | "allow" };
    let navListener: NavFn | undefined;
    let openHandler: OpenFn | undefined;
    const openedExternally: string[] = [];

    attachNavigationGuards(
      {
        on: (_evt, listener) => {
          navListener = listener;
        },
        setWindowOpenHandler: (handler) => {
          openHandler = handler;
        },
      },
      () => allowedOrigin,
      (url) => openedExternally.push(url),
    );

    if (!navListener || !openHandler) {
      assert.fail(
        "Expected navigation guards to register will-navigate and window open handler",
      );
    }
    const triggerNav: NavFn = navListener;
    const triggerOpen: OpenFn = openHandler;

    // Same-origin navigation allowed
    let prevented = false;
    triggerNav(
      {
        preventDefault: () => {
          prevented = true;
        },
      },
      "http://127.0.0.1:51234/settings",
    );
    assert.equal(prevented, false);

    // Cross-origin, different port, and file:// navigations denied
    for (const blocked of [
      "http://127.0.0.1:17890/",
      "http://localhost:51234/",
      "https://evil.example/phish",
      "file:///C:/Windows/win.ini",
    ]) {
      let blockedFlag = false;
      triggerNav(
        {
          preventDefault: () => {
            blockedFlag = true;
          },
        },
        blocked,
      );
      assert.equal(
        blockedFlag,
        true,
        `Expected will-navigate to block ${blocked}`,
      );
    }

    // Dynamic origin update after daemon restart is respected
    allowedOrigin = "http://127.0.0.1:62345";
    assert.equal(
      isExactOriginMatch("http://127.0.0.1:51234/", allowedOrigin),
      false,
    );
    assert.equal(
      isExactOriginMatch("http://127.0.0.1:62345/", allowedOrigin),
      true,
    );

    // window.open ALWAYS returns deny; safe https links forwarded to external browser, unsafe schemes dropped
    assert.deepEqual(
      triggerOpen({ url: "https://github.com/flssr/moonchat/releases" }),
      { action: "deny" },
    );
    assert.deepEqual(triggerOpen({ url: "http://127.0.0.1:62345/" }), {
      action: "deny",
    });
    assert.deepEqual(triggerOpen({ url: "javascript:alert(1)" }), {
      action: "deny",
    });
    assert.deepEqual(openedExternally, [
      "https://github.com/flssr/moonchat/releases",
    ]);
  });

  it("enforces single-instance lock: second instance quits immediately; primary focuses existing window on second-instance", () => {
    // 1. Secondary instance (lock denied) -> quits immediately, never registers listener
    let quitCalled = 0;
    let secondInstanceHandlers = 0;
    const secondaryOk = acquireSingleInstance(
      {
        requestSingleInstanceLock: () => false,
        quit: () => {
          quitCalled += 1;
        },
        on: () => {
          secondInstanceHandlers += 1;
        },
      },
      () => {
        throw new Error("Should not be invoked on secondary instance");
      },
    );
    assert.equal(secondaryOk, false);
    assert.equal(quitCalled, 1);
    assert.equal(secondInstanceHandlers, 0);

    // 2. Primary instance (lock acquired) -> focuses & restores minimized window on second-instance
    let capturedListener: (() => void) | null = null;
    const actions: string[] = [];
    const fakeWindow = {
      isMinimized: () => true,
      restore: () => actions.push("restore"),
      show: () => actions.push("show"),
      focus: () => actions.push("focus"),
    };
    const primaryOk = acquireSingleInstance(
      {
        requestSingleInstanceLock: () => true,
        quit: () => {
          throw new Error("Primary instance must not quit");
        },
        on: (_evt, listener) => {
          capturedListener = listener;
        },
      },
      () => focusMainWindow(fakeWindow),
    );
    assert.equal(primaryOk, true);
    assert.ok(capturedListener);
    (capturedListener as () => void)();
    assert.deepEqual(actions, ["restore", "show", "focus"]);
  });

  it("handles daemon startup failure: records crash diagnostic log, supports copy-diag/open-log/retry, and exits cleanly with code 1 on quit", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p2-fail-"));
    try {
      // Scenario A: Failure -> copy diagnostics -> open log -> quit (exit 1)
      const choices: Array<"copy-diag" | "open-log" | "quit"> = [
        "copy-diag",
        "open-log",
        "quit",
      ];
      let stopCalls = 0;
      const copied: string[] = [];
      const opened: string[] = [];
      let exitCode: number | null = null;
      let crashLogPath = "";

      const resQuit = await startDaemonWithRecovery({
        ensureRunning: async () => {
          throw new Error("simulated daemon boot failure");
        },
        stopIfOwned: async () => {
          stopCalls += 1;
        },
        logFilePath: path.join(tmpHome, "daemon.log"),
        dataDir: tmpHome,
        recordCrashDiagnostic: (err) => {
          const diag = writeCrashDiagnosticLog({
            homeDir: tmpHome,
            appVersion: "0.1.0",
            electronVersion: "35.7.5",
            nodeVersion: process.versions.node,
            platform: `${process.platform}-${process.arch}`,
            locale: "zh-CN",
            shellPid: process.pid,
            phase: "daemon-start",
            detail: err instanceof Error ? err.message : String(err),
          });
          crashLogPath = diag.filePath;
          return diag;
        },
        showFailureDialog: async () => choices.shift() ?? "quit",
        copyToClipboard: (text) => copied.push(text),
        openPath: async (p) => {
          opened.push(p);
        },
        exit: (code) => {
          exitCode = code;
        },
      });

      assert.equal(resQuit, null);
      assert.equal(stopCalls, 1);
      assert.equal(exitCode, 1);
      assert.equal(copied.length, 1);
      assert.ok(copied[0].includes("appVersion: 0.1.0"));
      assert.ok(copied[0].includes("phase: daemon-start"));
      assert.ok(copied[0].includes("simulated daemon boot failure"));
      assert.ok(
        fs.existsSync(crashLogPath),
        "Crash diagnostic file must exist under logs/crash-*.log",
      );
      assert.equal(opened[0], crashLogPath);

      // Scenario B: Failure on 1st attempt -> user clicks retry -> succeeds on 2nd attempt
      let attempts = 0;
      const resRetry = await startDaemonWithRecovery({
        ensureRunning: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error("transient port error");
          return { ok: true };
        },
        stopIfOwned: async () => {},
        logFilePath: path.join(tmpHome, "daemon.log"),
        dataDir: tmpHome,
        showFailureDialog: async () => "retry",
        openPath: async () => {},
        exit: () => {
          throw new Error("Should not exit when retry succeeds");
        },
      });
      assert.deepEqual(resRetry, { ok: true });
      assert.equal(attempts, 2);
    } finally {
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("asks once before minimizing to tray and persists background-close-confirmed marker", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p2-close-"));
    try {
      let promptCount = 0;
      let hideCount = 0;
      let quitCount = 0;

      // 1. First close -> asks once, writes marker, hides
      const first = await handleWindowCloseToTray({
        isQuitting: false,
        homeDir: tmpHome,
        confirmBackgroundClose: async () => {
          promptCount += 1;
          return "minimize";
        },
        hideWindow: () => {
          hideCount += 1;
        },
        quitApp: () => {
          quitCount += 1;
        },
      });
      assert.equal(first, "hidden");
      assert.equal(promptCount, 1);
      assert.equal(hideCount, 1);
      assert.equal(quitCount, 0);
      assert.ok(
        fs.existsSync(path.join(tmpHome, BACKGROUND_CLOSE_MARKER_FILE)),
      );

      // 2. Second close -> marker already exists -> hides silently without asking again
      const second = await handleWindowCloseToTray({
        isQuitting: false,
        homeDir: tmpHome,
        confirmBackgroundClose: async () => {
          promptCount += 1;
          return "minimize";
        },
        hideWindow: () => {
          hideCount += 1;
        },
        quitApp: () => {
          quitCount += 1;
        },
      });
      assert.equal(second, "hidden");
      assert.equal(promptCount, 1);
      assert.equal(hideCount, 2);

      // 3. When user chooses quit on first close (fresh dir) -> quits without writing marker
      const tmpHome2 = fs.mkdtempSync(
        path.join(os.tmpdir(), "jk-p2-close-quit-"),
      );
      try {
        const third = await handleWindowCloseToTray({
          isQuitting: false,
          homeDir: tmpHome2,
          confirmBackgroundClose: async () => "quit",
          hideWindow: () => {
            throw new Error("Should not hide when user chose quit");
          },
          quitApp: () => {
            quitCount += 1;
          },
        });
        assert.equal(third, "quit");
        assert.equal(quitCount, 1);
        assert.equal(
          fs.existsSync(path.join(tmpHome2, BACKGROUND_CLOSE_MARKER_FILE)),
          false,
        );
      } finally {
        fs.rmSync(tmpHome2, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 80,
        });
      }
    } finally {
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("enforces exact version lockstep across workspace packages and spawns daemon on random loopback port with memory-only token", async () => {
    const rootPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as {
      version: string;
    };
    for (const rel of [
      "apps/daemon/package.json",
      "apps/desktop/package.json",
      "apps/web/package.json",
      "packages/core/package.json",
      "packages/companion/package.json",
      "packages/runtime-acp/package.json",
      "packages/runtime-direct-llm/package.json",
    ]) {
      const p = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"),
      ) as { version: string };
      assert.equal(
        p.version,
        rootPkg.version,
        `Version lockstep mismatch in ${rel}`,
      );
    }

    assert.doesNotThrow(() => verifyVersionLockstep("0.1.0", "0.1.0"));
    assert.throws(
      () => verifyVersionLockstep("0.1.0", "0.0.9"),
      (err) =>
        err instanceof DaemonVersionMismatchError &&
        err.phase === "version-lockstep",
    );

    // Spawn real daemon via DaemonLauncher using port=0 (ephemeral random port) + memory-only token
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p2-ephemeral-"));
    const launcher = new DaemonLauncher({
      homeDir: tmpHome,
      port: 0,
      expectedVersion: rootPkg.version,
      nodeExecPath: process.execPath,
    });
    try {
      const started = await launcher.ensureRunning();
      assert.equal(started.spawnedByDesktop, true);
      assert.equal(started.daemonVersion, rootPkg.version);
      const origin = parseLoopbackOrigin(started.controlUrl);
      const parsed = new URL(origin);
      assert.equal(parsed.hostname, "127.0.0.1");
      const boundPort = Number(parsed.port);
      assert.ok(
        boundPort > 0 && boundPort !== 17890,
        `Expected ephemeral random port, got ${boundPort}`,
      );

      // Token MUST NOT be written to daemon.pid when managed by Desktop
      const pidFile = path.join(tmpHome, "daemon.pid");
      assert.ok(fs.existsSync(pidFile));
      const pidInfo = JSON.parse(fs.readFileSync(pidFile, "utf8")) as {
        token?: string;
        version?: string;
        port?: number;
      };
      assert.equal(
        pidInfo.token,
        undefined,
        "Managed desktop daemon must not write control token to daemon.pid",
      );
      assert.equal(pidInfo.version, rootPkg.version);
      assert.equal(
        pidInfo.port,
        boundPort,
        "Window entry URL port must match actual daemon listening port",
      );

      // Authenticated status call works via main-process DesktopControlClient
      const status = await started.client.getStatus();
      assert.equal(status.ok, true);
      assert.equal(status.version, rootPkg.version);
    } finally {
      await launcher.stopIfOwned();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("checks lightweight GitHub Releases latest.json updates", async () => {
    assert.equal(compareSemver("0.2.0", "0.1.9"), 1);
    assert.equal(compareSemver("0.1.0", "0.1.0"), 0);
    assert.equal(compareSemver("0.1.0", "0.1.1"), -1);

    const upToDate = await checkForUpdates({
      currentVersion: "0.1.0",
      feedUrl: "https://example.test/latest.json",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ version: "0.1.0", url: "https://example.test/dl" }),
          {
            status: 200,
          },
        ),
    });
    assert.equal(upToDate.status, "up-to-date");

    const available = await checkForUpdates({
      currentVersion: "0.1.0",
      feedUrl: "https://example.test/latest.json",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            version: "0.2.0",
            url: "https://github.com/flssr/moonchat/releases",
          }),
          { status: 200 },
        ),
    });
    assert.equal(available.status, "available");
    if (available.status === "available") {
      assert.equal(available.latestVersion, "0.2.0");
    }

    const failed = await checkForUpdates({
      currentVersion: "0.1.0",
      feedUrl: "https://example.test/latest.json",
      fetchImpl: async () => new Response("Not Found", { status: 404 }),
    });
    assert.equal(failed.status, "error");
  });

  it("consumes live headless JadekaninchenDaemon Control API end-to-end (accounts, mood, memory edit + FTS5 recall, cost, logs, workspaceRoot)", async () => {
    // Dynamically import built headless daemon (proving desktop only talks HTTP to it).
    const daemonMod = (await import("../../../daemon/dist/daemon.js")) as {
      JadekaninchenDaemon: new (
        opts: Record<string, unknown>,
      ) => {
        start(): Promise<{ url: string; token: string }>;
        stop(): Promise<void>;
      };
    };
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p2-desktop-"));
    const daemon = new daemonMod.JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      companionEnabled: true,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();
    const client = new DesktopControlClient({
      baseUrl: addr.url,
      controlToken: addr.token,
    });

    try {
      const health = await client.health();
      assert.equal(health.ok, true);
      assert.ok(health.version, "/api/health must report daemon version");

      // Update global workspaceRoot via Control API
      const customWs = path.join(tmpHome, "custom-workspaces");
      const cfgRes = await client.apiRequest<{
        config: { workspaceRoot?: string };
      }>("PUT", "/api/config", { workspaceRoot: customWs });
      assert.equal(cfgRes.config.workspaceRoot, customWs);

      // Add account via Control API (write-only accountKey)
      await client.addAccount({
        label: "桌面测试兔",
        accountKey: "desktop_secret_never_returned",
        presetId: "opencode-acp",
        autoStart: false,
      });

      const accountsRes = await client.listAccounts();
      assert.equal(accountsRes.accounts.length, 1);
      assert.equal(
        JSON.stringify(accountsRes).includes("desktop_secret_never_returned"),
        false,
      );
      const accId = String(accountsRes.accounts[0].id);

      // Adjust mood via Desktop client
      await client.setMood(accId, 88, "desktop slider");
      const moodRes = (await client.getMood(accId)) as {
        mood: { value: number; level: string };
      };
      assert.equal(moodRes.mood.value, 88);
      assert.equal(moodRes.mood.level, "bright");

      // Edit MEMORY.md via Desktop client -> immediately recalled via FTS5!
      await client.saveMemoryFiles(accId, "dm:friend1", {
        memoryMd: "# Memory\n- 对方喜欢在下雨天听爵士乐\n",
        summaryMd:
          "---\nthroughSeq: 1\nupdatedAt: 2026-12-11T00:00:00Z\n---\n\n聊音乐。\n",
      });
      const recall = await client.recallMemory(accId, "dm:friend1", "爵士乐");
      assert.ok(recall.snippets.some((s) => s.text.includes("爵士乐")));

      const cost = await client.getCost(accId);
      assert.ok(cost.cost);
      const logs = await client.getLogs(20);
      assert.ok(Array.isArray(logs.logs));
    } finally {
      await daemon.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});
