import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DesktopControlClient } from '../control-client.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('Phase 2: Electron Thin Shell Isolation & Control API Contract', () => {
  it('isolates Electron dependency strictly inside apps/desktop and keeps headless packages Electron-free', () => {
    const headlessPackages = [
      path.join(REPO_ROOT, 'package.json'),
      path.join(REPO_ROOT, 'packages/core/package.json'),
      path.join(REPO_ROOT, 'packages/companion/package.json'),
      path.join(REPO_ROOT, 'packages/runtime-acp/package.json'),
      path.join(REPO_ROOT, 'packages/runtime-direct-llm/package.json'),
      path.join(REPO_ROOT, 'apps/daemon/package.json'),
    ];
    for (const pkgPath of headlessPackages) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      assert.equal(Boolean(pkg.dependencies?.electron), false, `Unexpected electron dep in ${pkgPath}`);
      assert.equal(Boolean(pkg.devDependencies?.electron), false, `Unexpected electron devDep in ${pkgPath}`);
    }

    const desktopPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'apps/desktop/package.json'), 'utf8'),
    ) as { devDependencies?: Record<string, string> };
    assert.ok(desktopPkg.devDependencies?.electron, 'apps/desktop must declare electron');
  });

  it('enforces loopback-only Control API client and secure Electron BrowserWindow flags', () => {
    assert.throws(
      () => new DesktopControlClient({ baseUrl: 'http://192.168.1.50:17890' }),
      /loopback/i,
    );
    const client = new DesktopControlClient({ baseUrl: 'http://127.0.0.1:17890' });
    assert.equal(client.url, 'http://127.0.0.1:17890');

    // Verify Electron main process enforces contextIsolation=true, nodeIntegration=false, sandbox=true
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps/desktop/src/main.ts'), 'utf8');
    assert.ok(mainSrc.includes('contextIsolation: true'));
    assert.ok(mainSrc.includes('nodeIntegration: false'));
    assert.ok(mainSrc.includes('sandbox: true'));
  });

  it('consumes live headless JadekaninchenDaemon Control API end-to-end (accounts, mood, memory edit + FTS5 recall, cost, logs)', async () => {
    // Dynamically import built headless daemon (proving desktop only talks HTTP to it).
    const daemonMod = (await import('../../../daemon/dist/daemon.js')) as {
      JadekaninchenDaemon: new (opts: Record<string, unknown>) => {
        start(): Promise<{ url: string }>;
        stop(): Promise<void>;
      };
    };
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-p2-desktop-'));
    const daemon = new daemonMod.JadekaninchenDaemon({
      homeDir: tmpHome,
      host: '127.0.0.1',
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      companionEnabled: true,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();
    const client = new DesktopControlClient({ baseUrl: addr.url });

    try {
      const health = await client.health();
      assert.equal(health.ok, true);

      // Add account via Control API (write-only accountKey)
      await client.addAccount({
        label: '桌面测试兔',
        accountKey: 'desktop_secret_never_returned',
        presetId: 'opencode-acp',
        autoStart: false,
      });

      const accountsRes = await client.listAccounts();
      assert.equal(accountsRes.accounts.length, 1);
      assert.equal(JSON.stringify(accountsRes).includes('desktop_secret_never_returned'), false);
      const accId = String(accountsRes.accounts[0].id);

      // Adjust mood via Desktop client
      await client.setMood(accId, 88, 'desktop slider');
      const moodRes = (await client.getMood(accId)) as { mood: { value: number; level: string } };
      assert.equal(moodRes.mood.value, 88);
      assert.equal(moodRes.mood.level, 'bright');

      // Edit MEMORY.md via Desktop client -> immediately recalled via FTS5!
      await client.saveMemoryFiles(accId, 'dm:friend1', {
        memoryMd: '# Memory\n- 对方喜欢在下雨天听爵士乐\n',
        summaryMd: '---\nthroughSeq: 1\nupdatedAt: 2026-12-11T00:00:00Z\n---\n\n聊音乐。\n',
      });
      const recall = await client.recallMemory(accId, 'dm:friend1', '爵士乐');
      assert.ok(recall.snippets.some((s) => s.text.includes('爵士乐')));

      const cost = await client.getCost(accId);
      assert.ok(cost.cost);
      const logs = await client.getLogs(20);
      assert.ok(Array.isArray(logs.logs));
    } finally {
      await daemon.stop();
      fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
    }
  });
});
