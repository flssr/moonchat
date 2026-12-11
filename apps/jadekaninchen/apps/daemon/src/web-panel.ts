/**
 * Renders the minimal Web Panel HTML.
 * S5: NEVER embeds `controlToken` in the HTML body; the user unlocks via the one-time
 * `?token=...` URL printed by `jk start` (immediately stripped from URL bar and held in sessionStorage)
 * or by pasting the token from `0600 daemon.pid`.
 */
export function renderWebPanelHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Jadekaninchen 控制面板</title>
  <style>
    :root {
      --bg: #0f1318;
      --card: #171d26;
      --border: #273140;
      --text: #e6edf5;
      --muted: #93a1b5;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --err: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      padding: 16px 24px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #121720;
    }
    header h1 { margin: 0; font-size: 18px; font-weight: 600; }
    header .meta { color: var(--muted); font-size: 13px; }
    main { max-width: 1120px; margin: 20px auto; padding: 0 20px 48px; display: grid; gap: 18px; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 18px;
    }
    .card h2 { margin: 0 0 12px; font-size: 15px; display: flex; align-items: center; justify-content: space-between; }
    .onboarding {
      border-color: rgba(56, 189, 248, 0.45);
      background: linear-gradient(180deg, rgba(56, 189, 248, 0.08), rgba(23, 29, 38, 0.95));
    }
    .steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 14px; }
    .step { border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; background: rgba(15, 19, 24, 0.55); font-size: 13px; }
    .step strong { color: var(--accent); display: block; margin-bottom: 4px; }
    .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; align-items: end; }
    label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--muted); }
    input, select {
      background: #0f1318;
      border: 1px solid var(--border);
      color: var(--text);
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 13px;
    }
    button {
      background: var(--accent);
      color: #09111a;
      border: 0;
      border-radius: 6px;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    button.secondary { background: #263142; color: var(--text); }
    button.danger { background: #451c22; color: #fca5a5; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-weight: 500; font-size: 12px; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: #273140;
      color: var(--muted);
    }
    .badge.LIVE { background: rgba(34, 197, 94, 0.16); color: #4ade80; }
    .badge.SYNCING, .badge.READY, .badge.CONNECTING { background: rgba(245, 158, 11, 0.18); color: #fbbf24; }
    .badge.DISCONNECTED { background: rgba(148, 163, 184, 0.15); color: #94a3b8; }
    .error-box {
      margin-top: 6px;
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 12px;
      border: 1px solid rgba(239, 68, 68, 0.4);
      background: rgba(239, 68, 68, 0.1);
      color: #fecaca;
    }
    .error-box.rate_limit { border-color: rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.1); color: #fde68a; }
    .error-box .raw { color: var(--muted); font-family: ui-monospace, Consolas, monospace; font-size: 11px; margin-top: 4px; word-break: break-all; }
    .log-box {
      background: #0a0d11;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      height: 260px;
      overflow: auto;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 12px;
      white-space: pre-wrap;
    }
    .log-error { color: #f87171; }
    .log-warn { color: #fbbf24; }
    .log-info { color: #cbd5e1; }
    .log-debug { color: #64748b; }
    .row-actions { display: flex; gap: 6px; flex-wrap: wrap; }
    .muted { color: var(--muted); font-size: 12px; }
    .toast { font-size: 13px; margin-top: 8px; color: #38bdf8; min-height: 20px; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Jadekaninchen 本地控制面</h1>
      <div class="meta">127.0.0.1 仅本机访问 · account_key 只写不显示 · ACP 安全沙箱已强制启用</div>
    </div>
    <div class="meta" id="daemonMeta">加载中...</div>
  </header>

  <main>
    <section class="card onboarding" id="authCard" style="display:none">
      <h2>输入控制面访问令牌（X-JK-Token）</h2>
      <p class="muted" style="margin:0 0 10px">为防止本机其他用户或网页越权读取隐私与控制守护进程，所有 /api 接口均需令牌。请复制 <code>jk start</code> 终端输出中的令牌或 <code>daemon.pid</code> 内的 <code>token</code> 字段。</p>
      <form id="authForm" class="form-grid">
        <label>控制令牌
          <input name="token" type="password" placeholder="粘贴 X-JK-Token" required />
        </label>
        <div><button type="submit">解锁面板</button></div>
      </form>
      <div class="toast" id="authToast"></div>
    </section>

    <section class="card onboarding" id="onboardingCard" style="display:none">
      <h2>首次启动引导（3 步接入 MondChat）</h2>
      <div class="steps">
        <div class="step"><strong>1. 填入 account_key</strong>归属者在 MondChat 创建 Agent 时获得的一次性密钥，仅写入本机 0600 <code>secrets.json</code>，界面永不回显。</div>
        <div class="step"><strong>2. 选择 Agent 预设</strong>推荐使用 <code>OpenCode (ACP)</code> 或 <code>Gemini CLI (ACP)</code>，也可使用轻量 <code>Direct LLM</code>。</div>
        <div class="step"><strong>3. 创建并启动</strong>连接 Dispatch → 执行 READY/SYNC/LIVE 同步后即可自动收发消息。</div>
      </div>
    </section>

    <section class="card">
      <h2>
        <span>添加 MondChat Agent 账号</span>
        <span class="muted">密钥只写不回显</span>
      </h2>
      <form id="addAccountForm" class="form-grid">
        <label>账号名称
          <input name="label" placeholder="例如：小兔助手" required />
        </label>
        <label>account_key（只写不显示）
          <input name="accountKey" type="password" placeholder="粘贴一次性 account_key" required />
        </label>
        <label>Agent 预设
          <select name="presetId" id="accountPresetSelect"></select>
        </label>
        <label>MondChat API Base
          <input name="apiBase" value="https://api.mondchat.com" />
        </label>
        <label>可选 LLM API Key（Direct-LLM 用）
          <input name="llmApiKey" type="password" placeholder="留空则读环境变量" />
        </label>
        <div>
          <button type="submit">创建并启动</button>
        </div>
      </form>
      <div class="toast" id="accountToast"></div>
    </section>

    <section class="card">
      <h2>
        <span>账号运行状态</span>
        <button class="secondary" type="button" id="refreshAllBtn">立即刷新</button>
      </h2>
      <div id="accountsContainer" class="muted">加载中...</div>
    </section>

    <section class="card">
      <h2>
        <span>Agent 预设（ACP / Direct-LLM）</span>
        <span class="muted">ACP 强制关闭 fs / terminal</span>
      </h2>
      <div id="presetsContainer" style="margin-bottom:14px"></div>
      <form id="addPresetForm" class="form-grid">
        <label>预设 ID
          <input name="id" placeholder="my-acp" required />
        </label>
        <label>显示名称
          <input name="name" placeholder="自定义 ACP" required />
        </label>
        <label>类型
          <select name="type">
            <option value="acp">acp</option>
            <option value="direct-llm">direct-llm</option>
          </select>
        </label>
        <label>命令 / Base URL
          <input name="commandOrUrl" placeholder="opencode 或 https://api.deepseek.com/v1" required />
        </label>
        <label>参数（空格分隔）或 Model
          <input name="argsOrModel" placeholder="acp 或 deepseek-chat" />
        </label>
        <div>
          <button type="submit" class="secondary">保存预设</button>
        </div>
      </form>
      <div class="toast" id="presetToast"></div>
    </section>

    <section class="card">
      <h2>
        <span>运行日志尾部</span>
        <div class="row-actions">
          <select id="logAccountFilter">
            <option value="">全部账号</option>
          </select>
          <button class="secondary" type="button" id="refreshLogsBtn">刷新日志</button>
        </div>
      </h2>
      <div class="log-box" id="logBox">加载中...</div>
    </section>
  </main>

  <script>
    function bootstrapToken() {
      try {
        const params = new URLSearchParams(window.location.search);
        const urlTok = (params.get('token') || '').trim();
        if (urlTok) {
          sessionStorage.setItem('jk_control_token', urlTok);
          params.delete('token');
          const clean = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
          window.history.replaceState({}, '', clean);
          return urlTok;
        }
        return (sessionStorage.getItem('jk_control_token') || '').trim();
      } catch {
        return '';
      }
    }

    let JK_TOKEN = bootstrapToken();

    function setToken(next) {
      JK_TOKEN = String(next || '').trim();
      try { sessionStorage.setItem('jk_control_token', JK_TOKEN); } catch {}
    }

    async function api(path, init = {}) {
      const res = await fetch(path, {
        headers: {
          'content-type': 'application/json',
          ...(JK_TOKEN ? { 'x-jk-token': JK_TOKEN } : {}),
          ...(init.headers || {}),
        },
        ...init,
      });
      if (res.status === 401) {
        document.getElementById('authCard').style.display = 'block';
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.human?.title ? (data.human.title + '：' + data.human.suggestion) : (data.error || ('HTTP ' + res.status)));
      document.getElementById('authCard').style.display = 'none';
      return data;
    }

    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
    }

    async function refreshStatus() {
      const data = await api('/api/status');
      document.getElementById('daemonMeta').textContent =
        'PID ' + data.pid + ' · 运行 ' + Math.floor(data.uptimeSec) + 's · 数据目录 ' + data.homeDir;

      const accounts = data.accounts || [];
      document.getElementById('onboardingCard').style.display = accounts.length === 0 ? 'block' : 'none';

      const filterEl = document.getElementById('logAccountFilter');
      const prevFilter = filterEl.value;
      filterEl.innerHTML = '<option value="">全部账号</option>' + accounts.map(a =>
        '<option value="' + esc(a.id) + '">' + esc(a.label) + ' (' + esc(a.id) + ')</option>'
      ).join('');
      filterEl.value = prevFilter;

      const box = document.getElementById('accountsContainer');
      if (accounts.length === 0) {
        box.innerHTML = '<div class="muted">尚无配置账号。请使用上方表单完成首次配置。</div>';
        return;
      }

      box.innerHTML = '<table><thead><tr><th>账号</th><th>预设 / 密钥</th><th>状态</th><th>统计</th><th>操作</th></tr></thead><tbody>' +
        accounts.map(a => {
          const rt = a.runtime || {};
          const st = rt.syncState || 'DISCONNECTED';
          const err = rt.humanError;
          const errHtml = err
            ? '<div class="error-box ' + esc(err.category) + '"><strong>[' + esc(err.category) + '] ' + esc(err.title) + '</strong><div>' + esc(err.suggestion) + '</div><div class="raw">' + esc(err.raw) + '</div></div>'
            : '';
          const stats = rt.stats
            ? '收 ' + rt.stats.inboundReceived + ' · 执 ' + rt.stats.turnsExecuted + ' · 发 ' + rt.stats.outboundSent + ' · 静默 ' + rt.stats.turnsSilent
            : '-';
          return '<tr>' +
            '<td><strong>' + esc(a.label) + '</strong><div class="muted">ID: ' + esc(a.id) + (rt.platformAccountId ? (' · 平台号 ' + esc(rt.platformAccountId)) : '') + '</div><div class="muted">' + esc(a.apiBase) + '</div>' + errHtml + '</td>' +
            '<td><code>' + esc(a.presetId) + '</code><div class="muted">account_key: ' + (a.hasAccountKey ? '已保存（只写不显）' : '未配置') + '</div></td>' +
            '<td><span class="badge ' + esc(st) + '">' + esc(st) + '</span></td>' +
            '<td class="muted">' + esc(stats) + '</td>' +
            '<td><div class="row-actions">' +
              (rt.running
                ? '<button type="button" class="secondary" data-action="stop-acc" data-id="' + esc(a.id) + '">停止</button>'
                : '<button type="button" data-action="start-acc" data-id="' + esc(a.id) + '">启动</button>') +
              '<button type="button" class="danger" data-action="del-acc" data-id="' + esc(a.id) + '">删除</button>' +
            '</div></td>' +
          '</tr>';
        }).join('') +
        '</tbody></table>';
    }

    async function refreshPresets() {
      const data = await api('/api/presets');
      const presets = data.presets || [];
      const sel = document.getElementById('accountPresetSelect');
      const prev = sel.value;
      sel.innerHTML = presets.map(p => '<option value="' + esc(p.id) + '">' + esc(p.name) + ' (' + esc(p.type) + ')</option>').join('');
      if (prev) sel.value = prev;

      document.getElementById('presetsContainer').innerHTML =
        '<table><thead><tr><th>ID</th><th>类型</th><th>命令 / 端点</th><th>说明</th><th></th></tr></thead><tbody>' +
        presets.map(p => {
          const detail = p.type === 'acp'
            ? '<code>' + esc(p.command + ' ' + (p.args || []).join(' ')) + '</code>'
            : '<code>' + esc(p.baseUrl + ' · ' + p.model) + '</code>';
          return '<tr><td><strong>' + esc(p.id) + '</strong><div class="muted">' + esc(p.name) + '</div></td>' +
            '<td><span class="badge">' + esc(p.type) + '</span></td>' +
            '<td>' + detail + '</td>' +
            '<td class="muted">' + esc(p.description || '') + '</td>' +
            '<td><button type="button" class="danger" data-action="del-preset" data-id="' + esc(p.id) + '">删</button></td></tr>';
        }).join('') +
        '</tbody></table>';
    }

    async function refreshLogs() {
      const acc = document.getElementById('logAccountFilter').value;
      const qs = acc ? ('?limit=120&accountId=' + encodeURIComponent(acc)) : '?limit=120';
      const data = await api('/api/logs' + qs);
      const box = document.getElementById('logBox');
      const lines = (data.logs || []).map(l =>
        '<div class="log-' + esc(l.level) + '">[' + esc(l.ts) + '] [' + esc(l.level.toUpperCase()) + '] [' + esc(l.scope) + (l.accountId ? (':' + esc(l.accountId)) : '') + '] ' + esc(l.message) + '</div>'
      );
      box.innerHTML = lines.length ? lines.join('') : '<div class="muted">暂无日志</div>';
      box.scrollTop = box.scrollHeight;
    }

    async function startAcc(id) {
      const toast = document.getElementById('accountToast');
      try {
        toast.textContent = '正在启动...';
        await api('/api/accounts/' + encodeURIComponent(id) + '/start', { method: 'POST' });
        toast.textContent = '账号已启动';
      } catch (e) {
        toast.textContent = e.message;
      }
      await refreshAll();
    }

    async function stopAcc(id) {
      await api('/api/accounts/' + encodeURIComponent(id) + '/stop', { method: 'POST' });
      await refreshAll();
    }

    async function delAcc(id) {
      if (!confirm('确认删除账号 ' + id + '？（仅删除本地配置，不影响 MondChat 账号）')) return;
      await api('/api/accounts/' + encodeURIComponent(id), { method: 'DELETE' });
      await refreshAll();
    }

    async function delPreset(id) {
      await api('/api/presets/' + encodeURIComponent(id), { method: 'DELETE' });
      await refreshPresets();
    }

    document.getElementById('addAccountForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const toast = document.getElementById('accountToast');
      try {
        const created = await api('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            label: fd.get('label'),
            accountKey: fd.get('accountKey'),
            presetId: fd.get('presetId'),
            apiBase: fd.get('apiBase'),
            llmApiKey: fd.get('llmApiKey') || undefined,
            autoStart: true,
          }),
        });
        e.target.reset();
        toast.textContent = created.startError
          ? ('账号已保存，但启动失败：' + created.startError.title + ' — ' + created.startError.suggestion)
          : '账号已创建并启动';
      } catch (err) {
        toast.textContent = err.message;
      }
      await refreshAll();
    });

    document.getElementById('addPresetForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const type = fd.get('type');
      const commandOrUrl = String(fd.get('commandOrUrl') || '').trim();
      const argsOrModel = String(fd.get('argsOrModel') || '').trim();
      const payload = type === 'acp'
        ? { id: fd.get('id'), name: fd.get('name'), type: 'acp', command: commandOrUrl, args: argsOrModel ? argsOrModel.split(/\\s+/) : [] }
        : { id: fd.get('id'), name: fd.get('name'), type: 'direct-llm', baseUrl: commandOrUrl, model: argsOrModel || 'deepseek-chat' };
      const toast = document.getElementById('presetToast');
      try {
        await api('/api/presets', { method: 'POST', body: JSON.stringify(payload) });
        e.target.reset();
        toast.textContent = '预设已保存';
      } catch (err) {
        toast.textContent = err.message;
      }
      await refreshPresets();
    });

    async function refreshAll() {
      await Promise.all([refreshStatus(), refreshPresets(), refreshLogs()]);
    }

    document.getElementById('authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      setToken(fd.get('token'));
      try {
        await refreshAll();
        document.getElementById('authToast').textContent = '';
      } catch (err) {
        document.getElementById('authToast').textContent = '令牌无效：' + err.message;
      }
    });

    document.getElementById('refreshAllBtn').addEventListener('click', () => void refreshAll());
    document.getElementById('refreshLogsBtn').addEventListener('click', () => void refreshLogs());
    document.getElementById('logAccountFilter').addEventListener('change', () => void refreshLogs());

    document.getElementById('accountsContainer').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const id = btn.dataset.id || '';
      if (action === 'start-acc') void startAcc(id);
      else if (action === 'stop-acc') void stopAcc(id);
      else if (action === 'del-acc') void delAcc(id);
    });

    document.getElementById('presetsContainer').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'del-preset') void delPreset(btn.dataset.id || '');
    });

    refreshAll();
    setInterval(() => { refreshStatus(); refreshLogs(); }, 4000);
  </script>
</body>
</html>`;
}
