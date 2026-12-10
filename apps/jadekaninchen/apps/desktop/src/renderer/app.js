// Pure renderer controller consuming ONLY window.jkDesktop (Electron preload IPC)
// or loopback Control API fallback. Zero Node/fs/secret access.

async function callControl(action, payload = {}) {
  if (window.jkDesktop && typeof window.jkDesktop.invoke === 'function') {
    return window.jkDesktop.invoke(action, payload);
  }
  throw new Error('Electron preload bridge (window.jkDesktop) unavailable');
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Tab switching
for (const btn of document.querySelectorAll('.nav-btn')) {
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.nav-btn')) b.classList.remove('active');
    for (const t of document.querySelectorAll('.tab')) t.classList.remove('active');
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
}

let cachedAccounts = [];

async function refreshAll() {
  try {
    const [status, presetRes] = await Promise.all([
      callControl('getStatus'),
      callControl('listPresets'),
    ]);
    cachedAccounts = status.accounts || [];
    document.getElementById('daemonFoot').textContent =
      `守护进程 PID ${status.pid} · 运行 ${Math.floor(status.uptimeSec)}s`;

    const presets = presetRes.presets || [];
    const presetSel = document.getElementById('presetSelect');
    const prevPreset = presetSel.value;
    presetSel.innerHTML = presets.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.type)})</option>`).join('');
    if (prevPreset) presetSel.value = prevPreset;

    document.getElementById('presetsTable').innerHTML =
      '<table><thead><tr><th>ID</th><th>类型</th><th>命令/端点</th></tr></thead><tbody>' +
      presets.map((p) => `<tr><td>${esc(p.id)}</td><td>${esc(p.type)}</td><td><code>${esc(p.type === 'acp' ? `${p.command} ${(p.args || []).join(' ')}` : `${p.baseUrl} (${p.model})`)}</code></td></tr>`).join('') +
      '</tbody></table>';

    for (const selId of ['memAccountSelect', 'moodAccountSelect']) {
      const sel = document.getElementById(selId);
      const prev = sel.value;
      sel.innerHTML = cachedAccounts.map((a) => `<option value="${esc(a.id)}">${esc(a.label)} (${esc(a.id)})</option>`).join('');
      if (prev) sel.value = prev;
    }

    const box = document.getElementById('accountsTable');
    if (cachedAccounts.length === 0) {
      box.innerHTML = '<div class="muted">暂无账号，请在上方添加并启动。</div>';
    } else {
      box.innerHTML =
        '<table><thead><tr><th>账号</th><th>预设</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
        cachedAccounts.map((a) => {
          const rt = a.runtime || {};
          const err = rt.humanError ? `<div class="muted" style="color:#f87171">${esc(rt.humanError.title)}</div>` : '';
          return `<tr>
            <td><strong>${esc(a.label)}</strong><div class="muted">${esc(a.id)} · key=${a.hasAccountKey ? '已存' : '缺'}</div>${err}</td>
            <td><code>${esc(a.presetId)}</code></td>
            <td><span class="badge ${esc(rt.syncState || 'DISCONNECTED')}">${esc(rt.syncState || 'DISCONNECTED')}</span></td>
            <td class="row">
              ${rt.running
                ? `<button class="secondary" data-stop="${esc(a.id)}">停止</button>`
                : `<button data-start="${esc(a.id)}">启动</button>`}
              <button class="danger" data-del="${esc(a.id)}">删除</button>
            </td>
          </tr>`;
        }).join('') +
        '</tbody></table>';

      for (const b of box.querySelectorAll('[data-start]')) {
        b.addEventListener('click', async () => {
          await callControl('startAccount', { id: b.dataset.start });
          await refreshAll();
        });
      }
      for (const b of box.querySelectorAll('[data-stop]')) {
        b.addEventListener('click', async () => {
          await callControl('stopAccount', { id: b.dataset.stop });
          await refreshAll();
        });
      }
      for (const b of box.querySelectorAll('[data-del]')) {
        b.addEventListener('click', async () => {
          await callControl('deleteAccount', { id: b.dataset.del });
          await refreshAll();
        });
      }
    }
  } catch (err) {
    document.getElementById('daemonFoot').textContent = `连接失败: ${err.message}`;
  }
}

document.getElementById('accountForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const toast = document.getElementById('accToast');
  try {
    await callControl('addAccount', {
      label: fd.get('label'),
      accountKey: fd.get('accountKey'),
      presetId: fd.get('presetId'),
      apiBase: fd.get('apiBase'),
      llmApiKey: fd.get('llmApiKey') || undefined,
      autoStart: true,
    });
    e.target.reset();
    toast.textContent = '已保存并启动账号';
    await refreshAll();
  } catch (err) {
    toast.textContent = err.message;
  }
});

async function loadMemoryListAndFiles() {
  const accountId = document.getElementById('memAccountSelect').value;
  if (!accountId) return;
  const list = await callControl('listMemoryConversations', { accountId });
  const convSel = document.getElementById('memConvSelect');
  const prev = convSel.value;
  convSel.innerHTML = (list.conversations || []).map((k) => `<option value="${esc(k)}">${esc(k)}</option>`).join('');
  if (prev) convSel.value = prev;
  const convKey = convSel.value;
  if (!convKey) return;
  const files = await callControl('getMemoryFiles', { accountId, convKey });
  document.getElementById('memoryMdBox').value = files.memoryMd || '';
  document.getElementById('summaryMdBox').value = files.summaryMd || '';
}

document.getElementById('loadMemBtn').addEventListener('click', () => void loadMemoryListAndFiles());
document.getElementById('saveMemBtn').addEventListener('click', async () => {
  const accountId = document.getElementById('memAccountSelect').value;
  const convKey = document.getElementById('memConvSelect').value;
  if (!accountId || !convKey) return;
  await callControl('saveMemoryFiles', {
    accountId,
    convKey,
    memoryMd: document.getElementById('memoryMdBox').value,
    summaryMd: document.getElementById('summaryMdBox').value,
  });
  document.getElementById('memToast').textContent = '已保存并重建 FTS5 索引';
});

document.getElementById('recallBtn').addEventListener('click', async () => {
  const accountId = document.getElementById('memAccountSelect').value;
  const convKey = document.getElementById('memConvSelect').value;
  const query = document.getElementById('recallQuery').value.trim();
  if (!accountId || !convKey || !query) return;
  const res = await callControl('recallMemory', { accountId, convKey, query });
  const box = document.getElementById('recallResults');
  const snippets = res.snippets || [];
  box.innerHTML = snippets.length
    ? snippets.map((s) => `<div>[${esc(s.source)}] ${esc(s.text)}</div>`).join('')
    : '无命中结果';
});

async function loadMoodAndCost() {
  const accountId = document.getElementById('moodAccountSelect').value;
  if (!accountId) return;
  const [moodRes, costRes, proRes] = await Promise.all([
    callControl('getMood', { accountId }),
    callControl('getCost', { accountId }),
    callControl('getProactive', { accountId }),
  ]);
  const m = moodRes.mood;
  document.getElementById('moodSummary').textContent =
    `当前心情：${m.value}/100 (${m.level})${m.toneTag ? ` · tone=${m.toneTag}` : ''}${m.reason ? ` · ${m.reason}` : ''}`;
  document.getElementById('moodBar').style.width = `${m.value}%`;
  document.getElementById('moodSlider').value = String(m.value);
  document.getElementById('moodSliderVal').textContent = String(m.value);

  const c = costRes.cost;
  const convCount = Object.keys((proRes.proactive && proRes.proactive.conversations) || {}).length;
  document.getElementById('costSummary').textContent =
    `今日后台调用：${c.calls}/${c.dailyCallCap} 次 · 已花 $${c.spentUsd} / $${c.dailyBudgetUsd} · 主动追踪会话：${convCount} 个`;
}

document.getElementById('moodSlider').addEventListener('input', (e) => {
  document.getElementById('moodSliderVal').textContent = e.target.value;
});
document.getElementById('loadMoodBtn').addEventListener('click', () => void loadMoodAndCost());
document.getElementById('setMoodBtn').addEventListener('click', async () => {
  const accountId = document.getElementById('moodAccountSelect').value;
  if (!accountId) return;
  const value = Number(document.getElementById('moodSlider').value);
  await callControl('setMood', { accountId, value, reason: 'desktop manual' });
  document.getElementById('moodToast').textContent = `已更新心情为 ${value}`;
  await loadMoodAndCost();
});

async function refreshLogs() {
  const res = await callControl('getLogs', { limit: 150 });
  const box = document.getElementById('logBox');
  box.textContent = (res.logs || [])
    .map((l) => `[${l.ts}] [${String(l.level).toUpperCase()}] [${l.scope}${l.accountId ? `:${l.accountId}` : ''}] ${l.message}`)
    .join('\n');
  box.scrollTop = box.scrollHeight;
}

document.getElementById('refreshBtn').addEventListener('click', () => void refreshAll());
document.getElementById('refreshLogsBtn').addEventListener('click', () => void refreshLogs());

void refreshAll().then(() => refreshLogs());
setInterval(() => { void refreshAll(); void refreshLogs(); }, 5000);
