// Jadekaninchen 的侧栏面板：和「便签」「自动化任务」并排，点图标在主栏打开。
// 数据来自宿主的 /api/mondchat/* 路由；面板只做呈现与提交，判定在 service。
window.__ModuleLoader__.load({
  id: 'jadekaninchen',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'jadekaninchen'
    const STATUS = '/api/mondchat/status'
    const BRIDGE = '/api/mondchat/bridge'
    const SETTINGS = '/api/mondchat/settings'
    const PERSONAS = '/api/mondchat/personas'
    const MEMORY = '/api/mondchat/memory'
    const MOOD = '/api/mondchat/mood'
const LOG = '/api/mondchat/log'
const ACCOUNTS = '/api/mondchat/accounts'
    const PANEL_ID = 'jadekaninchen'

    const DICTS = {
      en: {
        panel: 'Jadekaninchen',
        title: 'Jadekaninchen',
        subtitle: 'MondChat direct chats and groups bridged into DSH sessions.',
        accountsTitle: 'Agent accounts',
        accountsDesc: 'Each account has its own MondChat key, bridge port, persona and memory. Switch accounts here.',
        accountAdd: 'Add account',
        accountCancel: 'Cancel',
        accountName: 'Account name',
        accountNamePlaceholder: 'e.g. Rabbit Two',
        accountKeyHint: 'Paste the one-time account_key from MondChat. It is stored only on this machine.',
        accountAddHint: 'The plugin picks a free port and starts the bridge for you.',
        accountAddStart: 'Add and start',
        accountAdded: 'Account added. The bridge is starting.',
        accountCurrent: 'Current',
        accountSwitch: 'Switch',
        accountRemove: 'Remove',
        accountRemoveLast: 'Keep at least one account.',
        accountRemoveConfirm: 'Remove this account from the list? Its local persona and memory stay on disk.',
        accountRemoved: 'Account removed from the list; local data is kept.',
        accountSave: 'Save account',
        accountSaved: 'Account saved.',
        accountPersona: 'Persona for this account',
        accountPersonaHint: 'Each account keeps its own persona files.',
        accountBridge: 'Bridge address',
        accountBridgeHint: 'ws://host:port. Changing it restarts this account’s bridge; keep the automatic value if unsure.',
        accountKeyEditHint: 'Leave blank to keep the saved key. Saving a new key takes effect after the bridge restarts.',
        accessTokenEditHint: 'Only needed when the bridge was started with ONEBOT_ACCESS_TOKEN. Leave blank to keep it.',
        accountPort: 'Port',
        accountNoKey: 'No key yet',
        accountBridgeFailed: 'Bridge failed',
        accountStartAll: 'Start all bridges',
        accountStopAll: 'Stop all bridges',
        accountAllStarted: 'Bridges started.',
        accountAllStopped: 'Bridges stopped.',
        accountCurrentLabel: 'Current account',
        accountDefaultName: 'Default account',
        onboardingTitle: 'First time here?',
        onboardingStep1: 'In MondChat, open Accounts → Create agent.',
        onboardingStep2: 'Copy the account_key shown once.',
        onboardingStep3: 'Click "Add account", paste the key, and the bridge starts automatically.',
        onboardingNoHost: 'This host cannot spawn processes; start the bridge manually (see the guide).',
        settingsScope: 'These defaults apply to every account. Persona and bridge are per account.',
        bridge: 'Bridge',
        connected: 'Connected',
        disconnected: 'Disconnected',
        address: 'Address',
        process: 'Process / link',
        bridgeScript: 'Bridge script',
        accountKeyFile: 'Account key',
        error: 'Error',
        start: 'Start bridge',
        stop: 'Stop bridge',
        restart: 'Restart',
        busy: 'Working…',
        managed: 'The bridge runs as a child of DSH; stopping the plugin stops it too.',
        unmanaged: 'This host cannot start processes; run the bridge yourself.',
        external: 'A bridge is already answering on this port (started outside the plugin), so starting another is disabled.',
        settings: 'Settings',
        save: 'Save',
        savedReload: 'Saved. The plugin reloads and the bridge reconnects once.',
        persona: 'Persona',
        personaEditor: 'Persona editor',
        personaExpand: 'Edit',
        personaCollapse: 'Close',
        personaCurrent: 'In use',
        personaId: 'ID',
        personaName: 'Name',
        personaDescription: 'Description',
        personaTags: 'Tags',
        personaBody: 'Body',
        personaNew: 'New',
        personaSave: 'Save persona',
        personaDelete: 'Delete',
        personaTemplate: 'Fill template',
        personaFormat: 'Format: name / description / tags in frontmatter, then body sections 身份 / 说话方式 / 性格与偏好 / 边界.',
        personaSaved: 'Persona saved.',
        personaDeleted: 'Persona deleted.',
        personaRequired: 'ID, name and body are required.',
        personaConfirmDelete: 'Delete this persona file?',
        timezone: 'Time zone',
        timezoneHint: 'IANA zone such as Asia/Shanghai; empty follows the host.',
        language: 'Reply language',
        groups: 'Groups',
        groupWhitelist: 'Group whitelist',
        groupWhitelistHint: 'Group numbers look like G1 in the group profile; comma separated, G1 and 1 are the same. Empty = all groups.',
        chatTitle: 'Group intake',
        chatDesc: 'Choose which MondChat groups enter DSH. Off drops every group message; the whitelist only lets listed groups through.',
        chatOn: 'On',
        chatOff: 'Off',
        chatSwitchHint: 'Off = ignore all groups; direct chats still work.',
        chatWhitelistAll: 'All groups are accepted. Add group numbers to restrict.',
        chatWhitelistList: 'Only {count} group(s): {list}',
        chatWhitelistOff: 'Group intake is off; the whitelist has no effect.',
        chatSave: 'Save group settings',
        chatReloadHint: 'Saving reloads the plugin once; the bridge reconnects.',
        moodEnabled: 'Mood',
        moodJudge: 'Judge mood with the model',
        moodJudgeHint: 'One short model call after a reply; more accurate than keywords. Off by default.',
        moodEnabledHint: 'Off stops chats from moving it and disables the manual buttons.',
        moodTitle: 'Mood',
        moodHint: 'Mood drifts back to neutral over time and quietly changes how the agent talks.',
        moodDisabled: 'Mood is off. Turn it on in Settings to let chats move it.',
        moodUp: 'Happier',
        moodDown: 'Lower',
        moodReset: 'Reset',
        moodHistory: 'Recent changes',
    errorsMode: 'Error notices',
    errorsHint: 'What to send into chat when something breaks. Every level still writes the log.',
    errorsFull: 'Full message',
    errorsCode: 'Code only',
    errorsSilent: 'Say nothing',
    logTitle: 'Log',
    logHint: 'Everything the plugin logs is written to a file; export it as .log.',
    logBadge: 'file',
    logExport: 'Download .log',
    balanceAmount: 'Balance',
    balanceHint: 'What you filled in at the provider; the plugin deducts its own model calls.',
    balanceLow: 'Warn below',
    balanceLowHint: 'Send a direct message once the estimate drops under this.',
    balancePrice: 'Price per million tokens',
    balancePriceHint: 'Used to turn usage into money; leave 0 to skip cost tracking.',
    accountKey: 'Account key',
    accessToken: 'Bridge access token',
    secretsUnset: 'not set',
        moodReason: 'because {reason}',
        moodValue: '{value} / 100',
        moodBright: 'Super happy',
        moodGood: 'In a good mood',
        moodNormal: 'Even',
        moodLow: 'A bit down',
        moodSad: 'Unhappy',
        memoryTitle: 'Memory',
        memoryHint: 'Import long-term facts as JSON: {"facts":[{"conversation":"private:100000004","text":"…","importance":0.8}]}. A bare array of the same objects works too.',
        memoryImport: 'Import JSON',
        memoryImporting: 'Importing…',
        memoryImported: 'Imported {imported}; skipped {skipped}.',
        memoryInvalidJson: 'The file is not valid JSON.',
        statsConversations: 'Conversations',
        statsUnread: 'Pending',
        statsRaw: 'Raw messages',
        statsFacts: 'Long-term facts',
        conversations: 'Connected conversations',
        empty: 'No MondChat message has arrived yet. Send one to the bot account to start.',
        unread: '{count} pending',
        dropped: '({count} dropped while backed up)',
        live: 'Live',
        cold: 'Cold',
        lastActivity: 'Last message',
        gate: 'Proactive',
        gateSummary: 'Proactive after {idle} min · {max}/h · quiet {quiet}',
        idle: 'Idle minutes',
        perHour: 'Max per hour',
        quiet: 'Quiet hours',
        reset: 'Reset to global',
        edit: 'Edit',
        close: 'Close',
        loadFailed: 'Could not read status: {message}',
        actionFailed: 'Action failed: {message}',
      },
      zh: {
        panel: 'Jadekaninchen',
        title: 'Jadekaninchen',
        subtitle: '把 MondChat 的私聊和群接进 DSH 会话。',
        accountsTitle: 'Agent 账号',
        accountsDesc: '每个账号有自己的 MondChat 密钥、桥端口、人格和记忆。在这里切换和管理。',
        accountAdd: '添加账号',
        accountCancel: '取消',
        accountName: '账号名称',
        accountNamePlaceholder: '例如 兔子二号',
        accountKeyHint: '粘贴 MondChat 创建 agent 时只显示一次的 account_key；只保存在本机。',
        accountAddHint: '插件会自动分配空闲端口并启动桥。',
        accountAddStart: '添加并启动',
        accountAdded: '账号已添加，桥正在启动。',
        accountCurrent: '当前',
        accountSwitch: '切换',
        accountRemove: '移除',
        accountRemoveLast: '至少保留一个账号。',
        accountRemoveConfirm: '从列表移除这个账号？本地人格和记忆会保留在磁盘上。',
        accountRemoved: '账号已从列表移除，本地数据保留。',
        accountSave: '保存账号',
        accountSaved: '账号已保存。',
        accountPersona: '此账号的人格',
        accountPersonaHint: '每个账号有自己的人格文件。',
        accountBridge: '桥地址',
        accountBridgeHint: 'ws://主机:端口；改了会重启这个账号的桥。不确定就保留自动分配的地址。',
        accountKeyEditHint: '留空不修改；保存新密钥后，重启桥生效。',
        accessTokenEditHint: '只有桥设了 ONEBOT_ACCESS_TOKEN 才需要；留空不修改。',
        accountPort: '端口',
        accountNoKey: '还没有密钥',
        accountBridgeFailed: '桥启动失败',
        accountStartAll: '启动全部桥',
        accountStopAll: '停止全部桥',
        accountAllStarted: '已启动所有可启动的桥。',
        accountAllStopped: '已停止所有桥。',
        accountCurrentLabel: '当前账号',
        accountDefaultName: '默认账号',
        onboardingTitle: '第一次使用？',
        onboardingStep1: '在 MondChat 打开「账号」→「创建 agent」。',
        onboardingStep2: '复制只显示一次的 account_key。',
        onboardingStep3: '点「添加账号」粘贴密钥，桥会自动启动。',
        onboardingNoHost: '当前宿主不能托起进程，需要按教程手动启动桥。',
        settingsScope: '这些默认值对所有账号生效；人格和桥按账号单独设置。',
        bridge: '桥',
        connected: '已连接',
        disconnected: '未连接',
        address: '地址',
        process: '进程 / 连接',
        bridgeScript: '桥脚本',
        accountKeyFile: '账号密钥',
        error: '错误',
        start: '启动桥',
        stop: '停止桥',
        restart: '重启',
        busy: '处理中…',
        managed: '桥由 DSH 作为子进程托管，插件卸载时会一起停掉。',
        unmanaged: '这个宿主不能启动进程，桥需要你自己跑。',
        external: '这个端口上已经有桥在应答（插件之外启动的），所以不再允许重复启动。',
        settings: '设置',
        save: '保存',
        savedReload: '已保存。插件会重装一次，桥跟着重连。',
        persona: '人格',
        personaEditor: '人格编辑器',
        personaExpand: '编辑',
        personaCollapse: '收起',
        personaCurrent: '当前使用',
        personaId: 'ID',
        personaName: '名称',
        personaDescription: '简介',
        personaTags: '标签',
        personaBody: '正文',
        personaNew: '新建',
        personaSave: '保存人格',
        personaDelete: '删除',
        personaTemplate: '填入模板',
        personaFormat: '格式：frontmatter 写 name / description / tags，正文建议按 身份 / 说话方式 / 性格与偏好 / 边界 四段写。',
        personaSaved: '人格已保存。',
        personaDeleted: '人格已删除。',
        personaRequired: 'ID、名称和正文不能为空。',
        personaConfirmDelete: '确定删除这个人格文件？',
        timezone: '时区',
        timezoneHint: 'IANA 名称，如 Asia/Shanghai；留空跟随宿主。',
        language: '回复语言',
        groups: '群聊',
        groupWhitelist: '群号白名单',
        groupWhitelistHint: '群号是群资料里的 G1；逗号分隔，G1 和 1 等价。留空 = 所有群都接。',
        chatTitle: '群聊接入',
        chatDesc: '决定哪些 MondChat 群会进入 DSH。关闭后所有群消息都不处理；白名单只放行列出的群。',
        chatOn: '已开启',
        chatOff: '已关闭',
        chatSwitchHint: '关闭 = 所有群都不接；私聊不受影响。',
        chatWhitelistAll: '当前不限群：所有群都会接。想限制就填群号。',
        chatWhitelistList: '当前只接 {count} 个群：{list}',
        chatWhitelistOff: '群聊接入已关闭，白名单不生效。',
        chatSave: '保存群聊设置',
        chatReloadHint: '保存会重装一次插件，桥跟着重连。',
        moodEnabled: '心情',
        moodJudge: '用模型判断心情',
        moodJudgeHint: '每轮回完多一次很短的模型调用，比关键词更准；默认关闭。',
        moodEnabledHint: '关闭后聊天不再影响心情，手动按钮也不可用。',
        moodTitle: '心情',
        moodHint: '心情会随时间慢慢回到平常，并悄悄改变她说话的方式。',
        moodDisabled: '心情已关闭。在设置里打开后，聊天才会影响它。',
        moodUp: '开心一点',
        moodDown: '低落一点',
        moodReset: '回到平常',
        moodHistory: '最近变化',
    errorsMode: '报错提醒',
    errorsHint: '出问题时往聊天里发什么；任何一档都会写日志。',
    errorsFull: '完整报错',
    errorsCode: '只发报错码',
    errorsSilent: '不提示',
    logTitle: '日志',
    logHint: '插件记下的每一行都会落到文件，可以导出成 .log。',
    logBadge: '文件',
    logExport: '导出 .log',
    balanceAmount: '余额',
    balanceHint: '你自己在服务商那里看到的余额；插件只扣自己发起的模型调用。',
    balanceLow: '低于多少提醒',
    balanceLowHint: '估算余额低于这个数时私聊提醒一次。',
    balancePrice: '每百万 token 单价',
    balancePriceHint: '用来把用量折算成钱；填 0 就不算花费。',
    accountKey: '账号密钥',
    accessToken: '桥 accessToken',
    secretsUnset: '未设置',
        moodReason: '因为{reason}',
        moodValue: '{value} / 100',
        moodBright: '超开心',
        moodGood: '心情不错',
        moodNormal: '平平常常',
        moodLow: '有点低落',
        moodSad: '不太开心',
        memoryTitle: '记忆',
        memoryHint: '导入长期事实：{"facts":[{"conversation":"private:100000004","text":"…","importance":0.8}]}；直接给对象数组也接受。',
        memoryImport: '导入 JSON',
        memoryImporting: '导入中…',
        memoryImported: '导入 {imported} 条，跳过 {skipped} 条。',
        memoryInvalidJson: '文件不是合法的 JSON。',
        statsConversations: '会话',
        statsUnread: '待处理',
        statsRaw: '原话',
        statsFacts: '长期事实',
        conversations: '已接入的会话',
        empty: '还没有 MondChat 消息进来。给 bot 账号发一条私聊就会出现在这里。',
        unread: '{count} 条待处理',
        dropped: '（{count} 条因积压被丢弃）',
        live: '在线',
        cold: '未在线',
        lastActivity: '最近消息',
        gate: '主动话题',
        gateSummary: '安静 {idle} 分钟后可起话头 · 每小时 {max} 次 · 免打扰 {quiet}',
        idle: '安静分钟',
        perHour: '每小时上限',
        quiet: '免打扰时段',
        reset: '回到全局',
        edit: '编辑',
        close: '收起',
        loadFailed: '读取状态失败：{message}',
        actionFailed: '操作失败：{message}',
      },
    }

    const CSS = `
.jk-root{height:100%;overflow-y:auto;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328);
  font-size:13px;line-height:1.6;padding:var(--dsh-frame-top-clearance,24px) 0 44px;box-sizing:border-box;
  font-family:var(--dsh-font-family-ui,inherit)}
.jk-wrap{max-width:1080px;margin:0 auto;padding:0 28px;display:grid;gap:16px}
.jk-hero{display:flex;align-items:center;gap:16px;padding:20px 22px;border-radius:16px;position:relative;overflow:hidden;
  border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));
  background:linear-gradient(120deg,rgba(91,124,250,.16),rgba(167,139,250,.08) 55%,transparent 85%),var(--dsw-alias-bg-layer-1,#fff)}
.jk-logo{width:54px;height:54px;border-radius:14px;flex:none;display:grid;place-items:center;color:#fff;
  background:linear-gradient(135deg,#5b7cfa,#8b5cf6);box-shadow:0 6px 16px rgba(91,124,250,.28)}
.jk-hero-main{flex:1;min-width:0}
.jk-hero h1{margin:0;font-size:19px;font-weight:650;letter-spacing:.2px}
.jk-hero p{margin:2px 0 0;color:var(--dsw-alias-label-secondary,#57606a);font-size:12px}
.jk-pills{display:flex;gap:6px;flex-wrap:wrap;margin-top:9px}
.jk-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;font-size:12px;
  background:var(--dsw-alias-bg-layer-2,#f6f8fa);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));color:var(--dsw-alias-label-secondary,#57606a)}
.jk-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#8b949e)}
.jk-dot.ok{background:var(--dsw-alias-state-success-primary,#1a7f37)}
.jk-dot.warn{background:var(--dsw-alias-state-warn-primary,#bf8700)}
.jk-dot.err{background:var(--dsw-alias-state-error-primary,#cf222e)}
.jk-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.jk-stat{padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));
  background:var(--dsw-alias-bg-layer-1,#fff)}
.jk-stat b{display:block;font-size:20px;font-weight:650;line-height:1.2}
.jk-stat span{display:block;margin-top:2px;font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
.jk-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}
.jk-span2{grid-column:1/-1}
.jk-card{border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));border-radius:14px;
  background:var(--dsw-alias-bg-layer-1,#fff);padding:16px 18px;display:grid;gap:10px;min-width:0}
.jk-card-head{display:flex;align-items:center;gap:8px;font-weight:600;min-height:24px}
.jk-card-head h2{margin:0;font-size:14px;font-weight:650}
.jk-spacer{flex:1}
.jk-desc{margin:0;color:var(--dsw-alias-label-secondary,#57606a);font-size:12px}
.jk-note{color:var(--dsw-alias-label-tertiary,#8b949e);font-size:12px;margin:0}
.jk-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;
  color:var(--dsw-alias-label-secondary,#57606a);word-break:break-all}
.jk-code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;
  color:var(--dsw-alias-label-tertiary,#8b949e);overflow-wrap:anywhere;word-break:normal}
.jk-kv{display:flex;align-items:baseline;gap:10px;min-height:20px}
.jk-kv > span{min-width:92px;color:var(--dsw-alias-label-secondary,#57606a);font-size:12px}
.jk-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.jk-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));
  background:var(--dsw-alias-bg-layer-2,#f6f8fa);color:var(--dsw-alias-label-primary,#1f2328);border-radius:8px;
  padding:5px 12px;font-size:12px;font-family:inherit;cursor:pointer;transition:background .12s,border-color .12s,opacity .12s}
.jk-btn:hover:not(:disabled){border-color:#5b7cfa;background:rgba(91,124,250,.08)}
.jk-btn:disabled{opacity:.45;cursor:not-allowed}
.jk-btn.primary{background:#5b7cfa;border-color:#5b7cfa;color:#fff}
.jk-btn.primary:hover:not(:disabled){background:#4a6cf0;border-color:#4a6cf0}
.jk-btn.sm{padding:3px 10px}
.jk-input,.jk-select,.jk-textarea{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:8px;
  background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328);padding:6px 10px;
  font-size:12px;font-family:inherit;min-width:0;max-width:100%;box-sizing:border-box}
.jk-input:focus,.jk-select:focus,.jk-textarea:focus{outline:none;border-color:#5b7cfa;box-shadow:0 0 0 3px rgba(91,124,250,.16)}
.jk-select{min-width:160px}
.jk-textarea{width:100%;min-height:240px;resize:vertical;line-height:1.7;
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.jk-form{display:grid;grid-template-columns:1fr 1fr;gap:12px 16px}
.jk-field{display:grid;gap:4px;min-width:0}
.jk-field.wide{grid-column:1/-1}
.jk-field-label{font-size:12px;font-weight:560;color:var(--dsw-alias-label-secondary,#57606a)}
.jk-field-hint{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8b949e)}
.jk-field input[type="text"],.jk-field input[type="number"],.jk-field .jk-input,.jk-field .jk-select{width:100%}
.jk-switch{width:38px;height:22px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));
  background:var(--dsw-alias-bg-layer-2,#e7ebf0);position:relative;cursor:pointer;transition:background .15s,border-color .15s;padding:0}
.jk-switch:after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;
  box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s}
.jk-switch.on{background:#5b7cfa;border-color:#5b7cfa}
.jk-switch.on:after{transform:translateX(16px)}
.jk-switch:disabled{opacity:.45;cursor:not-allowed}
.jk-switch-row{display:flex;align-items:center;gap:8px;min-height:26px}
.jk-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 9px;border-radius:999px;font-size:11.5px;
  background:var(--dsw-alias-bg-layer-2,#f6f8fa);color:var(--dsw-alias-label-secondary,#57606a);white-space:nowrap}
.jk-badge.ok{color:var(--dsw-alias-state-success-primary,#1a7f37);background:rgba(26,127,55,.1)}
.jk-badge.err{color:var(--dsw-alias-state-error-primary,#cf222e);background:rgba(207,34,46,.1)}
.jk-badge.mood{font-size:12px}
.jk-error{color:var(--dsw-alias-state-error-primary,#cf222e);font-size:12px;margin:0}
.jk-notice{color:var(--dsw-alias-state-success-primary,#1a7f37);font-size:12px;margin:0}
.jk-mood-head{display:flex;align-items:baseline;gap:8px}
.jk-mood-head b{font-size:16px;font-weight:650}
.jk-mood-head span{color:var(--dsw-alias-label-secondary,#57606a);font-size:12px}
.jk-mood-bar{height:9px;border-radius:999px;overflow:hidden;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));
  background:var(--dsw-alias-bg-layer-2,#f1f3f6)}
.jk-mood-bar > i{display:block;height:100%;border-radius:999px;transition:width .4s ease;
  background:linear-gradient(90deg,#8ab4ff,#5b7cfa 58%,#a78bfa)}
.jk-history{display:grid;gap:6px;margin-top:2px}
.jk-history-row{display:flex;align-items:baseline;gap:8px;font-size:12px;
  color:var(--dsw-alias-label-secondary,#57606a);border-top:1px dashed var(--dsw-alias-border-l1,rgba(0,0,0,.08));padding-top:6px}
.jk-history-row:first-child{border-top:0;padding-top:0}
.jk-history-row time{color:var(--dsw-alias-label-tertiary,#8b949e);font-size:11.5px;min-width:64px}
.jk-history-row .delta{font-weight:600;white-space:nowrap}
.jk-history-row .delta.up{color:var(--dsw-alias-state-success-primary,#1a7f37)}
.jk-history-row .delta.down{color:var(--dsw-alias-state-error-primary,#cf222e)}
.jk-history-row .why{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jk-item{display:grid;gap:8px;padding:12px 14px;border-radius:12px;
  border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));background:var(--dsw-alias-bg-base,#fff)}
.jk-item-head{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.jk-item-title{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.jk-item-meta{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8b949e)}
.jk-gate{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 14px;align-items:end;
  padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08))}
.jk-gate-actions{display:flex;gap:8px;align-items:center;grid-column:1/-1;flex-wrap:wrap}
.jk-empty{padding:26px 12px;text-align:center;color:var(--dsw-alias-label-tertiary,#8b949e)}
.jk-empty .big{font-size:26px;margin-bottom:4px}
.jk-list{display:grid;gap:8px}
.jk-memory-line{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap}
.jk-memory-line .jk-note{flex:1;min-width:240px}
.jk-chat-summary{display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:10px;
  background:var(--dsw-alias-bg-layer-2,#f6f8fa);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));
  color:var(--dsw-alias-label-secondary,#57606a);font-size:12px}
.jk-onboard{display:grid;gap:8px;padding:14px 16px;border-radius:14px;
  border:1px solid rgba(91,124,250,.32);background:linear-gradient(120deg,rgba(91,124,250,.12),rgba(167,139,250,.06));
  font-size:12px}
.jk-onboard b{font-size:13px}
.jk-onboard ol{margin:0;padding-left:20px;display:grid;gap:3px;color:var(--dsw-alias-label-secondary,#57606a)}
.jk-account-list{display:grid;gap:8px}
.jk-account{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:12px;
  border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));background:var(--dsw-alias-bg-base,#fff)}
.jk-account.current{border-color:#5b7cfa;background:rgba(91,124,250,.06)}
.jk-account-main{display:flex;align-items:center;gap:8px;min-width:0;flex:1;flex-wrap:wrap}
.jk-account-name{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jk-account-meta{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8b949e);white-space:nowrap}
.jk-account-form{border-top:1px dashed var(--dsw-alias-border-l1,rgba(0,0,0,.08));padding-top:12px;margin-top:2px}
@media (max-width:840px){.jk-grid{grid-template-columns:1fr}.jk-span2{grid-column:auto}.jk-stats{grid-template-columns:repeat(2,1fr)}
  .jk-form{grid-template-columns:1fr}.jk-gate{grid-template-columns:1fr}.jk-wrap{padding:0 16px}}
`

    const cx = (...parts) => parts.filter(Boolean).join(' ')
    const fill = (text, values) => String(text).replace(/\{(\w+)\}/g, (_, key) => (values[key] ?? ''))
    // 只用于面板预览；真正落库的解析在 service 的 normalizeGroupWhitelist。
    const parseGroupNumbers = (value) => [...new Set(String(value ?? '')
      .split(/[,，\s]+/)
      .map((item) => item.trim().replace(/^[Gg]/, ''))
      .map(Number)
      .filter((number) => Number.isInteger(number) && number > 0))]
    const groupNumberList = (numbers) => {
      const shown = numbers.slice(0, 12).map((number) => `G${number}`).join('、')
      return numbers.length > 12 ? `${shown} …` : shown
    }
    const BODY_TEMPLATE = [
      '## 身份',
      '你是谁、在什么场景里聊天。',
      '',
      '## 说话方式',
      '句子长短、语气、常用词、要不要用 Markdown、要不要用表情。',
      '',
      '## 性格与偏好',
      '在意什么、不喜欢什么、遇到不同意见怎么处理。',
      '',
      '## 边界',
      '不能做什么、不能假装拥有什么、隐私和群聊里的规矩。',
    ].join('\n')

    const MOOD_ICON = {
      bright: '😄',
      good: '🙂',
      normal: '😐',
      low: '😔',
      sad: '😞',
    }

    const moodIcon = (level) => MOOD_ICON[level] ?? MOOD_ICON.normal

    // 这些插槽只声明了 id/order/key；翻译走模块内绑定。
    let boundT = (key) => key

    const when = (ts) => {
      if (!ts) return '—'
      const date = new Date(ts)
      return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
    }

    const clock = (ts) => {
      const date = new Date(Number(ts) || Date.now())
      return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }

    async function request(path, body, account = '') {
      const target = account ? `${path}${path.includes('?') ? '&' : '?'}account=${encodeURIComponent(account)}` : path
      const response = await fetch(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || ('HTTP ' + response.status))
      return data
    }

    function useStyle() {
      React.useEffect(() => {
        if (document.getElementById('jadekaninchen-style')) return
        const el = document.createElement('style')
        el.id = 'jadekaninchen-style'
        el.textContent = CSS
        document.head.appendChild(el)
      }, [])
    }

    function Icon(props) {
      const size = (props && props.size) || 26
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('path', { d: 'M8.2 9.7C6.6 7.3 6.2 4.7 7.1 3.9c.9-.9 2.6.2 3.5 2.5' }),
      h('path', { d: 'M15.8 9.7c1.6-2.4 2-5 1.1-5.8-.9-.9-2.6.2-3.5 2.5' }),
      h('path', { d: 'M4.5 14.2c0-3.4 3.4-5.6 7.5-5.6s7.5 2.2 7.5 5.6c0 3.1-3.3 5.1-7.5 5.1s-7.5-2-7.5-5.1z' }),
      h('circle', { cx: 9.2, cy: 13.6, r: 0.8, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 14.8, cy: 13.6, r: 0.8, fill: 'currentColor', stroke: 'none' }),
      h('path', { d: 'M12 16.1l-.8-.8h1.6z', fill: 'currentColor', stroke: 'none' }))
    }

    function Card({ title, desc, right, children, className }) {
      return h('section', { className: cx('jk-card', className) },
        title ? h('div', { className: 'jk-card-head' },
          h('h2', null, title),
          h('div', { className: 'jk-spacer' }),
          right || null) : null,
        desc ? h('p', { className: 'jk-desc' }, desc) : null,
        children)
    }

    function Field({ label, hint, wide, children }) {
      // 原生输入直接带 aria-label；自定义控件（开关）自己声明。
      const control = React.isValidElement(children) && typeof children.type === 'string'
        ? React.cloneElement(children, { 'aria-label': children.props['aria-label'] ?? label })
        : children
      return h('div', { className: cx('jk-field', wide && 'wide') },
        h('span', { className: 'jk-field-label' }, label),
        control,
        hint ? h('span', { className: 'jk-field-hint' }, hint) : null)
    }

    function Switch({ on, onChange, disabled, label }) {
      return h('button', {
        type: 'button',
        className: cx('jk-switch', on && 'on'),
        role: 'switch',
        'aria-checked': !!on,
        'aria-label': label,
        disabled,
        onClick: () => !disabled && onChange(!on),
      })
    }

    function Btn({ kind, small, onClick, disabled, title, children }) {
      return h('button', {
        type: 'button',
        title,
        className: cx('jk-btn', kind, small && 'sm'),
        disabled,
        onClick,
      }, children)
    }

    function PanelPage() {
      const t = boundT
      useStyle()
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [draft, setDraft] = React.useState(null)
      const [editing, setEditing] = React.useState('')
      const [gateDraft, setGateDraft] = React.useState({})
      const [personaOpen, setPersonaOpen] = React.useState(false)
      const [personaDraft, setPersonaDraft] = React.useState(null)
      const [personaBusy, setPersonaBusy] = React.useState('')
      const [personaNotice, setPersonaNotice] = React.useState('')
      const [personaError, setPersonaError] = React.useState('')
      const [personaCreating, setPersonaCreating] = React.useState(false)
      const [memoryBusy, setMemoryBusy] = React.useState(false)
      const [memoryNotice, setMemoryNotice] = React.useState('')
      const [memoryError, setMemoryError] = React.useState('')
      const [moodBusy, setMoodBusy] = React.useState(false)
      const [moodError, setMoodError] = React.useState('')
      const [accountId, setAccountId] = React.useState(() => {
        try {
          return window.localStorage.getItem('jadekaninchen.account') || ''
        } catch {
          return ''
        }
      })
      const [accounts, setAccounts] = React.useState([])
      const [accountOpen, setAccountOpen] = React.useState(false)
      const [accountBusy, setAccountBusy] = React.useState('')
      const [accountNotice, setAccountNotice] = React.useState('')
      const [accountError, setAccountError] = React.useState('')
      const [accountDraft, setAccountDraft] = React.useState({ label: '', persona: '', bridge: '', accountKey: '', accessToken: '' })
      const [newAccount, setNewAccount] = React.useState({ label: '', accountKey: '' })
      const [reloadTick, setReloadTick] = React.useState(0)
      const memoryInput = React.useRef(null)
      const loadedPersona = React.useRef('')

      // 所有面板请求都自动带上当前账号；账号管理本身用 noAccount。
      const post = (path, body, options = {}) => {
        if (options.noAccount) return request(path, body)
        return request(path, accountId ? { ...body, account: accountId } : body, accountId)
      }
      const refresh = () => setReloadTick((value) => value + 1)

      // 记住当前账号：改完全局设置插件重装后，面板还停在原来那个账号。
      React.useEffect(() => {
        try {
          if (accountId) window.localStorage.setItem('jadekaninchen.account', accountId)
        } catch {
          // 隐私模式/禁用存储时只是不记忆。
        }
      }, [accountId])

      React.useEffect(() => {
        let alive = true
        async function load() {
          try {
            const target = accountId ? `${STATUS}?account=${encodeURIComponent(accountId)}` : STATUS
            const response = await fetch(target, { cache: 'no-store' })
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const next = await response.json()
            if (!alive) return
            setData(next)
            setAccounts(Array.isArray(next.accounts) ? next.accounts : [])
            setError('')
            if (next.account && next.account !== accountId) setAccountId(next.account)
            setDraft((current) => {
              if (current && current.account === next.account) return current
              return {
                account: next.account,
                timezone: next.config?.timezone ?? '',
                language: next.config?.language ?? 'zh',
                groups: next.config?.groups !== false,
                groupWhitelist: (Array.isArray(next.config?.groupWhitelist)
                  ? next.config.groupWhitelist
                  : []).join(', '),
                moodEnabled: next.config?.mood?.enabled !== false,
                moodJudge: next.config?.mood?.judge === true,
                errorsMode: next.config?.errors?.mode ?? 'full',
                balanceAmount: next.config?.balance?.amount ?? 0,
                balanceLow: next.config?.balance?.low ?? 5,
                balancePrice: next.config?.balance?.pricePerMillion ?? 0,
              }
            })
          } catch (failure) {
            if (alive) setError(String((failure && failure.message) || failure))
          }
        }
        load()
        const timer = setInterval(load, 5000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [accountId, reloadTick])

      React.useEffect(() => {
        setEditing('')
        setGateDraft({})
        setPersonaDraft(null)
        setPersonaNotice('')
        setPersonaError('')
        loadedPersona.current = ''
      }, [accountId])

      React.useEffect(() => {
        const current = accounts.find((item) => item.id === data?.account)
        setAccountDraft({
          label: current?.label ?? '',
          persona: data?.config?.persona ?? '',
          bridge: current?.bridge?.url ?? '',
          accountKey: '',
          accessToken: '',
        })
      }, [data?.account])

      React.useEffect(() => {
        const id = data?.config?.persona
        const key = `${data?.account ?? ''}:${id ?? ''}`
        if (!id || loadedPersona.current === key) return undefined
        loadedPersona.current = key
        let alive = true
        post(PERSONAS, { action: 'read', id })
          .then((result) => {
            if (!alive) return
            setPersonaDraft({
              ...result.persona,
              tags: (result.persona.tags || []).join(', '),
            })
            setPersonaError('')
          })
          .catch((failure) => {
            if (alive) setPersonaError(String((failure && failure.message) || failure))
          })
        return () => { alive = false }
      }, [data?.config?.persona, data?.account, accountId])

      const run = async (label, task) => {
        setBusy(label)
        setNotice('')
        setError('')
        try {
          const result = await task()
          setNotice(result?.reload ? t('savedReload') : '')
        } catch (failure) {
          setError(fill(t('actionFailed'), { message: String((failure && failure.message) || failure) }))
        } finally {
          setBusy('')
        }
      }

      const saveChat = () => run('chat', () => post(SETTINGS, {
        global: {
          groups: draft?.groups !== false,
          // 原样交给服务端 normalizeGroupWhitelist，面板不再维护第二套解析。
          groupWhitelist: draft?.groupWhitelist ?? '',
          errors: { mode: draft?.errorsMode ?? 'full' },
        },
      }))

      const switchAccount = (id) => {
        if (!id || id === accountId) return
        setAccountId(id)
        setDraft(null)
        setData(null)
        setNotice('')
        setError('')
        setAccountNotice('')
        setAccountError('')
      }

      const saveAccount = async () => {
        if (!data?.account) return
        if (!String(accountDraft.bridge || '').trim()) {
          setAccountError(t('accountBridgeHint'))
          return
        }
        setAccountBusy('save')
        setAccountNotice('')
        setAccountError('')
        try {
          await post(ACCOUNTS, {
            action: 'update',
            id: data.account,
            label: accountDraft.label,
            persona: accountDraft.persona,
            bridge: accountDraft.bridge || undefined,
            accountKey: accountDraft.accountKey || undefined,
            accessToken: accountDraft.accessToken || undefined,
          }, { noAccount: true })
          setAccountDraft((current) => ({ ...current, accountKey: '', accessToken: '' }))
          setAccountNotice(t('accountSaved'))
          refresh()
        } catch (failure) {
          setAccountError(String((failure && failure.message) || failure))
        } finally {
          setAccountBusy('')
        }
      }

      const addAccount = async () => {
        if (!newAccount.accountKey.trim()) {
          setAccountError(t('accountKeyHint'))
          return
        }
        setAccountBusy('add')
        setAccountNotice('')
        setAccountError('')
        try {
          const result = await post(ACCOUNTS, {
            action: 'add',
            label: newAccount.label,
            accountKey: newAccount.accountKey,
          }, { noAccount: true })
          setAccountId(result.account.id)
          setAccountOpen(false)
          setNewAccount({ label: '', accountKey: '' })
          setDraft(null)
          setData(null)
          setAccountNotice(t('accountAdded'))
          if (result.startError) {
            setAccountError(fill(t('actionFailed'), { message: result.startError }))
          }
          refresh()
        } catch (failure) {
          setAccountError(String((failure && failure.message) || failure))
        } finally {
          setAccountBusy('')
        }
      }

      const removeAccount = async () => {
        if (!data?.account) return
        if (typeof window !== 'undefined' && !window.confirm(t('accountRemoveConfirm'))) return
        setAccountBusy('remove')
        setAccountNotice('')
        setAccountError('')
        try {
          const result = await post(ACCOUNTS, { action: 'remove', id: data.account }, { noAccount: true })
          setAccountId(result.account)
          setDraft(null)
          setData(null)
          setAccountNotice(t('accountRemoved'))
          refresh()
        } catch (failure) {
          setAccountError(String((failure && failure.message) || failure))
        } finally {
          setAccountBusy('')
        }
      }

      const runAllBridges = async (action) => {
        setAccountBusy(action)
        setAccountNotice('')
        setAccountError('')
        try {
          const result = await post(ACCOUNTS, { action }, { noAccount: true })
          setAccountNotice(action === 'start-all' ? t('accountAllStarted') : t('accountAllStopped'))
          if (Array.isArray(result.errors) && result.errors.length > 0) {
            setAccountError(result.errors.map((item) => `${item.account}: ${item.message}`).join('; '))
          }
          refresh()
        } catch (failure) {
          setAccountError(String((failure && failure.message) || failure))
        } finally {
          setAccountBusy('')
        }
      }

      const openPersona = async (id) => {
        if (!id) return
        setPersonaBusy('read')
        setPersonaError('')
        setPersonaNotice('')
        try {
          const result = await post(PERSONAS, { action: 'read', id })
          setPersonaDraft({ ...result.persona, tags: (result.persona.tags || []).join(', ') })
          setPersonaCreating(false)
        } catch (failure) {
          setPersonaError(String((failure && failure.message) || failure))
        } finally {
          setPersonaBusy('')
        }
      }

      const newPersona = () => {
        setPersonaCreating(true)
        setPersonaError('')
        setPersonaNotice('')
        setPersonaDraft({
          id: '',
          name: '',
          description: '',
          tags: '',
          body: BODY_TEMPLATE,
        })
      }

      const savePersona = async () => {
        if (!personaDraft) return
        const id = String(personaDraft.id || '').trim()
        const name = String(personaDraft.name || '').trim()
        const body = String(personaDraft.body || '').trim()
        if (!id || !name || !body) {
          setPersonaError(t('personaRequired'))
          return
        }
        setPersonaBusy('save')
        setPersonaError('')
        setPersonaNotice('')
        try {
          const result = await post(PERSONAS, {
            action: 'save',
            id,
            name,
            description: personaDraft.description || '',
            tags: personaDraft.tags || '',
            body,
          })
          setPersonaDraft({ ...result.persona, tags: (result.persona.tags || []).join(', ') })
          setPersonaCreating(false)
          loadedPersona.current = result.persona.id
          setData((current) => (current ? { ...current, personas: result.personas || current.personas } : current))
          setDraft((current) => (current ? { ...current, persona: result.persona.id } : current))
          setPersonaNotice(t('personaSaved'))
        } catch (failure) {
          setPersonaError(String((failure && failure.message) || failure))
        } finally {
          setPersonaBusy('')
        }
      }

      const deletePersona = async () => {
        if (!personaDraft?.id) return
        if (typeof window !== 'undefined' && !window.confirm(t('personaConfirmDelete'))) return
        setPersonaBusy('delete')
        setPersonaError('')
        setPersonaNotice('')
        try {
          const result = await post(PERSONAS, { action: 'delete', id: personaDraft.id })
          setData((current) => (current ? { ...current, personas: result.personas || current.personas } : current))
          setPersonaNotice(t('personaDeleted'))
          setPersonaDraft(null)
          loadedPersona.current = ''
          await openPersona(data?.config?.persona)
        } catch (failure) {
          setPersonaError(String((failure && failure.message) || failure))
        } finally {
          setPersonaBusy('')
        }
      }

      const importMemory = async (event) => {
        const file = event.target.files && event.target.files[0]
        event.target.value = ''
        if (!file) return
        setMemoryBusy(true)
        setMemoryNotice('')
        setMemoryError('')
        try {
          let parsed
          try {
            parsed = JSON.parse(await file.text())
          } catch {
            throw new Error(t('memoryInvalidJson'))
          }
          const result = await post(MEMORY, { action: 'import', data: parsed })
          setMemoryNotice(fill(t('memoryImported'), {
            imported: result.imported ?? 0,
            skipped: result.skipped ?? 0,
          }))
          setData((current) => (current ? { ...current, memory: result.memory || current.memory } : current))
        } catch (failure) {
          setMemoryError(String((failure && failure.message) || failure))
        } finally {
          setMemoryBusy(false)
        }
      }

      const changeMood = async (action, delta) => {
        setMoodBusy(true)
        setMoodError('')
        try {
          const result = await post(MOOD, action === 'reset'
            ? { action: 'reset' }
            : { action: 'adjust', delta })
          setData((current) => (current ? { ...current, mood: result.mood || current.mood } : current))
        } catch (failure) {
          setMoodError(String((failure && failure.message) || failure))
        } finally {
          setMoodBusy(false)
        }
      }

      const header = h('div', { className: 'jk-hero' },
        h('div', { className: 'jk-logo' }, h(Icon, { size: 30 })),
        h('div', { className: 'jk-hero-main' },
          h('h1', null, t('title')),
          h('p', null, t('subtitle')),
          data ? h('div', { className: 'jk-pills' },
            h('span', { className: 'jk-pill' },
              h('span', null, '🤖 '),
              data.accountLabel || t('accountDefaultName')),
            h('span', { className: 'jk-pill' },
              h('span', { className: cx('jk-dot', data.bridge?.connection === 'connected' ? 'ok' : 'warn') }),
              data.bridge?.connection === 'connected' ? t('connected') : t('disconnected')),
            h('span', { className: 'jk-pill' },
              h('span', null, '🐰 '),
              (data.personas || []).find((item) => item.id === data.config?.persona)?.name
                || data.config?.persona || '—'),
            data.mood?.enabled ? h('span', { className: 'jk-pill' },
              h('span', null, moodIcon(data.mood.level)),
              t('mood' + capitalize(data.mood.level || 'normal'))) : null) : null))

      if (!data) {
        return h('div', { className: 'jk-root' }, h('div', { className: 'jk-wrap' }, header,
          h('div', { className: 'jk-note' }, error
            ? fill(t('loadFailed'), { message: error })
            : '…')))
      }

      const bridge = data.bridge || {}
      const controls = data.controls || {}
      const config = data.config || {}
      const memory = data.memory || {}
      const mood = data.mood || {}
      const conversations = Array.isArray(data.conversations) ? data.conversations : []
      const connected = bridge.connection === 'connected'
      const running = bridge.process === 'running'
      // 端口上已经有桥在应答（用户自己跑的）：别再起第二个，会撞端口。
      const external = connected && !controls.inProcess
      const currentPersona = (data.personas || []).find((item) => item.id === config.persona)
      const unreadTotal = conversations.reduce((sum, item) => sum + (item.unread || 0), 0)

      const stats = h('div', { className: 'jk-stats' },
        h('div', { className: 'jk-stat' }, h('b', null, conversations.length), h('span', null, t('statsConversations'))),
        h('div', { className: 'jk-stat' }, h('b', null, unreadTotal), h('span', null, t('statsUnread'))),
        h('div', { className: 'jk-stat' }, h('b', null, memory.rawRecords ?? 0), h('span', null, t('statsRaw'))),
        h('div', { className: 'jk-stat' }, h('b', null, memory.activeFacts ?? 0), h('span', null, t('statsFacts'))))

      const currentAccount = accounts.find((item) => item.id === data.account) || null
      const accountPersonaOptions = Array.isArray(data.personas) ? data.personas : []
      const noKey = accounts.length > 0 && accounts.every((item) => !item.hasAccountKey)
      const onboarding = noKey
        ? h('div', { className: 'jk-onboard' },
          h('b', null, t('onboardingTitle')),
          h('ol', null,
            h('li', null, t('onboardingStep1')),
            h('li', null, t('onboardingStep2')),
            h('li', null, t('onboardingStep3'))),
          controls.bridge ? null : h('p', { className: 'jk-note' }, t('onboardingNoHost')))
        : null

      const accountRows = accounts.map((item) => {
        const itemConnected = item.bridge?.connection === 'connected'
        return h('div', {
          key: item.id,
          className: cx('jk-account', item.id === data.account && 'current'),
        },
          h('span', { className: cx('jk-dot', itemConnected ? 'ok' : (item.hasAccountKey ? 'warn' : 'err')) }),
          h('div', { className: 'jk-account-main' },
            h('span', { className: 'jk-account-name' }, item.label || item.id),
            item.id === data.account ? h('span', { className: 'jk-badge ok' }, t('accountCurrent')) : null,
            item.legacy ? h('span', { className: 'jk-badge' }, t('accountDefaultName')) : null,
            h('span', { className: 'jk-account-meta' }, `${t('accountPort')} ${item.port ?? '—'}`),
            h('span', { className: 'jk-account-meta' }, `🐰 ${item.personaName || item.persona || '—'}`),
            item.unread > 0 ? h('span', { className: 'jk-badge' }, fill(t('unread'), { count: item.unread })) : null,
            item.bridge?.process === 'failed'
              ? h('span', { className: 'jk-badge err' }, t('accountBridgeFailed'))
              : null,
            item.hasAccountKey ? null : h('span', { className: 'jk-badge err' }, t('accountNoKey'))),
          item.id === data.account
            ? null
            : h(Btn, { small: true, onClick: () => switchAccount(item.id) }, t('accountSwitch')))
      })

      const accountsCard = h(Card, {
        title: t('accountsTitle'),
        desc: t('accountsDesc'),
        className: 'jk-span2',
        right: h('div', { className: 'jk-actions' },
          h(Btn, {
            small: true,
            disabled: accountBusy !== '',
            onClick: () => runAllBridges('start-all'),
          }, accountBusy === 'start-all' ? t('busy') : t('accountStartAll')),
          h(Btn, {
            small: true,
            disabled: accountBusy !== '',
            onClick: () => runAllBridges('stop-all'),
          }, accountBusy === 'stop-all' ? t('busy') : t('accountStopAll')),
          h(Btn, {
            kind: 'primary',
            small: true,
            onClick: () => {
              setAccountOpen((open) => !open)
              setAccountError('')
            },
          }, accountOpen ? t('accountCancel') : t('accountAdd'))),
      },
        h('div', { className: 'jk-account-list' }, accountRows),
        accountOpen ? h('div', { className: 'jk-account-form jk-form' },
          h(Field, { label: t('accountName') },
            h('input', {
              className: 'jk-input',
              type: 'text',
              value: newAccount.label,
              placeholder: t('accountNamePlaceholder'),
              onChange: (event) => setNewAccount({ ...newAccount, label: event.target.value }),
            })),
          h(Field, { label: t('accountKey'), hint: t('accountKeyHint') },
            h('input', {
              className: 'jk-input',
              type: 'password',
              value: newAccount.accountKey,
              onChange: (event) => setNewAccount({ ...newAccount, accountKey: event.target.value }),
            })),
          h('div', { className: 'jk-field wide' },
            h('p', { className: 'jk-note' }, t('accountAddHint'))),
          h('div', { className: 'jk-field wide jk-actions' },
            h(Btn, {
              kind: 'primary',
              disabled: accountBusy !== '',
              onClick: addAccount,
            }, accountBusy === 'add' ? t('busy') : t('accountAddStart')),
            h(Btn, {
              disabled: accountBusy !== '',
              onClick: () => setAccountOpen(false),
            }, t('accountCancel'))))
          : null,
        currentAccount ? h('div', { className: 'jk-account-form jk-form' },
          h(Field, { label: t('accountName') },
            h('input', {
              className: 'jk-input',
              type: 'text',
              value: accountDraft.label,
              onChange: (event) => setAccountDraft({ ...accountDraft, label: event.target.value }),
            })),
          h(Field, { label: t('accountPersona'), hint: t('accountPersonaHint') },
            h('select', {
              className: 'jk-select',
              value: accountDraft.persona,
              onChange: (event) => setAccountDraft({ ...accountDraft, persona: event.target.value }),
            },
            ...accountPersonaOptions.map((persona) => h('option', {
              key: persona.id,
              value: persona.id,
            }, persona.name || persona.id)),
            accountPersonaOptions.some((persona) => persona.id === accountDraft.persona)
              ? null
              : h('option', { key: 'account-persona-current', value: accountDraft.persona },
                accountDraft.persona || '—'))),
          h(Field, { label: t('accountBridge'), wide: true, hint: t('accountBridgeHint') },
            h('input', {
              className: 'jk-input',
              type: 'text',
              value: accountDraft.bridge,
              placeholder: 'ws://127.0.0.1:6700',
              onChange: (event) => setAccountDraft({ ...accountDraft, bridge: event.target.value }),
            })),
          h(Field, {
            label: t('accountKey'),
            hint: `${data.secrets?.accountKey || t('secretsUnset')} · ${t('accountKeyEditHint')}`,
          },
            h('input', {
              className: 'jk-input',
              type: 'password',
              value: accountDraft.accountKey,
              onChange: (event) => setAccountDraft({ ...accountDraft, accountKey: event.target.value }),
            })),
          h(Field, {
            label: t('accessToken'),
            hint: `${data.secrets?.accessToken || t('secretsUnset')} · ${t('accessTokenEditHint')}`,
          },
            h('input', {
              className: 'jk-input',
              type: 'password',
              value: accountDraft.accessToken,
              onChange: (event) => setAccountDraft({ ...accountDraft, accessToken: event.target.value }),
            })),
          h('div', { className: 'jk-field wide jk-actions' },
            h(Btn, {
              kind: 'primary',
              disabled: accountBusy !== '',
              onClick: saveAccount,
            }, accountBusy === 'save' ? t('busy') : t('accountSave')),
            h(Btn, {
              disabled: accountBusy !== '' || accounts.length <= 1,
              title: accounts.length <= 1 ? t('accountRemoveLast') : '',
              onClick: removeAccount,
            }, accountBusy === 'remove' ? t('busy') : t('accountRemove'))))
          : null,
        accountNotice ? h('p', { className: 'jk-notice' }, accountNotice) : null,
        accountError ? h('p', { className: 'jk-error' }, accountError) : null)

      const groupsOn = (draft?.groups ?? config.groups) !== false
      const whitelistNumbers = parseGroupNumbers(
        draft?.groupWhitelist ?? (Array.isArray(config.groupWhitelist) ? config.groupWhitelist.join(', ') : ''),
      )
      const whitelistPreview = !groupsOn
        ? t('chatWhitelistOff')
        : whitelistNumbers.length === 0
          ? t('chatWhitelistAll')
          : fill(t('chatWhitelistList'), {
            count: whitelistNumbers.length,
            list: groupNumberList(whitelistNumbers),
          })
      const chatCard = h(Card, {
        title: t('chatTitle'),
        desc: t('chatDesc'),
        right: h('span', { className: cx('jk-badge', groupsOn ? 'ok' : '') }, groupsOn ? t('chatOn') : t('chatOff')),
      },
        h('div', { className: 'jk-form' },
          h(Field, { label: t('groups'), hint: t('chatSwitchHint') },
            h('div', { className: 'jk-switch-row' },
              h(Switch, {
                on: groupsOn,
                label: t('groups'),
                onChange: (value) => setDraft({ ...draft, groups: value }),
              }),
              h('span', { className: 'jk-note' }, groupsOn ? t('chatOn') : t('chatOff')))),
          h(Field, { label: t('groupWhitelist'), wide: true, hint: t('groupWhitelistHint') },
            h('input', {
              className: 'jk-input',
              type: 'text',
              value: draft?.groupWhitelist ?? '',
              placeholder: 'G1, G3',
              onChange: (event) => setDraft({ ...draft, groupWhitelist: event.target.value }),
            }))),
        h('div', { className: 'jk-chat-summary' },
          h('span', { className: cx('jk-dot', groupsOn ? 'ok' : 'warn') }),
          h('span', null, whitelistPreview)),
        h('div', { className: 'jk-actions' },
          h(Btn, {
            kind: 'primary',
            disabled: busy !== '' || !draft,
            onClick: saveChat,
          }, busy === 'chat' ? t('busy') : t('chatSave')),
          h('span', { className: 'jk-note' }, t('chatReloadHint'))))

      const logCard = h(Card, {
        title: t('logTitle'),
        desc: t('logHint'),
        right: h('span', { className: 'jk-badge' }, t('logBadge')),
      },
        h('div', { className: 'jk-actions' },
          h('a', {
            className: 'jk-btn',
            href: `${LOG}?download=1`,
            download: 'jadekaninchen.log',
          }, t('logExport'))))

      const bridgeCard = h(Card, {
        title: t('bridge'),
        right: h('span', { className: cx('jk-badge', connected ? 'ok' : 'err') },
          h('span', { className: cx('jk-dot', connected ? 'ok' : 'err') }),
          connected ? t('connected') : t('disconnected')),
      },
        h('div', { className: 'jk-kv' }, h('span', null, t('address')), h('code', { className: 'jk-mono' }, bridge.url || '—')),
        h('div', { className: 'jk-kv' }, h('span', null, t('process')),
          h('code', { className: 'jk-mono' }, `${bridge.process || '—'} / ${bridge.connection || '—'}`)),
        controls.bridgeScript ? h('div', { className: 'jk-kv' },
          h('span', null, t('bridgeScript')),
          h('code', { className: 'jk-mono' }, controls.bridgeScript)) : null,
        data.accountLegacy && controls.accountKeyFile ? h('div', { className: 'jk-kv' },
          h('span', null, t('accountKeyFile')),
          h('code', { className: 'jk-mono' }, controls.accountKeyFile)) : null,
        bridge.lastError ? h('div', { className: 'jk-kv' },
          h('span', null, t('error')),
          h('span', { className: 'jk-error' }, bridge.lastError)) : null,
        h('div', { className: 'jk-actions' },
          h(Btn, {
            kind: 'primary',
            disabled: !controls.bridge || busy !== '' || running || external,
            onClick: () => run('start', () => post(BRIDGE, { action: 'start' })),
          }, busy === 'start' ? t('busy') : t('start')),
          h(Btn, {
            disabled: !controls.bridge || busy !== '' || !running,
            onClick: () => run('stop', () => post(BRIDGE, { action: 'stop' })),
          }, busy === 'stop' ? t('busy') : t('stop')),
          h(Btn, {
            disabled: !controls.bridge || busy !== '' || !controls.inProcess || !running,
            onClick: () => run('restart', () => post(BRIDGE, { action: 'restart' })),
          }, busy === 'restart' ? t('busy') : t('restart'))),
        h('p', { className: 'jk-note' }, controls.bridge ? t('managed') : t('unmanaged')),
        external ? h('p', { className: 'jk-note' }, t('external')) : null)

      const moodCard = h(Card, {
        title: t('moodTitle'),
        desc: t('moodHint'),
      },
        !mood.enabled
          ? h('p', { className: 'jk-note' }, t('moodDisabled'))
          : h(React.Fragment, null,
            h('div', { className: 'jk-mood-head' },
              h('b', null, `${moodIcon(mood.level)} ${t('mood' + capitalize(mood.level || 'normal'))}`),
              h('span', null, fill(t('moodValue'), { value: mood.value ?? 60 }))),
            h('div', { className: 'jk-mood-bar' },
              h('i', { style: { width: Math.max(4, Math.min(100, mood.value ?? 60)) + '%' } })),
            mood.reason ? h('p', { className: 'jk-note' }, fill(t('moodReason'), { reason: mood.reason })) : null,
            h('div', { className: 'jk-actions' },
              h(Btn, { small: true, disabled: moodBusy, onClick: () => changeMood('adjust', 10) }, '+ ' + t('moodUp')),
              h(Btn, { small: true, disabled: moodBusy, onClick: () => changeMood('adjust', -10) }, '− ' + t('moodDown')),
              h(Btn, { small: true, disabled: moodBusy, onClick: () => changeMood('reset') }, t('moodReset'))),
            (mood.history || []).length
              ? h('div', { className: 'jk-history' },
                h('div', { className: 'jk-field-label' }, t('moodHistory')),
                mood.history.slice(0, 5).map((entry, index) => h('div', { key: index, className: 'jk-history-row' },
                  h('time', null, clock(entry.at)),
                  h('span', { className: cx('delta', entry.to >= entry.from ? 'up' : 'down') },
                    `${entry.to >= entry.from ? '↑' : '↓'} ${entry.from} → ${entry.to}`),
                  h('span', { className: 'why' }, entry.reason || ''))))
              : null),
        moodError ? h('p', { className: 'jk-error' }, moodError) : null)

      const memoryCard = h(Card, { title: t('memoryTitle') },
        h('div', { className: 'jk-memory-line' },
          h(Btn, { disabled: memoryBusy, onClick: () => memoryInput.current?.click() },
            memoryBusy ? t('memoryImporting') : t('memoryImport')),
          h('input', {
            ref: memoryInput,
            type: 'file',
            accept: 'application/json,.json',
            style: { display: 'none' },
            disabled: memoryBusy,
            onChange: importMemory,
          }),
          h('p', { className: 'jk-note jk-code' }, t('memoryHint')),
          memoryNotice ? h('span', { className: 'jk-notice' }, memoryNotice) : null),
        memoryError ? h('p', { className: 'jk-error' }, memoryError) : null)

      const settingsCard = h(Card, {
        title: t('settings'),
        desc: t('settingsScope'),
        className: 'jk-span2',
      },
        h('div', { className: 'jk-form' },
          h(Field, { label: t('timezone'), hint: t('timezoneHint') },
            h('input', {
              className: 'jk-input',
              type: 'text',
              value: draft?.timezone ?? '',
              placeholder: 'Asia/Shanghai',
              onChange: (event) => setDraft({ ...draft, timezone: event.target.value }),
            })),
          h(Field, { label: t('language') },
            h('select', {
              className: 'jk-select',
              value: draft?.language ?? 'zh',
              onChange: (event) => setDraft({ ...draft, language: event.target.value }),
            },
            h('option', { value: 'zh' }, '中文'),
            h('option', { value: 'en' }, 'English'))),
          h(Field, { label: t('moodEnabled'), hint: t('moodEnabledHint') },
            h('div', { className: 'jk-switch-row' },
              h(Switch, {
                on: draft?.moodEnabled !== false,
                label: t('moodEnabled'),
                onChange: (value) => setDraft({ ...draft, moodEnabled: value }),
              }))),
          h(Field, { label: t('moodJudge'), hint: t('moodJudgeHint') },
            h('div', { className: 'jk-switch-row' },
              h(Switch, {
                on: draft?.moodJudge === true,
                label: t('moodJudge'),
                onChange: (value) => setDraft({ ...draft, moodJudge: value }),
              }))),
          h(Field, { label: t('errorsMode'), hint: t('errorsHint') },
            h('select', {
              className: 'jk-select',
              value: draft?.errorsMode ?? 'full',
              onChange: (event) => setDraft({ ...draft, errorsMode: event.target.value }),
            },
            h('option', { value: 'full' }, t('errorsFull')),
            h('option', { value: 'code' }, t('errorsCode')),
            h('option', { value: 'silent' }, t('errorsSilent')))),
          h(Field, { label: t('balanceAmount'), hint: t('balanceHint') },
            h('input', {
              className: 'jk-input',
              type: 'number',
              value: draft?.balanceAmount ?? 0,
              onChange: (event) => setDraft({ ...draft, balanceAmount: Number(event.target.value) }),
            })),
          h(Field, { label: t('balanceLow'), hint: t('balanceLowHint') },
            h('input', {
              className: 'jk-input',
              type: 'number',
              value: draft?.balanceLow ?? 5,
              onChange: (event) => setDraft({ ...draft, balanceLow: Number(event.target.value) }),
            })),
          h(Field, { label: t('balancePrice'), hint: t('balancePriceHint') },
            h('input', {
              className: 'jk-input',
              type: 'number',
              value: draft?.balancePrice ?? 0,
              onChange: (event) => setDraft({ ...draft, balancePrice: Number(event.target.value) }),
            })),
        h('div', { className: 'jk-actions' },
          h(Btn, {
            kind: 'primary',
            disabled: busy !== '' || !draft,
            onClick: () => run('save', () => post(SETTINGS, {
              global: {
                timezone: draft.timezone,
                language: draft.language,
                mood: { enabled: draft.moodEnabled, judge: draft.moodJudge },
                errors: { mode: draft.errorsMode ?? 'full' },
                balance: {
                  amount: draft.balanceAmount,
                  low: draft.balanceLow,
                  pricePerMillion: draft.balancePrice,
                },
              },
            })),
          }, busy === 'save' ? t('busy') : t('save')),
          h('span', { className: 'jk-note' }, `${t('process')}: ${config.timezone || 'system'} / ${config.language}`))))

      const personaOptions = Array.isArray(data.personas) ? data.personas : []
      const knownPersona = personaDraft?.id && personaOptions.some((item) => item.id === personaDraft.id)
      const personaCard = h(Card, {
        title: t('personaEditor'),
        className: 'jk-span2',
        right: h('div', { className: 'jk-actions' },
          h('span', { className: 'jk-badge' }, `${t('personaCurrent')}: ${currentPersona?.name || config.persona || '—'}`),
          h(Btn, {
            small: true,
            onClick: () => setPersonaOpen((open) => !open),
          }, personaOpen ? t('personaCollapse') : t('personaExpand'))),
      },
        h('p', { className: 'jk-desc' },
          currentPersona?.description || t('personaFormat')),
        personaOpen ? h(React.Fragment, null,
          h('div', { className: 'jk-form' },
            h(Field, { label: t('persona') },
              h('select', {
                className: 'jk-select',
                value: personaDraft?.id ?? '',
                onChange: (event) => {
                  if (!event.target.value) newPersona()
                  else openPersona(event.target.value)
                },
              },
              h('option', { value: '' }, t('personaNew')),
              ...personaOptions.map((persona) => h('option', { key: persona.id, value: persona.id }, persona.name || persona.id)),
              knownPersona || !personaDraft?.id
                ? null
                : h('option', { key: personaDraft.id, value: personaDraft.id }, personaDraft.name || personaDraft.id))),
            h(Field, { label: t('personaId') },
              h('input', {
                className: 'jk-input',
                type: 'text',
                value: personaDraft?.id ?? '',
                placeholder: 'jadekaninchen',
                disabled: !personaCreating || personaBusy !== '',
                onChange: (event) => setPersonaDraft({ ...personaDraft, id: event.target.value }),
              })),
            h(Field, { label: t('personaName') },
              h('input', {
                className: 'jk-input',
                type: 'text',
                value: personaDraft?.name ?? '',
                disabled: !personaDraft || personaBusy !== '',
                onChange: (event) => setPersonaDraft({ ...personaDraft, name: event.target.value }),
              })),
            h(Field, { label: t('personaDescription') },
              h('input', {
                className: 'jk-input',
                type: 'text',
                value: personaDraft?.description ?? '',
                disabled: !personaDraft || personaBusy !== '',
                onChange: (event) => setPersonaDraft({ ...personaDraft, description: event.target.value }),
              })),
            h(Field, { label: t('personaTags'), wide: true },
              h('input', {
                className: 'jk-input',
                type: 'text',
                value: personaDraft?.tags ?? '',
                placeholder: '标签1, 标签2',
                disabled: !personaDraft || personaBusy !== '',
                onChange: (event) => setPersonaDraft({ ...personaDraft, tags: event.target.value }),
              })),
            h(Field, { label: t('personaBody'), wide: true, hint: t('personaFormat') },
              h('textarea', {
                className: 'jk-textarea',
                value: personaDraft?.body ?? '',
                disabled: !personaDraft || personaBusy !== '',
                onChange: (event) => setPersonaDraft({ ...personaDraft, body: event.target.value }),
              }))),
          h('div', { className: 'jk-actions' },
            h(Btn, {
              kind: 'primary',
              disabled: personaBusy !== '' || !personaDraft,
              onClick: savePersona,
            }, personaBusy === 'save' ? t('busy') : t('personaSave')),
            h(Btn, {
              disabled: personaBusy !== '' || !personaDraft,
              onClick: () => setPersonaDraft({ ...personaDraft, body: BODY_TEMPLATE }),
            }, t('personaTemplate')),
            h(Btn, {
              disabled: personaBusy !== '' || !personaDraft?.id || personaDraft.id === config.persona,
              onClick: deletePersona,
            }, personaBusy === 'delete' ? t('busy') : t('personaDelete')),
            personaNotice ? h('span', { className: 'jk-notice' }, personaNotice) : null),
          personaError ? h('div', { className: 'jk-error' }, personaError) : null)
          : null)

      const items = conversations.length === 0
        ? [h('div', { key: 'empty', className: 'jk-empty' },
          h('div', { className: 'big' }, '💬'),
          h('div', null, t('empty')))]
        : conversations.map((item) => {
          const gate = item.gate || {}
          const open = editing === item.conversation
          const current = gateDraft[item.conversation] ?? {
            idleMinutes: gate.idleMinutes,
            maxPerHour: gate.maxPerHour,
            quietHours: gate.quietHours,
            enabled: gate.enabled,
          }
          return h('div', { key: item.conversation, className: 'jk-item' },
            h('div', { className: 'jk-item-head' },
              h('div', { className: 'jk-item-title' }, item.title || item.conversation),
              h('span', { className: cx('jk-badge', item.live ? 'ok' : '') }, item.live ? t('live') : t('cold')),
              item.unread > 0 ? h('span', { className: 'jk-badge' }, fill(t('unread'), { count: item.unread })) : null,
              item.dropped > 0 ? h('span', { className: 'jk-badge' }, fill(t('dropped'), { count: item.dropped })) : null,
              h('span', { className: 'jk-item-meta' }, `${t('lastActivity')} ${when(item.lastActivity)}`),
              h(Btn, {
                small: true,
                onClick: () => setEditing(open ? '' : item.conversation),
              }, open ? t('close') : t('edit'))),
            open ? h('div', { className: 'jk-gate' },
              h(Field, { label: t('idle') },
                h('input', {
                  className: 'jk-input',
                  type: 'number',
                  min: 1,
                  value: current.idleMinutes,
                  onChange: (event) => setGateDraft({
                    ...gateDraft,
                    [item.conversation]: { ...current, idleMinutes: event.target.value },
                  }),
                })),
              h(Field, { label: t('perHour') },
                h('input', {
                  className: 'jk-input',
                  type: 'number',
                  min: 1,
                  value: current.maxPerHour,
                  onChange: (event) => setGateDraft({
                    ...gateDraft,
                    [item.conversation]: { ...current, maxPerHour: event.target.value },
                  }),
                })),
              h(Field, { label: t('quiet') },
                h('input', {
                  className: 'jk-input',
                  type: 'text',
                  value: current.quietHours ?? '',
                  placeholder: '23:00-08:00',
                  onChange: (event) => setGateDraft({
                    ...gateDraft,
                    [item.conversation]: { ...current, quietHours: event.target.value },
                  }),
                })),
              h('div', { className: 'jk-gate-actions' },
                h(Field, { label: t('gate') },
                  h('div', { className: 'jk-switch-row' },
                    h(Switch, {
                      on: current.enabled !== false,
                      label: t('gate'),
                      onChange: (value) => setGateDraft({
                        ...gateDraft,
                        [item.conversation]: { ...current, enabled: value },
                      }),
                    }))),
                h(Btn, {
                  kind: 'primary',
                  disabled: busy !== '',
                  onClick: () => run('gate', () => post(SETTINGS, {
                    gate: { conversation: item.conversation, ...current },
                  }).then((result) => {
                    setEditing('')
                    return result
                  })),
                }, busy === 'gate' ? t('busy') : t('save')),
                h(Btn, {
                  disabled: busy !== '',
                  onClick: () => run('gate', () => post(SETTINGS, {
                    gate: { conversation: item.conversation },
                  }).then((result) => {
                    setEditing('')
                    return result
                  })),
                }, t('reset')),
                h('span', { className: 'jk-note' }, fill(t('gateSummary'), {
                  idle: gate.idleMinutes ?? '—',
                  max: gate.maxPerHour ?? '—',
                  quiet: gate.quietHours || '—',
                })))) : null,
            !open && gate.enabled !== false
              ? h('div', { className: 'jk-item-meta' }, fill(t('gateSummary'), {
                idle: gate.idleMinutes ?? '—',
                max: gate.maxPerHour ?? '—',
                quiet: gate.quietHours || '—',
              }))
              : null)
        })

      const conversationsCard = h(Card, {
        title: t('conversations'),
        className: 'jk-span2',
        right: h('span', { className: 'jk-badge' }, conversations.length),
      }, h('div', { className: 'jk-list' }, items))

      return h('div', { className: 'jk-root' },
        h('div', { className: 'jk-wrap' },
          header,
          error ? h('div', { className: 'jk-error' }, error) : null,
          notice ? h('div', { className: 'jk-notice' }, notice) : null,
          onboarding,
          accountsCard,
          stats,
          chatCard,
          memoryCard,
          h('div', { className: 'jk-grid' },
            bridgeCard,
            moodCard,
            logCard,
            settingsCard,
            personaCard,
            conversationsCard)))
    }

    function capitalize(value) {
      const text = String(value ?? '')
      return text ? text[0].toUpperCase() + text.slice(1) : ''
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'en', DICTS.en), 'jadekaninchen: en dictionary')
        ctx.effect(() => ctx.locale.register(NS, 'zh', DICTS.zh), 'jadekaninchen: zh dictionary')
        const t = ctx.locale.bind(NS)
        boundT = t

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 5,
          label: () => t('panel'),
          locale: NS,
        }, Icon))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, PanelPage))
      },
    }
  },
})
