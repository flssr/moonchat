import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { installProcessErrorGuards, JadekaninchenDaemon } from "../daemon.js";
import { verifyDaemonPid } from "../pid-guard.js";
import { renderWebPanelHtml } from "../web-panel.js";

function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe("OCR Security Regressions: Control API Auth, Web Panel XSS, and PID Guard", () => {
  it("#3 blocks DNS rebinding Host, foreign Origin/Referer, and unauthenticated state-changing requests", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-sec-ctrl-"));
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();

    try {
      // 1. DNS rebinding Host header rejected with 403 even on GET
      const rebind = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: "/api/status",
        headers: { host: `evil.rebind.attacker:${addr.port}` },
      });
      assert.equal(rebind.status, 403);

      // 2. Cross-origin POST without token -> 403
      const csrfNoToken = await rawHttpRequest({
        port: addr.port,
        method: "POST",
        path: "/api/shutdown",
        headers: {
          host: `127.0.0.1:${addr.port}`,
          origin: "https://evil.example",
        },
      });
      assert.equal(csrfNoToken.status, 403);

      // 3. Same-origin POST missing X-JK-Token -> 401
      const missingToken = await rawHttpRequest({
        port: addr.port,
        method: "POST",
        path: "/api/presets",
        headers: {
          host: `127.0.0.1:${addr.port}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: "x",
          name: "x",
          type: "acp",
          command: "echo",
          args: [],
        }),
      });
      assert.equal(missingToken.status, 401);

      // 3b. S5: Unauthenticated GET /api/* (status/accounts/presets/logs/memory) MUST return 401!
      for (const path of [
        "/api/status",
        "/api/accounts",
        "/api/presets",
        "/api/logs",
      ]) {
        const unauthGet = await rawHttpRequest({
          port: addr.port,
          method: "GET",
          path,
          headers: { host: `127.0.0.1:${addr.port}` },
        });
        assert.equal(
          unauthGet.status,
          401,
          `Expected 401 for unauthenticated GET ${path}`,
        );
      }

      // 3c. S5: GET / HTML MUST NOT embed controlToken!
      const rootHtml = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: "/",
        headers: { host: `127.0.0.1:${addr.port}` },
      });
      assert.equal(rootHtml.status, 200);
      assert.equal(
        rootHtml.body.includes(addr.token),
        false,
        "GET / must NEVER leak controlToken in HTML",
      );

      // 3d. S5: GET /api/presets must mask plaintext apiKey
      daemon.store.upsertPreset({
        id: "secret-llm",
        name: "Secret LLM",
        type: "direct-llm",
        baseUrl: "https://api.example.com/v1",
        model: "m1",
        apiKey: "sk-plaintext-must-not-leak",
      });
      const presetsAuthed = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: "/api/presets",
        headers: {
          host: `127.0.0.1:${addr.port}`,
          "x-jk-token": addr.token,
        },
      });
      assert.equal(presetsAuthed.status, 200);
      assert.equal(
        presetsAuthed.body.includes("sk-plaintext-must-not-leak"),
        false,
        "GET /api/presets must not expose plaintext apiKey",
      );
      assert.ok(presetsAuthed.body.includes('"hasApiKey":true'));

      // 4. Valid token with foreign Origin -> STILL 403
      const foreignOriginWithToken = await rawHttpRequest({
        port: addr.port,
        method: "POST",
        path: "/api/presets",
        headers: {
          host: `127.0.0.1:${addr.port}`,
          origin: "https://evil.example",
          "x-jk-token": addr.token,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: "x",
          name: "x",
          type: "acp",
          command: "echo",
          args: [],
        }),
      });
      assert.equal(foreignOriginWithToken.status, 403);

      // 5. Valid loopback Host + valid X-JK-Token -> 200
      const okRes = await rawHttpRequest({
        port: addr.port,
        method: "POST",
        path: "/api/presets",
        headers: {
          host: `127.0.0.1:${addr.port}`,
          origin: `http://127.0.0.1:${addr.port}`,
          "x-jk-token": addr.token,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: "safe-p",
          name: "Safe",
          type: "acp",
          command: "echo",
          args: [],
        }),
      });
      assert.equal(okRes.status, 200);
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

  it("#4 eliminates inline onclick/onchange XSS vectors in Web Panel HTML and embeds no token", () => {
    const html = renderWebPanelHtml();
    assert.equal(
      /\bonclick\s*=/i.test(html),
      false,
      "Inline onclick handler must not exist",
    );
    assert.equal(
      /\bonchange\s*=/i.test(html),
      false,
      "Inline onchange handler must not exist",
    );
    assert.ok(
      html.includes("Jadekaninchen Control Panel"),
      "SPA index.html must include expected title",
    );
    assert.ok(
      html.includes('id="root"'),
      "SPA index.html must mount React root",
    );
  });

  it("#4b hosts built React SPA static assets, blocks path traversal, and falls back unknown non-API routes to index.html", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-spa-host-"));
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();

    try {
      // 1. Root `/` serves SPA index.html (200) and never leaks controlToken
      const rootRes = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: "/",
        headers: { host: `127.0.0.1:${addr.port}` },
      });
      assert.equal(rootRes.status, 200);
      assert.ok(rootRes.body.includes('<div id="root"></div>'));
      assert.equal(rootRes.body.includes(addr.token), false);

      // 2. Built asset referenced by index.html is served with 200
      const assetMatch = rootRes.body.match(/src="\.?\/(assets\/[^"]+\.js)"/);
      assert.ok(
        assetMatch,
        "Expected built Vite JS bundle reference in index.html",
      );
      const assetRes = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: `/${assetMatch[1]}`,
        headers: { host: `127.0.0.1:${addr.port}` },
      });
      assert.equal(assetRes.status, 200);
      assert.ok(assetRes.body.length > 100);

      // 3. Unknown SPA client-side path falls back to index.html (200)
      const spaFallback = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: "/accounts/demo/memory",
        headers: { host: `127.0.0.1:${addr.port}` },
      });
      assert.equal(spaFallback.status, 200);
      assert.ok(spaFallback.body.includes('<div id="root"></div>'));
      assert.ok(spaFallback.body.includes('<base href="/" />'));
      assert.equal(spaFallback.body.includes(addr.token), false);

      // 4. Missing static asset under /assets/ returns 404 (not HTML)
      const missingAsset = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: "/assets/does-not-exist.js",
        headers: { host: `127.0.0.1:${addr.port}` },
      });
      assert.equal(missingAsset.status, 404);

      // 5. Unknown /api/* route still enforces auth (401 without token) and returns 404 JSON (with token), never HTML
      const apiNoAuth = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: "/api/nonexistent",
        headers: { host: `127.0.0.1:${addr.port}` },
      });
      assert.equal(apiNoAuth.status, 401);

      const apiAuthed = await rawHttpRequest({
        port: addr.port,
        method: "GET",
        path: "/api/nonexistent",
        headers: { host: `127.0.0.1:${addr.port}`, "x-jk-token": addr.token },
      });
      assert.equal(apiAuthed.status, 404);
      assert.ok(apiAuthed.body.includes("Not Found"));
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

  it("#5 verifies daemon process identity & start time before SIGTERM to prevent PID reuse kill", () => {
    const startedAt = "2026-12-11T02:00:00.000Z";
    const startedMs = Date.parse(startedAt);

    // Reused PID running an unrelated binary -> rejected
    const wrongCmd = verifyDaemonPid(
      { pid: 4242, startedAt, scriptMarker: "jadekaninchen" },
      () => ({
        pid: 4242,
        commandLine: "C:\\Windows\\notepad.exe",
        createdAtMs: startedMs,
      }),
    );
    assert.equal(wrongCmd.match, false);
    assert.ok(wrongCmd.reason.startsWith("cmdline_mismatch"));

    // Same command line but started 5 minutes later (restarted/reused PID) -> rejected
    const wrongTime = verifyDaemonPid(
      { pid: 4242, startedAt, scriptMarker: "jadekaninchen" },
      () => ({
        pid: 4242,
        commandLine:
          "node C:\\repo\\apps\\jadekaninchen\\apps\\daemon\\dist\\cli.js start",
        createdAtMs: startedMs + 5 * 60_000,
      }),
    );
    assert.equal(wrongTime.match, false);
    assert.ok(wrongTime.reason.startsWith("start_time_mismatch"));

    // Exact daemon command + start time within skew -> verified!
    const exactMatch = verifyDaemonPid(
      { pid: 4242, startedAt, scriptMarker: "jadekaninchen" },
      () => ({
        pid: 4242,
        commandLine:
          "node C:\\repo\\apps\\jadekaninchen\\apps\\daemon\\dist\\cli.js start",
        createdAtMs: startedMs + 2_000,
      }),
    );
    assert.equal(exactMatch.match, true);
  });

  it("(b) installs process-level unhandledRejection & uncaughtException logging guards and detaches cleanly", () => {
    // Verify real process attachment & clean detach
    const beforeRej = process.listenerCount("unhandledRejection");
    const beforeExc = process.listenerCount("uncaughtException");
    const detachReal = installProcessErrorGuards(() => {});
    assert.equal(process.listenerCount("unhandledRejection"), beforeRej + 1);
    assert.equal(process.listenerCount("uncaughtException"), beforeExc + 1);
    detachReal();
    assert.equal(process.listenerCount("unhandledRejection"), beforeRej);
    assert.equal(process.listenerCount("uncaughtException"), beforeExc);

    // Verify both unhandledRejection & uncaughtException delivery on an isolated target
    const fakeProc = new EventEmitter();
    const captured: Array<{ kind: string; msg: string }> = [];
    const detachFake = installProcessErrorGuards(
      (kind, err) => captured.push({ kind, msg: err.message }),
      fakeProc as unknown as Pick<NodeJS.Process, "on" | "off">,
    );
    fakeProc.emit(
      "unhandledRejection",
      new Error("simulated EISDIR rejection"),
      Promise.resolve(),
    );
    fakeProc.emit("uncaughtException", new Error("simulated uncaught error"));
    assert.deepEqual(captured, [
      { kind: "unhandledRejection", msg: "simulated EISDIR rejection" },
      { kind: "uncaughtException", msg: "simulated uncaught error" },
    ]);
    detachFake();
    assert.equal(fakeProc.listenerCount("unhandledRejection"), 0);
    assert.equal(fakeProc.listenerCount("uncaughtException"), 0);
  });
});
