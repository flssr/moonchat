# Jadekaninchen 桌面壳（Rust/Rune）

Rune 桌面壳（`apps/jadekaninchen/apps/desktop/src/**/*.rs`）按顶层模块划分层，`node .github/scripts/check-rust-layers.mjs` 静态强制层间方向；门禁机制、CI 位置与其余跨端护栏见 [测试与验证](../backend/testing.md)。客户端行为事实（托盘本地化、账户数据轮询错误状态、关窗/崩溃恢复/单实例测试覆盖）见本页后三节。

## 允许方向表

规则表冻结为 2026-12-22 实测生产图（经逐边架构论证收紧：`views→prefs` 已改经 `actions` 持久化，`demo` 从组合根降为受限层），每条边严格下降，表本身无环；`guardrails.test.mjs` 的冻结断言防止静默放宽：

| 层 | 允许依赖 |
| --- | --- |
| `model` / `i18n` / `theme` | 无（叶子层） |
| `format` | `i18n` |
| `shell` | `model` |
| `ui` | `theme` |
| `logic` | `model`、`format`、`i18n` |
| `prefs` | `shell` |
| `forms` | `model`、`logic`、`i18n` |
| `state` | `forms`、`model`、`prefs`、`shell`、`format`、`i18n` |
| `demo` | `forms`、`i18n`、`model`、`state` |
| `actions` | `state`、`forms`、`logic`、`model`、`prefs`、`shell`、`format`、`i18n` |
| `views` | `actions`、`state`、`ui`、`theme`、`logic`、`forms`、`model`、`format`、`i18n` |
| `lib` / `main` / `app` | 组合根，可依赖任意已分类层 |

`demo` 是 15 个 headless 场景的夹具数据，不是接线根：只有 `app.rs`（注册场景）与专用测试文件可以引用它，它自身只允许操作 `State` 与领域数据；给它组合根特权属于无谓放宽，已收回。

## 专用测试文件

按仓库惯例命名（`*_tests.rs`、`tests.rs`、`tests/` 目录）且确实经 `#[cfg(test)]` 挂载（`#[path]` 或同名 `mod` 声明，含 `tests/` 目录位置兜底）的文件，在所属层允许集之外额外允许 `demo`（场景夹具）与 `shell`（home 目录与 test-support 助手）。生产文件同名不挂载不获得豁免；`views→demo`、`views→shell` 在生产 `views/*` 中仍会报错。

## 违规与环

未分类的顶层模块（无论是否被引用）、越权方向边与任何依赖环都以退出码 `1` 报出 `file:line`、from → to、所违反的允许集与一行修复提示。环检测在全部边集（含测试文件边与组合根边）上独立于允许方向表运行：即使环上每条边各自被允许（如 `demo→state` 加测试夹具 `state→demo`），仍报完整环路径。测试文件边因此计入 `--print` 矩阵与环图（当前 `views→demo: 10` 全部来自 `views/v1_tests.rs`）：未来任何与测试夹具回边闭合成环的生产边都会被如实报环，属有意行为。

`#[path = "…"] mod …;` 挂载的文件按声明方所在层归因（跨层挂载不能借文件位置洗白边）；crate 与源码根由 Cargo 工作区清单推导，清单缺失、成员缺 `Cargo.toml` 或成员无可发现源码根时大声失败，绝不回退到硬编码目录。

## 应用图标

`apps/desktop/assets/icon.ico` 是唯一图标来源，更换图标只需替换该文件（须含 PNG 压缩的 32px 与 256px 图像）。`apps/desktop/build.rs` 将全部尺寸写入 exe 图标资源（id `1`，仅 MSVC 目标），窗口与任务栏使用同一资源；托盘使用其中的 32px 图像。`smoke-package.mjs` 校验打包后的 exe 含有该图标。

## 托盘菜单本地化

托盘两项菜单文案经四语言字典键 `trayOpen`/`trayQuit` 解析（`i18n::tray_labels`），`app.rs` 无硬编码文案；菜单由 `state::tray_menu(locale)` 构建，动作 id（`open-main`/`quit`）与事件处理保持稳定。安装在 on ready 时机、首个状态更新入队之前，此时无法同步读取 `State`（Rune `AppHandle::update` 是排队闭包），故经 `state::startup_locale()` 取语言：持久化用户选择优先、否则跟随系统语言，与 `State::new` 的水合同用同一函数防止两处漂移。`Tray` 句柄存放于 `State.tray`（不再有进程级静态槽位），运行期语言写入统一走 `State::apply_locale` 唯一入口：更新 `locale` 后立即 `Tray::set_menu` 重建已安装菜单（Rune 文档允许任意线程调用），设置页切换语言、跟随 daemon 配置语言（`apply_core_result`）与语言保存失败回滚（`update_config_language_with_previous`）三条路径均即时生效。headless 不安装托盘，重标即空操作；`i18n` 内联测试钉死四语言字典各自定义两个 tray 键且解析结果与期望译文完全一致（缺失键沿用既有 `t()` 回退：先英文后键名）。

## 关窗 / 崩溃恢复 / 单实例测试事实

关窗到托盘、崩溃恢复、自动启动与关停清理的活实现全在 `actions/daemon.rs`（`shell/lifecycle.rs` 的并行双胞胎 API 已删除，该文件只剩标记路径助手与自动启动平台判定），headless 测试挂载于三处：`actions/daemon_tests.rs`（关窗决策矩阵、`background-close-confirmed` 标记的写入位置与 `format_iso_utc` 定宽格式三重钉死、存在性-only 语义——内容从不解析且无过期、生产无标记清理路径、崩溃恢复视图与 crash log 落盘一致性、双守卫、自动启动平台判定、两个关停钩子）、`app_tests.rs`（组合根：`APP_ID` 单实例身份与 `on_close_request`/`on_reopen`/`on_quit_request` 钩子路由）、`views/v1_tests.rs`（关窗确认对话框接线：最小化真实写盘、退出经 headless `Runtime.shell_request==Some(Shell::Quit)` 可观察）。复钉的三处常量：`BACKGROUND_CLOSE_MARKER_FILE`、`app.rs` 的 `APP_ID`、`format_clock_time` 非零数位补零（`format.rs` 内联测试直接断言）。全部测试以唯一 temp dir + 从未启动的 `DaemonHandle` 定位 home 目录（`data_dir()` 是这些流程的唯一 home 来源），不用进程级 env；`shell::test_support` 为 `pub(crate)`（`cfg(test)` 下才编译）供跨层测试文件复用。明确不覆盖（真实 OS 副作用，非缺口遗漏）：`boot_daemon` 与 `recovery_retry` 完整路径（真实 spawn）、`recovery_open_log` 的 `rune::open_path` 成功路径、`rune::single_instance` 认领与第二实例进程交接（属 pin 死的 rune 依赖，机器级实例锁不可在测试进程安全认领）。

## 账号切换与添加账号

- 左栏点击账号等于「打开该账号的编辑页」：任何视图下都会切到概览视图的账号详情，点当前已选中的账号同样生效（`actions::request_account_detail`）。顶栏账号下拉与命令面板只切换账号，停留在当前视图（`request_select_account`）。
- 「添加账号」是覆盖在当前视图上的对话框（`State.quick_add_open`，`views/onboarding.rs` 的 `quick_add_dialog`），不改变底下的视图，因此打开时不触发未保存拦截。只有还没有任何账号时才显示整页三步引导。已填写内容时关闭会先确认，关闭后立即清空表单（含密钥）；提交中不可关闭。创建成功后切到新账号概览；若底下页面有未保存修改，则保留原页面，只弹出提示。
- 离开有未保存修改的页面统一用对话框确认（`leave-confirm-modal`），不再用页面顶部的内联条。该对话框或添加账号对话框打开时，全局导航快捷键不生效。
- Jadekaninchen 按 **Harness 厂牌**组织本地 AI 运行时（内置 5 大厂牌：`opencode`、`dsh`、`codex`、`claude`、`antigravity`，另提供 `custom` 自定义 ACP 兜底；已移除旧 `*-acp` ID 历史包袱）。其中 `codex` 通过原生 `codex app-server` JSON-RPC 驱动（零第三方 `codex-acp` 适配器依赖）；`claude`（界面名 Claude Agent）直接以流式 JSON 驱动用户本机安装的、未经修改的 `claude -p`，不开放任何内置工具，界面引导使用 Anthropic API Key 或 Claude Console 登录，不提供 claude.ai 订阅登录入口；其余内置与自定义厂牌通过内部共享的 ACP 传输层及各自方言钩子运行（DSH JSON 元组模型 ID 双向映射与临时 patch 隔离、Antigravity 自动注入 `AGY_CLI_DISABLE_AUTO_UPDATE=true` 与模型家族/Effort 折叠、OpenCode CLI/会话混合模型发现）。
- 命令与环境探测由 `HarnessRegistry` 统一提供：先查 `PATH`，未命中则尽力探测各厂牌常见本机安装目录与 Windows 开始菜单 `.lnk`（仅接受本机盘符目标，拒绝 UNC/设备路径），结合 `--version` 与凭据只读检查输出探测状态（`not_installed | needs_auth | unverified | outdated | error`）与结构化 `remediation`；静态 probe 永不返回 `ready`。真实连接测试 `POST /api/harnesses/:id/test` 通过既有 ACP/Codex/Claude 通道完成协议握手/初始化/模型列表校验（不发 `session/prompt`、不调用模型、不消耗对话 token），草稿与保存路径统一经 `normalizeProfile` 后按规范化配置指纹（sha256，不保存 env 或密钥明文）持久化到 `$JADEKANINCHEN_HOME/harness-verifications.json`（0600 权限，按 `profileId` 保留最近 4 个指纹槽位，草稿测试不覆盖已保存配置的验证记录；失败错误只保留 `category/code/brand/title/suggestion/remediation` 白名单，`raw` 不落盘，HTTP 即时响应中的 `raw` 也会脱敏）。daemon 重启仍生效，模型/命令/参数/env/passEnv/brandOptions/cwd/超时变化导致指纹不匹配时自动失效，实测后清 15s probe 缓存。`GET /api/harnesses` 与 `POST /api/harnesses/probe` 在静态基线报告上叠加匹配的验证记录，输出 7 态可用性（`ready` 仅代表已验证握手通过，另有 `unverified | failed | needs_auth | not_installed | outdated | error`）与 `verification` 字段（`status`/`checkedAt`/`verifiedAt`/`latencyMs`/`resolvedModel`/失败时本地化 `error`）；匹配通过的 `passed` 记录可覆盖静态误报的 `needs_auth`，仅保留 `not_installed/outdated/error` 静态终态。删除或重置 preset 清理该预设全部验证记录。Daemon 控制面暴露 `GET /api/harnesses`、`POST /api/harnesses/probe`、`POST /api/harnesses/:id/models`、`POST /api/harnesses/:id/test` 与 `POST /api/harnesses/:id/reset`；模型发现与连接测试在桌面端采用独立 30s 超时。握手通过不代表上游 Key 未过期/有额度，最终以首次真实回复为验收。
- 全局配置 `defaultPresetId` 默认值为 `opencode`，可在「设置 → 常规」或「引擎」工作台修改；首次启动三步引导第 2 步自动扫描本机厂牌，按「已验证握手通过」与「需要配置 / 未安装 / 未验证握手 / 握手失败」分段呈现，智能预选顺序为已验证 → 未验证 → `needs_auth`/`outdated` → `opencode` / 配置默认 / 首个。进入步骤 2 或切换预设/模型时（含已验证预设切换到不同模型）会对当前未验证的 preset+model 自动发起一次有界真实握手测试（`auto_test_key` 防止循环）；`test_result` 以 `{preset}|{trim(model)}` 绑定当前选择，异步结果仅在请求时的预设与模型仍匹配当前选择且未被更新快照/测试代次淘汰时回写，旧请求不得覆写更新的 probe 状态；`maybe_smart_select_onboarding` 改选预设时清空模型与测试状态。步骤 1 校验 `account_key` 必须以 `mc_agent_` 开头且无空白；步骤 3 显示握手状态行，所选引擎未通过真实握手验证或未就绪时显示警告并需二次确认方可创建。旧 daemon 返回的无 `verification` 静态 `ready` 在桌面端安全降级为未验证。
- 侧栏第 4 项（快捷键 `4`）升级为双栏 **引擎（Harnesses）** 工作台（`views/presets.rs` + `views/harness_panel.rs` + `views/harness_sections.rs` + `views/harness_advanced.rs`）：左栏区分「内置厂牌」与「自定义配置」（内置厂牌禁止删除、支持「恢复默认」与「复制配置」），右栏按厂牌动态呈现环境与连接状态、动态模型列表与按能力显示的 Effort 推理强度分段条、厂牌专属选项（OpenCode Provider Key 透传芯片、DSH Profile/`DSH_HOME`、Codex 原生状态/`CODEX_HOME`、Antigravity 登录与防自更新说明）及默认折叠的高级 CLI 参数。`POST /api/presets` / `POST /api/harnesses/profiles` 保存后自动热重载所有绑定该配置且处于运行中的账号，并返回 `reloadedAccounts` 与 `reloadFailedAccounts`；未就绪厂牌无论是否存在 `installCommand` 一律展示修复横幅、官方文档外链与内联「重新检测」按钮。
- 概览页顶部展示可点击的 **Harness 厂牌健康芯片**（`[厂牌图标] 名称 · 模型 · 状态圆点`，直达引擎工作台，移除旧静态 `ACP` 芯片）；冷启动或崩溃重试处于 `DaemonPhase::Starting` 且无 `api_error` 时展示中性居中加载态，不闪现红色不可达报错页。账号详情页切换运行中账号的 `presetId` 时，Daemon `PUT /api/accounts/:id` 自动热切换底层 Runtime 并重置活跃会话（保持 MondChat 连接不断线、历史与记忆完整保留），失败则原子回滚并由界面给出明确热切换反馈。账号 `lastError` 在传输恢复 `LIVE`（连接/鉴权/429 类）或任意对话回合成功后自动清除；顶部 `error-banner` 遇到引擎类错误时主 CTA 切换为直达引擎页。统一 `logic/engine_status.rs` 将引擎派生为 Verified / Unverified / NotReady / Failed：Verified 仅由当前配置指纹的 `harness_probe_verified`（`availability=="ready"` 且 `verification.status=="passed"`）产生，历史 `first_reply_at` 或 `outbound_sent` 绝不再把未验证/故障引擎升级为 Verified，当前回合失败也不会被历史回复吞掉；当 MondChat 已连接（READY/SYNCING/LIVE）但引擎非 Verified 时，顶栏显示警告胶囊、概览显示警告横幅与「测试连接 / 前往引擎页 / 修复命令」入口、连接卡片与详情抽屉显示警告徽章与持久化握手失败原因、健康芯片非全绿（`not_installed` 亦为警告色）。激活清单（`logic/onboarding.rs`）包含密钥、AI 引擎已验证、连接与首次 AI 真实回复四项：Harness 项只认 Verified，无 probe 为 Pending；首回以非主动真实出站 `reply_outbound_sent > 0`（首段发送成功即持久化）或 `accounts/<id>/activation.json.firstReplyAt` 为完成，主动消息的 `outbound_sent` 不计入；按 `FirstReplyStage` 展示等待 → 已收到/引擎处理中（带 spinner，进行中优先于历史静默）→ 成功（含时间）/静默或失败原因与一键重测引擎、查看日志、前往引擎页，零入站且仅引擎 Failed 时保持等待而不误报首次回复失败；`inboundAccepted` 仅统计通过回声/回放/群聊门控/AI 互聊护栏后进入回复队列的入站，`pendingInbound`/`turnsInFlight` 动态计算；成功回合仅在 `sentCount > 0` 时清除 turn 类错误，静默成功不清除。首启向导所选引擎未通过真实握手验证或未就绪时须经二次确认方可提交，QuickAdd 第 2 步「返回检查引擎」会滚动聚焦到快速检查卡，首账号创建若带 `startError` 则暂缓弹出 8 页导览。连接抽屉与激活清单识别带 `brand` 和 `remediation` 的 `HumanError`，直接提供修复命令一键复制、文档外链与跳转引擎页入口；`/api/status` 透出 `lastErrorSource`、`firstReplyAt`、`firstReplyConversationKey`、`firstReplyViaTool`，统计含 `replyOutboundSent`。全应用所有可滚动主内容区、弹窗（`ui::form_modal`）与抽屉（`ui::drawer`）统一包裹 `ui::scroll_bar_y` 可见滚动条；`/api/accounts/:id/conversations` 尽力从好友/群列表缓存附带 `displayName`，概览页最近活跃会话同步展示 `in_flight`（「思考中」）徽章。

## 新手引导

第一个账号创建成功并出现在列表后，自动出现 8 页引导（`actions/guide.rs`、`views/guide.rs`）：依次点亮左栏的概览、会话、人格、引擎、设置与日志，内容区同步切到对应页面。它接在三步账号向导之后，不替代向导，也不替代激活清单。

- 进度标记是 `ui-state.json` 的 `jadekaninchen.guide`：`pending` 表示没看完，重启后从第一页再出现；`done` 表示看完或跳过，删光账号重新添加也不再自动出现。已有账号的用户升级后不会看到它。
- 「设置 → 桌面 → 新手引导」可以重新打开；设置有未保存修改时先走统一的离开确认。
- 引导打开时全局导航快捷键不生效；`Esc` 跳过，左右方向键翻页。

## 人格独立模块与侧边栏入口

- 人格（`ViewKey::Persona`）从账号详情页抽离为独立侧边栏模块，导航顺序为概览（`1`）、会话（`2`）、人格（`3`）、引擎（`4`）、设置（`5`/`,`）；账号详情页仅保留基础、策略与凭据三段，`DetailAnchor::Persona` 已移除。
- 人格页采用两层结构：外层（`views/persona.rs`）为横向栅栏式立绘卡片（`scroll_x()` + `scroll_mouse_drag(true)` + `scroll_x_wheel(true)` + `scroll_edge_fade(20.0)` 支持鼠标拖拽与滚轮横向浏览；卡片底部 `pin(Some(0.0), None, Some(0.0), Some(0.0))` 叠放渐隐渐变与克制中等字重人格名；非批量模式下右键卡片弹出「使用 / 删除」上下文菜单，选中「使用」调用 `PUT /api/accounts/:id` 即时切换当前人格——默认仅重置活跃会话上下文，不自动向好友或群聊群发问候，除非显式传入 `announceSwitch: true`；选中「删除」经内联确认删除非默认且非激活人格；顶部工具栏提供「批量删除」入口，进入多选模式后可勾选非默认且非当前激活的人格并通过内联确认批量删除，普通模式下点击卡片进入内层，末尾附 `+ 新建人格` 虚线卡）；内层（`views/persona_detail.rs`）为双栏详情（左栏竖版封面预览与本地 PNG/JPG/WebP 上传入口，右栏 Markdown 编辑表单，非激活人格顶部提供「设为当前人格」按钮，点击「填入模板」在正文非空时先经内联确认，`textarea_control` 使用 `rune::auto_grow` 内部滚动）。两层页面都可纵向滚动；页面、横向卡片栏与人格正文框在内容溢出时始终显示可拖动的滚动条（`ui::scroll_bar_x` / `ui::scroll_bar_y`，基于 `rune-kit-core`）。
- 内置 5 张预设立绘与人设（`claude`、`gpt`、`gemini`、`deepseek`、`default`/玉兔）随 `@jadekaninchen/companion` 的 `personas/presets/` 打包；`ensurePresetPersonas` 通过 `.presets-seeded` 标记每账号只播种一次（删除后不复活）。封面经 daemon `GET/PUT/DELETE /api/accounts/:id/personas/:personaId/cover` 读写，客户端按 `coverRev` 增量拉取并由 `rune::ImageCache` 异步解码缓存（启用 `jpeg`/`webp` 特性）。
- 表单状态挂在顶层 `State.persona_form`（`forms/persona.rs`），动作与封面同步逻辑独立在 `actions/api_persona.rs`。切换视图、切换账号、打开账号编辑页或从详情返回卡片列表时，若存在未保存改动，统一弹出 `leave-confirm-modal` 确认；详情态按 `Cmd/Ctrl+S` 触发保存。概览页顶部 `overview-chip-persona` 点击可直达人格页。

## ACP 新会话上下文补全与召回时间

`AcpSessionClient` 只在新建 ACP 会话的首个 `session/prompt` 附带 `TurnContext.recentRawLines`（最近 12 条原始消息，排除当前批次，格式 `[<senderId|me>] text`，按从旧到新排列，并经 `<recent_history data-only="true">` 围栏、单行化与字符预算裁剪）作为只读旧上下文；同一 ACP 会话的后续回合不重复注入。回合失败/进程重建/切人格重置后的新会话因此仍能看到上一批未成功回复的消息，失败回合本身仍严格不重试。`mondchat_recall` 的 raw 兜底片段带完整 ISO 时间、`conv_seq` 与 peer/me 标记（缺失时间或序号时优雅降级省略对应字段），避免同日更早消息被误判为上一句。

## ACP 回合收尾与单回合上限

提示词要求 Agent 每轮以 `<silence/>` 收尾，发完回复或决定不回复都一样；该标记不会进入聊天，也不算未发出的正文。每回合最多 3 次 `mondchat_send`、1 次 `mondchat_summarize`、20 次工具调用（`packages/runtime-acp/src/turn-end.ts`，由窄 MCP 桥接层计数），被动回复与主动消息共用；超出的调用被拒绝，回合经 `session/cancel` 正常结束，账号保持在线。细则见 [安全说明](../../../apps/jadekaninchen/docs/security.md)。

`AGENTS.md` 与每条提示词都写明账号自己的聊天显示名，并说明来信者是另一个人；人格内容不因此改动。

## 全局 ACP 后台记忆摘要与手动触发

- 玉兔所有 LLM 用途统一走 ACP/Codex/Claude 通道：`@jadekaninchen/runtime-acp` 的 `BackgroundLlmCoordinator` 为每个 `(accountId)` 动态解析最新 Harness Profile，默认全局并发 2、单账号并发 1、手动任务优先，daemon `stop()` 立即中止在途子进程树。
- ACP 厂牌（`opencode`/`dsh`/`antigravity`/`custom`）后台调用复用各自方言钩子（`OPENCODE_CLIENT=acp`、DSH 临时 `--patch` 与清环境、`AGY_CLI_DISABLE_AUTO_UPDATE=true`），在独立临时目录运行一次性会话：`session/new` `mcpServers: []`、关闭 `fs`/`terminal`、拒绝全部权限请求、仅采集 `agent_message_chunk` 正式回复；`codex` 走原生 `codex app-server` 临时只读线程，无 MCP、拒绝全部审批；`claude` 走一次性 `claude -p` 进程，不挂载 MCP、无内置工具。默认 30s 握手 / 45s 空闲 / 90s 总时长，握手阶段超时或中止立即拒绝待决请求并杀进程树，prompt 阶段先取消再宽限后清理，临时目录与 `AGENTS.md` 准备纳入同一清理路径。
- 前台回合空闲超时 45s 在窄 MCP 有在途工具调用（如最长 90s 的后台 `mondchat_summarize`）期间暂停，工具归零后重新计时；180s 总时限始终兜底。
- 后台记忆压缩失败原子化：`failed_*`/`skipped_*` 不写 `summary.md`/`MEMORY.md`/`topics`/`archive`、不推进 `throughSeq`、不写提醒或心情；自动触发遇 `failed_unavailable`/`failed_llm`/`failed_parse` 按 `5m → 15m → 30m → 60m` 退避，`failed_budget` 不退避；`force` 跳过退避并可覆盖最新 12 条原话，日志记录每次压缩结果，`isBacklog` 回放不自动触发压缩，批次包含任意 backlog 消息时抑制心情/提醒写入（仍可写摘要/事实并推进 `throughSeq`）。`heuristicExtract` 已彻底删除。
- 手动触发：窄 MCP 工具 `mondchat_summarize`（需用户要求生成/触发摘要时必须调用并落盘后再经 `mondchat_send` 回复）与控制面 `POST /api/accounts/:id/memory/:convKey/summarize`（`200` / `404` / `429` / `502`），全部 memory 路由先校验账号存在。
- 长会话动态记忆：存活的 ACP/Codex 会话在持久化记忆文件状态哈希（`summary.md` + 完整 `MEMORY.md` + topics）或心情离散字段（`level`/`toneTag`/`reason`，不含衰减数值）变化时于当轮 `buildTurnPromptText` 附带 `<memory_refresh data-only="true">` 增量块；未变化不重复注入，重启会话后回到 `AGENTS.md` 全量注入。

## AI 互聊与防失控护栏

- 真自回声过滤：仅 `senderId === selfId` 计入 `inboundFilteredEcho`。同机受管 AI 账号（`ownPlatformAccountIds` 语义升级为本机在线受管 AI 平台 ID 集合，停止账号且无其他在线账号占用时清理）之间允许私聊与群聊互聊，消息照常写入 L0 raw 与记忆。
- 跨机 AI 识别与三态分类：`RoomMemberItem.type`（`human`/`agent`，大小写归一化）经 `BizRestClient.getRoomMembers` 透传；`ConversationPeopleDirectory` 按群缓存 `{ displayName, type }`（10 分钟 TTL）并以房间级 in-flight 表去重并发拉取。入站房间消息在判定前先做 1 秒上限的轻量预热：超时只结束当前等待方，不写失败缓存也不丢弃后台请求，后台成功返回会正常回填缓存与 `knownAgentIds`；仅真实异常才进入 60 秒失败退避，且保留已有旧 `members` 与 `loaded` 状态。若缓存已加载但发送者不在成员表中（新入群成员），在每个房间 60 秒冷却窗口外触发一次有界单飞刷新（同样超时不污染缓存、后台回填），刷新未命中/失败/超时归入未知。房间发送者严格分为三态：已知 AI（同机 `ownAccountIds`、房间内 `type === "agent"` 成员、曾由群成员接口识别过的跨机账号）、已确认真人（成员表已加载且明确列出该发送者且 `type !== "agent"`）、未知成员（成员未加载、发送者缺席或刷新未命中）。仅已确认真人会执行 `aiToAiGuard.resetConversation` 并清零 `GroupGate` 熔断连击；未知成员绝不清零 guard 连击/冷却或熔断连击。已知 AI 进入提示词 `, AI` 与 `Other AIs here` 标注；已知跨机 AI 的 DM 与群聊同构，受 `aiChatEnabled` 与 `AiToAiGuard` 约束并复用已缓存显示名。诚实边界：从未共群的陌生跨机 AI 纯 DM 因后端好友/资料接口暂无 `type` 字段无法识别为 AI。
- 手动接管检测：协调器以 `OwnSentRing` 维护最近 64 条本进程发出的 `messageId`/`clientMessageId`（发送失败会回收预记录的 `clientMessageId`）；仅收到不在环内的非 backlog 自身私聊消息视为人类手动接管，立即重置该会话 AI-to-AI 连续计数与冷却并保留当日已用轮次，群聊自身消息不触发重置或噪音日志。
- `AiToAiGuard`（纯状态零定时器）：私聊与群聊共用，默认连续回复 8 次后休息 10 分钟、单会话每天最多 60 次，peer AI 消息入队防抖至少 5 秒（含回合进行中入队后的补调度）。开关、连续次数、休息时长与每日上限由账号的 `groupPolicy.aiChat*` 保存，在「账号详情 → AI 互聊」设置；`PUT /api/accounts/:id` 修改 `groupPolicy` 且账号运行中时由 `AccountUpdateController` → `AccountManager` 立即热更新 `GroupGate` 与 `AiToAiGuard`（保留已有连击/日配额/冷却，构造期可选 `aiToAiPolicy` 测试覆盖仍优先），桌面端仅改 `groupPolicy` 不再提示重启；群里有已确认真人发言即清零连续次数。排队中的已知 peer 消息在 DM 与群聊 drain 时都会二次校验 `AiToAiGuard.evaluate`，被热关闭或新上限拦截时不进入 runtime 也不计数，同时累加 `inboundFilteredAiToAiGuard` 并记日志，群聊中转入 `overhear` 作为上下文。入站或 drain 被拦截时仍落盘 raw，并透传标记延后主动静默搭话。
- `aiChatEnabled` 关闭或 AI 互聊剩余次数为 0 时：`triggerProactiveTurn` 对已知 AI 私聊及成员已知且除自己外全为 AI 的群聊返回 `skippedSuppressed: true`，daemon 主动 tick 直接跳过，不调用 `recordProactiveAttempt`（不增加 `silentStreak`/退避，也不误标 reminder 已触发）；对人类私聊与含人类群聊的主动搭话仍按用户设置执行。混合「人类 + peer AI」批次回复后同时计入 `AiToAiGuard.recordReply` 与群聊 `GroupGate.recordBotReply`，纯 peer AI 群回复只计入 `AiToAiGuard`。
- 群聊 `GroupGate` 对三态分别处理：仅已知 AI 在只提到名字而没写 `@` 时授予 `allowed_named_by_peer_ai`（名字匹配不区分大小写并要求前后有空白/标点/括号/引号等边界，中文允许常见称呼后缀，避免 `小玉` 命中 `小玉米`、`AI` 命中 `said`/`again`/`email`、`Bunny` 命中 `BunnyRabbit`，同时接受显示名与提示词清洗后的名字；`@` 匹配同样带边界并支持显示名与账号 ID）。已确认真人与未知成员都必须显式 `@` 或引用回复才能触发；`aiChatEnabled=false` 时未知成员绝不被 `AiToAiGuard` 的 `disabled` 误拦（已知 AI 仍被拦），未知成员不标 `fromPeerAgent`、不扣 `AiToAiGuard` 配额、不跳过 stagger，其回复计入 `GroupGate.recordBotReply` 熔断轮次；因为未知成员绝不清零熔断连击，即使其实际是外部 AI，最多连续 3 轮也会被 `GroupGate` 5 分钟熔断兜底，而后台刷新拉到 `type="agent"` 后会立即转入已知 AI 的 `AiToAiGuard` 管控。对已知 peer AI 的回复不计入熔断，由 `AiToAiGuard` 限制；已知 peer AI、已确认真人与未知发送者的消息均按各自三态处理且未知/peer 绝不清零熔断计数，熔断期间同样保持静默。
- 群聊提示词写明发言者名字、群里有哪些 AI（同机与已知跨机）、可通过 `@对方名字 ` 或 `mondchat_send` 的 `reply_to_message_id` 引用对方消息 `msgId` 来触发、还剩几次回复，并附上轮到它之前没有点名它的群消息（最多 10 条）；`aiTurnsLeft <= 0` 暂停态下 `AGENTS.md` 的 `## Group Chat` 不再注入“触发其他 AI”的引导句。提示词与 `GroupGate` 共用 core 导出的 `cleanDisplayName`。成员名单取自 `getRoomMembers`，缓存 10 分钟，失败时退回账号 ID。真人一句话同时 `@` 几个 AI 时按有边界的 `@显示名`/`@清洗名`/`@账号ID`（不区分大小写）先后错开 8 秒回复，排序合并同机 `siblings` 与当前房间缓存中的 `type === "agent"` 跨机 AI 并按 `accountId` 去重；较晚的 stagger 截止时刻不会被早到的 peer 消息缩短。

## 会话记忆工作台自动刷新

`sync_workbench`（`actions/api_core.rs`）在已加载会话且没有未保存编辑时，会经 `refresh_memory_files_if_clean`（`actions/api_memory.rs`）随账户轮询拉取最新记忆文件：`memoryMd` / `summaryMd` 变化时更新对应编辑器、基线与文件快照，不重置当前页签、话题展开状态或召回内容，仅 `rawCount`、`topics`、`archiveMd` 等非编辑器字段变化时只更新快照；用户正在编辑（dirty）、加载或保存时跳过，后台刷新失败静默等待下一轮。手动加载与保存会递增 `load_seq` 使在途刷新失效，慢响应不会覆盖刚保存或刚加载的内容。

## 账户数据轮询错误状态

固定 2s tick 的账户数据轮询（会话/记忆/人格/主动配置/成本/心情六端点）失败时，首个错误文本写入 `State.account_data_error`、下次成功即清空，核心状态健康也不再静默展示陈旧账户数据。写入点 `apply_account_data_error`（`actions/api_core.rs`）只在转入错误态或错误文本变化时发一条 `toast_error`（键 `accountDataErrorToast`，`{error}` 占位，带「查看日志」动作）；同一文本随后续 tick 重复送达不再通知，无计数器与状态增长，轮询契约（固定 2s tick、`stop` 标志、守护进程意外退出即 break、无重试退避）不变。陈旧守卫沿用 `apply_account_result` 入口既有的 `active_account_id() != account_id` 判定：登出、切号或会话替换后迟到的结果整体丢弃；`reset_account_scoped_state` 同步清除该字段。界面呈现为「连接详情」抽屉账户主体内的独立警告框（`connection-account-data-error`，复用 `error_box`，标题键 `accountDataErrorTitle`），与平台连接错误区并存，连接健康而数据通道降级时两者同时可见。旧的 `s.status.is_none()` 门槛分支已删除：账户轮询仅在核心轮询成功并设置 `poll_shared.account_id` 后才会发起，该分支在生产路径不可达，实际效果只是吞错。

## 开发期热重载配置

- `apps/jadekaninchen/Cargo.toml` 定义 `[profile.rune-hot]`（`inherits = "dev"`、`debug = 0`、`incremental = true`）；`apps/jadekaninchen/apps/desktop/Cargo.toml` 定义 opt-in `[features] hot = ["rune/hot"]`（不进入默认与发布构建）；`apps/jadekaninchen/apps/desktop/rune.toml` 配置 `[dev] patch = ["src/**/*.rs"]` 与 `bin = "jadekaninchen"`。
- `dx --hot-patch` 仅对 binary tip crate 打补丁，因此 `apps/desktop/src/main.rs` 在 `#[cfg(feature = "hot")]` 下直接将顶层模块树编入 `jadekaninchen` 二进制目标（非 `hot` 构建仍调用 `jadekaninchen_desktop::app::run()`）。`check-rust-layers.mjs` 静态强制 `lib.rs` 顶层 `pub mod` 与 `main.rs` 的 `#[cfg(feature = "hot")] mod` 列表一致。
- `apps/jadekaninchen/package.json` 暴露 `dev`、`dev:hot`、`dev:restart`、`dev:doctor`、`dev:headless`，由 `apps/desktop/scripts/dev-hot.mjs` 从 `apps/desktop/Cargo.toml` 动态读取锁定 rev、自动指定 `--manifest-path apps/desktop/Cargo.toml`、按需构建缺失的 `apps/daemon/dist/cli.js` 并注入 `JK_DAEMON_CLI_PATH`（由 `shell/launcher_assets.rs` 在非打包开发态优先采用，支持任意自定义 target 目录）。
- 当前锁定的 Rune rev 下 `App::run` 未接入 `Runtime::set_hot_view_slot` 且桌面壳禁用 `unsafe`，不启用 `--cdylib`；Windows 默认走 `watch-and-restart`，原地函数体热替换通过 `pnpm run dev:hot` 显式 opt-in。开发运行方式见 [run.md](../../../apps/jadekaninchen/docs/run.md)。

## Windows 发布与手工冒烟清单

[`release-jadekaninchen.yml`](../../../.github/workflows/release-jadekaninchen.yml) 在 `windows-latest` 上自动化覆盖打包布局校验、`THIRD-PARTY-NOTICES.txt` 校验、无窗口 `--scene overview --tree` 输出校验、内置 `node.exe` + daemon 的健康/鉴权/优雅关停冒烟，以及 Inno Setup 安装器编译。以下带真实 OS 副作用的路径无法在无窗口 CI 覆盖，发版或合并前需在 Windows 真机逐项确认：

1. **非中文系统托盘文案**：在 `en` / `ja` / `de` 语言下首次启动解压后的 `Jadekaninchen.exe`，右键系统托盘图标，确认两项菜单文案与当前语言一致（非中文硬编码）。
2. **运行中热切换语言重标**：不重启应用，在设置页或命令面板切换语言，立即右键托盘确认两项菜单文字即时更新。
3. **托盘两项动作生效**：点击「打开主界面」能恢复并聚焦隐藏的窗口；点击「退出（停止托管守护进程）」后主进程退出，且任务管理器/`tasklist` 中无残留托管 `node.exe` 守护进程或子进程。
4. **首次关窗确认与记住选择**：无 `background-close-confirmed` 标记时点关窗弹出确认框；选最小化会写入标记并隐藏到托盘，再次关窗直接隐藏。
5. **单实例交接**：应用运行或最小化到托盘时再次双击 `Jadekaninchen.exe`，不出现第二个窗口/托盘图标，而是唤起并聚焦已有窗口。
6. **在线更新检查与原地自动更新**：打开「设置 → 桌面」，点击「检查更新」（只针对正式版 `jadekaninchen-latest/latest.json` 返回正确状态，没有更新通道选项）；有新版本时点击「下载并更新」可看到实时下载进度/取消/SHA-256 校验，校验通过后自动停掉托管守护进程、静默安装（安装版）或备份替换（绿色包）并重启到新版本且保留 `~/.jadekaninchen` 数据；若下载或校验失败则拒绝安装并清理临时文件，仍保留「前往下载」外链兜底。
7. **崩溃恢复「查看日志」**：触发或模拟恢复对话框时，点击「查看日志」能由系统默认程序打开对应日志或数据目录。
