# UX 调研

调研时间：2026-12-11。范围：2025–2026 年桌面 AI 客户端与工具类产品的交互范式，以及它们对我们五个界面的可施工结论。方法：先确认本环境可用 `webfetch` / `websearch`，再逐个打开参考产品页面；本文每个产品条目都附了实际打开过的 URL，打不开的链接单独列在文末。没有凭记忆补产品细节。

约束前提：渲染端是 React 19 + Vite + 纯 CSS + 自写组件（`apps/web/src/components/ui.tsx`），不引组件库、不引 CDN；当前界面是单页长滚动，数据由 4s/5s 轮询刷新。下面的方案全部按这个技术栈写，默认不改后端 API，只重排信息与交互。

## 一页结论（只改 5 件事的话，改哪 5 件）

1. **把「长页面」换成「左栏 + 单主栏 + 右抽屉」的桌面骨架。** 左栏固定放账号与四个视图入口，主栏只放当前对象，详情/日志用右侧抽屉或底部抽屉。这一步解决层级平、没有节奏、账号切换要滚回顶部三个问题。
2. **首启 5 步压成 3 步，成功后直接进主界面并给一张「激活清单」。** 凭据 → 运行方式（默认 ACP，工作区/预设折叠进高级）→ 确认；创建成功不再继续第 4、5 步，而是在账号概览里显示「密钥已保存 / 已连接 / 等待第一条消息」。
3. **账号与预设从「表格 + 内联表单」改成「列表 + 详情/抽屉」。** 账号详情按连接、运行、凭据、危险区分组；预设列表只保留三列，编辑进 420px 抽屉；批量操作改成勾选后出现的浮动操作条。
4. **会话、记忆、心情合成一个「会话工作台」。** 左边会话列表，右边是当前会话的编辑器与页签（记忆 / 摘要 / Topics / 召回）；心情收进标题栏的 chip + popover；人格从会话区移回账号详情，因为它本来就是账号级配置。
5. **设置分组 + 吸底保存；日志独立成 ⌘J 底部抽屉。** 设置按「常规 / 桌面 / 运行 / 成本」分页，未保存有 dirty 标记；日志不再和设置挤在页面底部，也不再是一个黑底装饰框，而是可筛选、可展开 raw、可复制的行式列表。

如果只能先做一件：**做第 1 件的第一阶段（只加顶栏 + 232px 左栏 + 单主栏，内容卡片先原样搬进去，约 0.5–1 天）。** 理由：其余四件的空间、抽屉、状态条都长在这个骨架上；先在长页面上改卡片样式，等骨架落地时要二次返工。这个切片不改数据流、不改 API，风险最低，收益是整页的层级和留白立刻成立。

成本刻度：S = 半天，M = 1–2 天，L = 3 天以上；跨档写 M–L。

| # | 改动 | 解决的现状 | 成本 |
| --- | --- | --- | --- |
| 1 | 桌面骨架 | 1120px 单列、所有卡片同权重、无导航 | L（切片 1 为 S/M） |
| 2 | 首启 3 步 + 激活清单 | 5 张等宽步骤卡一次平铺 | M |
| 3 | 账号/预设 master-detail | 表格 + 两个内联表单 + 常驻「全部启动」 | M |
| 4 | 会话工作台 | 会话表格、记忆/心情/人格各自成卡 | M–L |
| 5 | 设置分组 + 日志抽屉 | 长表单 + 280px 黑底日志框 | M |

## 参考产品拆解（每个 3–5 条可借鉴点，附来源 URL）

### DeepSeek Harness Desktop

1. 左侧是对象导航而不是设置页：`New Session`、`Plugins`、`Automation`、`Workspace` 与当前 workspace 并列，用户先选对象再操作。来源：https://www.deepseek.com/en/harness/
2. Composer 是主入口，底部固定显示当前工作区、权限与模型（如 `Workspace Write`、模型名），配置是「上下文 chip」而不是另一张表单。来源：https://www.deepseek.com/en/harness/
3. 空工作区有硬门槛：没有选择 workspace 时，session composer 不可用；设置模型只在一个入口 `Settings → Models` 完成。这正是我们「没有账号时不要显示五个空卡片」的依据。来源：https://deepseek-harness.github.io/deepseek-harness/en/guide/quickstart
4. 复杂过程按需展开：插件管理器是一个独立视图，执行轨迹用时间线 + 工具调用 + 详情，平时不占主界面。来源：https://www.deepseek.com/en/harness/
5. 桌面端明确以「后台运行 + 本地文件 + 长任务」为卖点；任务不必占着前台窗口。来源：https://www.deepseek.com/en/download/

### ChatGPT Desktop

1. 全局快速入口：Windows `Alt+Space`、macOS `Option+Space` 打开 companion window，窗口记住上次位置，可直接新开对话。来源：https://help.openai.com/en/articles/9982051-using-the-chatgpt-windows-app
2. 命令菜单是 `⌘K` / `Ctrl+K`，侧栏 `⌘B`，设置 `⌘,`，新对话 `⌘N`；快捷键不是隐藏彩蛋，而是主导航的一部分。来源：https://learn.chatgpt.com/docs/reference/commands
3. 深度链接覆盖常用界面状态：新对话、设置、插件、自动化（`codex://threads/new`、`codex://settings`、`codex://plugins/...`）。来源：https://learn.chatgpt.com/docs/reference/commands
4. 下载页首屏是「Start with real tasks」，配图是任务输入与产物预览，不是功能清单或设置向导。来源：https://openai.com/chatgpt/desktop/
5. 快速入口可以不切换主窗口就完成一次提问，主窗口继续保留原对话上下文。来源：https://help.openai.com/en/articles/9982051-using-the-chatgpt-windows-app

### Claude Desktop

1. Quick Entry 用全局热键从任何应用唤起，桌面端的价值是「随时可用」而不是「另一个网页」。来源：https://claude.com/download
2. 桌面扩展连接本地文件系统、浏览器与原生应用；聊天、Claude Code、Cowork 在同一个 app 里，但各自有清晰的进入方式。来源：https://claude.com/download
3. Claude Code 可在桌面 app 内预览运行中的 server、review 本地改动、看 PR 状态，把「任务结果」放在主界面而不是日志里。来源：https://claude.com/download
4. 下载页只有两个平台按钮 + FAQ，没有堆功能；低频配置不抢首屏。来源：https://claude.com/download

### Cursor

1. 自主性是可调的：`Cmd+K` 做定点修改，或把任务完整交给 agent；同一个产品用两种粒度服务两类任务。来源：https://cursor.com/features
2. 主界面围绕 agent 任务组织，cloud agents 可并行跑；产品叙事是「把任务交出去」，不是「配置一个工具」。来源：https://cursor.com/features
3. 能力嵌进用户已经在的地方：terminal、Slack、GitHub；桌面端不试图成为唯一入口。来源：https://cursor.com/features
4. 变更以 changelog 持续露出（首页直接列日期与条目），用户知道产品在动。来源：https://cursor.com/features

### Raycast

1. 一句话定位「Your shortcut to everything」：一个可扩展的 launcher，键盘优先，强调 fast / ergonomic / reliable。来源：https://www.raycast.com/
2. 每个扩展复用同一套 list + detail + action 结构，用户学一次就能用所有扩展；一致性比个性更重要。来源：https://www.raycast.com/
3. Quick AI「lives a single hotkey away」，不打断当前工作流；AI 是动作，不是独立页面。来源：https://www.raycast.com/
4. Snippets、Quicklinks、Hotkeys/Aliases 把重复动作变成可命名、可检索的条目。来源：https://www.raycast.com/
5. 扩展商店按需安装，能力渐进出现，而不是首屏全量铺开。来源：https://www.raycast.com/

### Linear

1. 重设计的核心是「inverted L-shape」全局 chrome：侧栏 + 顶部 header 控制主视图；目标是减少视觉噪音、保持对齐、提高导航的层级与密度。来源：https://linear.app/now/how-we-redesigned-the-linear-ui
2. 同一套 chrome 支撑 list / board / timeline / split / fullscreen 多种视图；布局是结构，不是每页重新发明。来源：https://linear.app/now/how-we-redesigned-the-linear-ui
3. 主题只定义三个变量（base、accent、contrast），用 LCH 生成表面/文字/控件；contrast 变量直接服务可访问性。来源：https://linear.app/now/how-we-redesigned-the-linear-ui
4. 字体分工：Inter Display 只用于标题，正文继续 Inter；层级靠字号/字重，不靠装饰。来源：https://linear.app/now/how-we-redesigned-the-linear-ui
5. 重设计先用真实视图做 stress test，并把 sidebar、tabs、header 的行为写成定义再实现；Linear 把这类重设计视为「设计债」的集中偿还，而不是零散补丁。这支持我们一次做完骨架，而不是继续在长页面上加卡片。来源：https://linear.app/now/how-we-redesigned-the-linear-ui 与 https://linear.app/blog/a-design-reset

### Notion

1. 空白页不是一句「暂无内容」，而是一个决策面：底部直接给 import、template、table 等起步选项。来源：https://www.notion.com/help/create-your-first-page
2. `/` 命令菜单把最常用和最近使用的块放前面，降低新用户的记忆负担。来源：https://www.notion.com/help/create-your-first-page
3. 注册后侧栏会出现按 onboarding 回答挑选的 starter templates，可保留也可删除；默认值来自用户选择，不是硬编码。来源：https://www.notion.com/help/start-with-a-template
4. 模板被定义为「starting point」，可改可删；不把用户锁进唯一流程。来源：https://www.notion.com/help/start-with-a-template

### Arc

1. 侧栏按「持久度」分层：Favorites / Pinned Tabs / Today，长期、常用、临时三类对象有不同的位置与行为。来源：https://tidbits.com/2023/05/01/arc-will-change-the-way-you-work-on-the-web/
2. Peek 在当前位置覆盖预览，Little Arc 用独立小窗承接临时任务，都可升级为正式 tab；「轻量查看」和「正式进入」是两个动作。来源：https://tidbits.com/2023/05/01/arc-will-change-the-way-you-work-on-the-web/
3. Spaces / Profiles 用颜色与独立上下文切换工作场景，切换成本低于开多个窗口。来源：https://arc.net/
4. 渐进式披露是 Arc 的优点也是缺点：功能逐步出现、学习曲线小，但价值依赖用户主动发现；作者明确指出这影响了留存。来源：https://sidney.me/writing/arc-obituary
5. Arc 已宣布 2026-12-22 停止 macOS/Windows 服务，官方把用户迁移到 Dia。可抄它的「对象分层」，不要抄它的隐藏式 chrome。来源：https://arc.net/

### Figma

1. UI3 的目标是「让作品成为中心」：可调整大小的面板 + 底部细工具栏，把顶部空间还给画布。来源：https://www.figma.com/blog/behind-our-redesign-ui3/
2. 属性面板按使用频率重排：组件相关控制置顶，width/height/Auto Layout 合并到同一组；高频在前，低频在后。来源：https://www.figma.com/blog/behind-our-redesign-ui3/
3. 可选标签：新用户打开 label 能读懂控件，老用户关掉 label 换密度；同一套控件服务两种熟练度。来源：https://www.figma.com/blog/behind-our-redesign-ui3/
4. 浮动面板在 beta 后被回退：小屏遮挡画布、标尺失效、整体变慢；Figma 最终改回固定面板。来源：https://www.figma.com/blog/our-approach-to-designing-ui3/
5. Minimize UI 只在需要时露出属性面板，选择结束就收起；「临时出现」比「永久隐藏」更可控。来源：https://www.figma.com/blog/our-approach-to-designing-ui3/

### Vercel Dashboard

1. 项目卡先给「生产环境 + 最近一次部署状态」，状态是第一信息；浏览器标签页也同步 queued/building/error/ready。来源：https://vercel.com/blog/dashboard-redesign
2. 日志放进 deployment overview，可按 function 或 build 输出筛选，并可一键复制；日志是上下文的一部分，不是独立黑框。来源：https://vercel.com/blog/dashboard-redesign
3. 明确的界面准则：骨架必须镜像最终内容；empty / sparse / dense / error 四种状态都要设计；每个屏幕都要有下一步或恢复路径。来源：https://vercel.com/design/guidelines
4. 加载按钮保留原文案并加指示器；异步更新用 optimistic + 失败回滚或 Undo；破坏性操作要确认或给安全窗口。来源：https://vercel.com/design/guidelines
5. 表单错误放在字段旁边，提交时聚焦第一个错误；不要预先禁用提交按钮，否则用户看不到校验反馈。细节上，对比数字用 `tabular-nums`，状态不能只靠颜色，图标按钮要有可访问名称，Windows 下原生 select 要显式设置背景/文字色。来源：https://vercel.com/design/guidelines

### GitHub Desktop

1. 空状态就是首启任务：没有仓库时显示「Let's get started!」，给四个具体选择——教程仓库、克隆、新建、添加本地仓库。来源：https://docs.github.com/en/desktop/overview/creating-your-first-repository-using-github-desktop
2. 教程不是文档链接，而是应用内的第一次真实任务：建分支、改文件、提交、发布、开 PR，一路做完。来源：https://docs.github.com/en/desktop/overview/creating-your-first-repository-using-github-desktop
3. 顶部 repository bar 只显示当前仓库、当前分支和一个上下文主操作（Publish / Push origin）；主按钮随状态变化，而不是常驻一排按钮。来源：https://docs.github.com/en/desktop/overview/creating-your-first-repository-using-github-desktop
4. Changes / History 是左栏的两个视图；提交后右侧直接给下一步建议（View on GitHub），没有死路。来源：https://docs.github.com/en/desktop/overview/creating-your-first-repository-using-github-desktop
5. 产品页把「简化 Git」作为主张，而不是展示全部 Git 能力；默认值承担复杂度。来源：https://github.com/apps/desktop

## 五个界面的改造清单（表格：现状 → 目标 → 动线 → 成本）

| 界面 | 现状 | 目标 | 动线 | 成本 |
| --- | --- | --- | --- | --- |
| 1. 首次启动五步引导 | 一张卡里 5 个等宽 step-box 全部展开标题+说明；5 屏表单；创建失败落到全局错误条 | 720px 单任务面板，3 步；左侧竖向步骤轴；默认 ACP；工作区/预设折叠；成功后进主界面 + 激活清单 | 无账号启动 → 连接 → 运行方式 → 确认 → 创建 → 账号概览（清单）；失败留在确认页可重试/返回 | M（1–1.5 天） |
| 2. 主界面骨架 | `.jk-wrap` 1120px 单列长页；hero + 4 统计 + 两列卡片 + 预设/设置/日志一路向下；无导航 | 48px 顶栏 + 232px 左栏 + 单主栏（max 860）+ 右侧 320 抽屉；四视图 + 日志抽屉 | 启动恢复上次账号 → 概览；左栏切账号；点会话开抽屉，Esc 回；设置/日志从固定入口进出 | L（3–4 天；切片 1 约 0.5–1 天） |
| 3. 账号 / 预设管理 | 账号行 + 内联新增表单 + 内联编辑表单；预设 5 列表格 + 内联十余字段编辑器；常驻「启动全部/停止全部」 | 账号详情四段式；预设列表三列 + 420px 编辑抽屉；新增账号复用引导前两步；勾选后出现批量条 | 左栏账号 → 详情 → 改 → 吸底保存；预设 → 列表 → 抽屉 → 保存回列表；失败留在抽屉/详情并标字段 | M（约 2 天） |
| 4. 记忆 / 心情 / 会话 | 会话 5 列表格；记忆卡两个 200px 文本域 + 召回 + details；心情卡常驻；人格折叠卡在会话区 | 会话工作台：260px 列表 + 编辑器 + 页签；心情 chip + popover；人格移回账号详情 | 左栏会话 → 列表 → 编辑 → ⌘S；心情 chip → 保存 → chip 更新；切换会话 dirty 先确认 | M–L（2–3 天） |
| 5. 日志与设置 | 设置 7 字段双列表单 + 底部保存；日志 280px 黑底框，筛选行常驻；两者都在页面最底部 | 设置四页签 + 640px 单列 + 吸底保存/放弃；日志 ⌘J 底部抽屉，行式列表可展开 raw | 设置 → 页签 → 改 → 保存；任意页 ⌘J 开日志 → 筛选 → 展开/复制 → Esc；错误 toast 可带「查看日志」 | M（约 2–2.5 天） |

### 1. 首次启动五步引导

**现状（代码事实）**：`App.tsx` 在 `accounts.length === 0` 时渲染 `OnboardingWizard`；`OnboardingWizard.tsx` 的 `jk-steps-bar` 同时渲染 5 个 `jk-step-box`，每格都带标题和说明，只有当前步的内容区切换。5 步分别是密钥、工作方式、工作区、预设、确认；最终 `handleFinish` 才统一校验名称和密钥，失败会把 `step` 拉回 1；创建返回的 `startError` 被 App 写进全局错误条。

- **动线**：首次启动（无账号）→ 步骤 1「连接账号」→ 步骤 2「运行方式」→ 步骤 3「确认」→ 主界面该账号概览 + 激活清单。退出应用 = 放弃；步骤内返回 = 上一步；创建前失败 = 留在当前步、字段旁报错；创建后但未连上 = 进入主界面，顶部红色状态条 + 清单的连接项显示失败，提供「重试连接 / 查看日志 / 修改配置」，不把用户困在向导里。
- **排版**：一个 720px 宽的面板，不再套 `Card`。内部两列：200px 竖向步骤轴（3 个节点 + 1px 连接线，完成态用 ✓，当前态用 accent，未来态用 tertiary）+ 420px 内容列。步骤标题 20px/1.3，说明 12px/1.5；字段单列，间距 16px；底部操作条 64px，左侧「上一步」、右侧唯一主按钮。工作区路径、API Base、预设选择都放进「高级设置」折叠区，默认收起。
- **交互**：Enter 提交当前步；Esc 返回上一步；`account_key` 保持 password 类型，但允许粘贴，旁边给「粘贴」按钮；校验在 blur 时提示、提交时聚焦第一个错误；主按钮文案固定为「继续」「创建并连接」，忙碌时保留原文案加 spinner 并禁用；成功后 toast「已创建，正在连接…」，概览里的激活清单用三行状态：`密钥已保存`（读 `hasAccountKey`）、`已连接`（`syncState` 到 READY/LIVE）、`等待第一条消息`（用现有 `stats.inboundReceived/outboundSent` 判断，没有就显示「等待中」，不新增 API）。Direct-LLM 模式下 LLM Key 在步骤 2 内联展开，不另开一步。
- **成本**：M（1–1.5 天）。只动 `OnboardingWizard.tsx` 与对应 CSS，`App.tsx` 只改成功回调的落点；API 不变。

### 2. 主界面骨架

**现状（代码事实）**：`.jk-wrap` 是 `max-width: 1120px` 的单列 grid；`.jk-grid` 两列，`jk-span2` 占满；hero 是 50px 渐变 logo + 标题 + 三排 pill；统计条 4 列；之后是连接、心情、群策略、主动话题、会话、记忆、人格七张同权重卡；再往下是预设、设置、日志三张 span2 卡。没有视图状态、没有 URL/hash、没有抽屉；账号列表是页面里的第一张卡，切账号要滚回顶部。

- **动线**：启动 → 读 `localStorage` 的上次账号 → 概览；左栏点账号 = 立即切换作用域并留在当前视图；点概览里的会话行 = 切到会话工作台并选中该会话；账号连接、错误、心情等上下文用右侧 320px 抽屉，Esc 关闭；设置/预设 = 左栏固定入口，进入后左栏仍可见可切；日志 = 顶栏/左栏底部 `⌘J` 抽屉，任意视图可开。窗口失焦或 `document.hidden` 时暂停 4s 轮询，回到前台立即刷新一次。
- **排版**：改成应用壳，不再让页面本身滚动出 hero：

```
┌──────────────────────────────────────────────┐
│ TopBar 48：兔标 · 账号切换 · 状态 · ⌘K · 刷新 │
├──────────┬───────────────────────────────────┤
│ Rail 232 │ Main（max 860，padding 24/32）     │
│ 账号      │  视图标题 20 + 主操作              │
│ ● 兔子一号 │  内容                             │
│ ○ 兔子二号 │                                   │
│ + 添加    │                                   │
│          │                                   │
│ 概览      │                                   │
│ 会话      │                                   │
│ 预设      │                                   │
│ 设置      │                                   │
│ 日志 ⌘J   │                                   │
└──────────┴───────────────────────────────────┘
```

CSS 变量固定刻度：`--space-1..6: 4/8/12/16/24/32px`；字号 `11/12/13/15/20/28`（元数据/次要/正文/区块标题/视图标题/空状态大标题）；行高 1.4–1.6；控件高 30px，列表行 32–40px，顶栏 48px，左栏 232px，抽屉 320px；圆角 6/10/14；边框统一 `1px solid var(--border-l1)`。**去掉每张卡的阴影和渐变**，只有抽屉、popover、toast 有阴影；主面板靠背景色差和 1px 边框分层。数字统一 `font-variant-numeric: tabular-nums`。
- **交互**：顶栏只保留一个状态 badge（圆点 + 文本），错误时下方出现 32px 红色状态条，点「详情」开抽屉；首次加载显示与最终布局同形的骨架（左栏 3 行、主栏标题 + 3 行），轮询更新不再整体闪烁，顶栏显示「更新于 12:03:11」。空状态一句事实 + 一个主操作（如「还没有账号」+「连接第一个账号」），不使用大插画。`⌘K` 打开 560px 命令面板（切换账号、概览/会话/预设/设置、添加账号、刷新、打开日志），↑↓ 选择、Enter 执行、Esc 关闭、焦点圈定后可返回触发元素。`⌘1..4` 切视图、`⌘J` 日志、`⌘,` 设置、Esc 关闭抽屉。删除等破坏性操作改内联二次确认，不用 `window.confirm`；成功用右下角 360px toast，4 秒，可带「撤销」。焦点环 2px accent + 2px offset；只给抽屉 120ms 的 opacity/transform 过渡，并尊重 `prefers-reduced-motion`。以上 `⌘` 在 Windows 下统一替换为 `Ctrl`；窗口最小 1024×700，低于 1100px 时抽屉改为盖住主栏而不是三栏并排。
- **成本**：L（3–4 天）。切片 1（0.5–1 天）：新增 `TopBar`、`AccountRail`、`AppShell`，把现有卡片原样放进单主栏；切片 2（1–1.5 天）：视图状态、抽屉、错误状态条；切片 3（1 天）：命令面板、toast、快捷键。不引 router，`view` 用 `useState` + `localStorage` 持久化即可；Web 调试面板可额外同步到 `location.hash`。

### 3. 账号 / 预设管理

**现状（代码事实）**：`AccountsSection.tsx` 是「账号行列表 + 新增内联表单（5 字段）+ 当前账号编辑表单（7 字段）」；「启动全部 / 停止全部」常驻在卡头；移除用 `window.confirm`。`PresetsSection.tsx` 是 5 列表格（ID/名称、类型、命令/端点、cwd/passEnv、操作）+ 下方十余字段内联编辑器；passEnv 警告是卡顶 callout。

- **动线**：左栏点账号 → 概览；概览右上「管理」→ 账号详情（连接 / 运行 / 凭据 / 危险区）；改动 → 吸底「保存」→ toast；移除 → 内联确认说明「只删本地配置，记忆目录保留」→ 成功后自动选中下一个账号。预设：左栏「预设」→ 列表 → 行「编辑」或「新建」→ 右侧 420px 抽屉 → 保存 → 回列表 + toast；删除先在行内确认并显示「被 N 个账号使用」；失败时抽屉不关、字段旁报错、保存按钮恢复可用。
- **排版**：账号详情单列 max 640；每段 24px 间距 + 1px 分隔线；段标题 13/600，字段 label 12、值 13；API Base、平台 ID、预设 ID 用 mono。预设列表每行 56px，三列 `minmax(0,1.4fr) minmax(0,1.6fr) auto`：第一列名称 + 一句描述，第二列命令/端点（单行省略，hover 显示全文），第三列使用数 + 编辑；ACP / Direct-LLM 用两个分组标题，不再用「类型」列。表单单列，间距 16px；危险区放在最底部，用红色文字和 1px 红边，不用整块红色背景。
- **交互**：密钥字段永远不回显，已存时显示「已存（只写不显）」chip +「替换」按钮，点了才出现空输入；保存按钮只在 dirty 时可用，旁边有「未保存」圆点；`⌘S` 保存；离开 dirty 页面时确认。ID/端点旁给复制按钮。批量：列表左侧出现 checkbox，选中后底部浮出操作条「启动 2 / 停止 2 / 取消」，执行时显示「2/5」进度，部分失败按行列出，不再常驻「全部启动/停止」。新增账号复用引导的步骤 1–2（账号 + 运行方式），不再维护第二套 5 字段表单；预设编辑抽屉的「环境变量 / 超时」默认折叠，passEnv 警告只在展开「环境」时出现。
- **成本**：账号 M（1 天），预设 M（1 天），合计约 2 天。拆分建议：`AccountsSection` → `AccountList`（仅左栏用）+ `AccountDetail`；`PresetsSection` → `PresetList` + `PresetDrawer`。

### 4. 记忆 / 心情 / 会话

**现状（代码事实）**：`ConversationsSection` 是 5 列表格（会话、未读/状态、最后活动、绑定 session、操作）；`MemoryEditorCard` 用 select 选会话，下面并排两个 `jk-textarea`（记忆、摘要，各 min-height 200），再往下是召回输入、归档 details、Topics details；`MoodCard` 常驻一张卡（进度条、±10、滑杆、原因、5 条历史）；`PersonaEditorCard` 折叠在会话区。点会话表的「打开记忆」会滚到记忆卡。

- **动线**：左栏「会话」→ 左侧列表选会话 → 右侧默认「记忆」页签 → 编辑 → `⌘S` 保存 → toast；切「摘要 / Topics / 召回」不离开当前会话；标题栏心情 chip → popover 调值 + 原因 → 保存 → chip 与 sparkline 立即更新；切会话或切视图时若有未保存内容，先确认「放弃 / 留下」。空状态：该账号没有会话 → 一句「这个账号还没有会话，收到第一条消息后会自动出现」+「刷新」。加载失败 → 编辑器区域显示错误 +「重试」，保留已输入草稿。
- **排版**：主栏内两列：260px 会话列表 + 自适应编辑器；编辑器 max 720。列表行 52px：第一行类型 badge + 会话 key（mono 12，省略中段），第二行相对时间（「3 分钟前」）+ 未读数；选中行左侧 2px accent 竖线。详情顶部 48px：key（mono 15）+ seq/原话数 + 心情 chip + 保存按钮。页签条 36px，下划线式，不用胶囊。编辑器正文 `textarea` min-height 320、mono 12.5/1.7；摘要单独一页签，不再和记忆并排成两个 200px 窄列。Topics 用可折叠行（40px），召回结果行 36px，左侧 source badge、右侧 score。心情 popover 280px：数值 + 文案 + 横条、−10/+10/重置、原因输入、保存、5 条历史竖线时间轴。人格编辑移回账号详情，表单与保存/启用逻辑沿用现在的 `PersonaEditorCard`。
- **交互**：未保存显示圆点 + 保存按钮可用；`⌘S` 保存；召回输入 Enter 提交，空结果给示例词（如「咖啡、工作、生日」）；心情保存可用乐观更新，失败回滚并 toast；记忆保存保持请求中禁用 + spinner（内容重要，不做乐观）。列表/编辑器首次加载用 5 行骨架。心情 chip 同时显示 emoji、文字和数值，不只靠颜色。切换会话 dirty 时用内联确认条，不用 `window.confirm`。
- **成本**：M–L（2–3 天）。会话列表 + 布局 1 天，记忆/摘要页签 0.5–1 天，心情 popover 0.5 天，人格迁移 0.5 天。组件拆分：`ConversationWorkbench`（列表 + 详情）、`MemoryTabs`、`MoodPopover`；`PersonaEditorCard` 移到账号详情。

### 5. 日志与设置

**现状（代码事实）**：`SettingsCard` 是卡内双列表单：桌面 app 区块（自动启动、版本、检查更新）、时区、语言、API Base、工作区、debounce/chunk/backlog、成本 callout，保存按钮在表单最底部；`LogsCard` 是 280px 黑底框，级别/账号/关键词/自动滚动/导出都在框上方。两者都 `jk-span2`，位于长页最底部。

- **动线**：左栏「设置」→ 顶部页签「常规 / 桌面 / 运行 / 成本」→ 改字段 → 吸底「保存」→ toast；离开 dirty 页签先确认。日志：任意视图 `⌘J` 打开底部抽屉 → 级别/账号/关键词筛选 → 点行展开 raw → 复制/导出当前筛选 → Esc 关闭；错误 toast 带「查看日志」，打开时预置 `error` + 当前账号筛选。日志请求失败 → 抽屉内空态 +「重试」。
- **排版**：设置内容 max 640 单列，字段间距 16px，分组间距 24px；页签 36px；吸底操作条 56px，上边框 1px，左侧「未保存」圆点，右侧「放弃」「保存」。运行参数（debounce/chunk/backlog）默认折叠在「高级」里，显示人类单位（3 秒 / 0.4 秒 / 30 分钟）和一句解释；时区用原生 `select` 列常用值 + 自定义输入，语言沿用现有两个选项。日志抽屉高 40vh（最小 280、最大 520），工具栏 40px，行高 28px，mono 12 + `tabular-nums`，列：时间（固定 76px）/ 级别（48px，左侧 3px 色条 + 文本）/ scope（120px，省略）/ message（自适应）。暗色只用于展开后的 raw 块，不再整块黑底。
- **交互**：级别筛选改成带计数的分段控件（All 120 / Error 2 / Warn 5 / Info 113），没有日志的级别置灰；「跟随」开关在用户向上滚动时自动变成「已暂停跟随 · 恢复」，点击回到底部；行点击展开 raw +「复制这条」；导出沿用现有 Blob 逻辑，但只导出当前筛选。`⌘J` 开关、Esc 关闭、`/` 聚焦搜索。保存失败保留草稿并在字段旁报错；成功 toast。设置页不做整页动画；日志更新只追加行，不重新渲染全部节点。
- **成本**：设置 M（1 天），日志 M（1–1.5 天），合计约 2–2.5 天。组件拆分：`SettingsCard` → `SettingsView` + 四个 section；`LogsCard` → `LogsDrawer` + `LogRow`。

### 落地顺序

1. 骨架切片 1（0.5–1 天）：顶栏 + 左栏 + 单主栏，现有卡片原样搬入。
2. 首启 3 步 + 激活清单（1–1.5 天）：首屏观感最先变化，且与骨架解耦。
3. 设置分组 + 日志抽屉（2–2.5 天）：消掉页面最底部的两团长表单/黑框。
4. 账号 / 预设 master-detail（2 天）：复用骨架的抽屉与吸底保存。
5. 会话工作台（2–3 天）：最后做，因为它依赖前面的列表/抽屉/页签模式稳定。

合计约 8–11 个工作日；每步都可独立发布，不需要一次性大爆炸。全部改动只新增 `apps/web/src/components` 下的自写组件与 `styles.css` 规则，不新增 npm 依赖，不引 CDN。

### 取舍：直接抄 DSH / 我们的增量 / 不适用

#### 直接抄 DeepSeek Harness Desktop 的

- **对象侧栏**：DSH 用 `New Session / Plugins / Automation / Workspace`，我们换成「账号 / 概览 / 会话 / 预设 / 设置 / 日志」；账号就是我们的 workspace 等价物。
- **当前配置 chip**：DSH composer 底部固定显示 workspace、权限、模型；我们把「预设 / 工作方式 / 工作区」做成账号详情顶部的只读 chip，点击才进编辑。
- **空状态 gating**：DSH 没选 workspace 就不给 composer；我们没账号时只给一个「连接第一个账号」，不渲染空卡片。
- **轨迹按需展开**：DSH 的 trace 是单独视图/抽屉；我们的日志行点击展开 raw，默认只看摘要。
- **设置单入口**：DSH 只在 `Settings → Models` 配模型；我们把全局配置收进「设置」一个入口，不再散落在长页。

#### 我们自己的增量

- **账号是常驻后台服务，不是聊天会话**：需要启动/停止/重启、四态状态机、未读、批量启动；DSH 的 session 没有这些。
- **心情 / 人格 / 记忆是产品差异**：DSH 没有；我们把它放进「会话工作台」和「账号详情」，而不是设置页。
- **桌面诊断**：版本、PID、uptime、自动启动、更新检查、本地 daemon 状态；这些是 Electron 桌面端独有信息，放在顶栏 tooltip / 设置「桌面」页。
- **安全边界可视化**：密钥只写不显、删除账号保留本地记忆目录、passEnv 警告；这些提示要贴在操作旁边，而不是文档里。
- **中英双语**：所有新增文案继续走 `locale/index.ts`，不写死在组件里。

#### 看起来高级但桌面端不适用的

- **Arc 式隐藏侧栏 / Little Arc 浮窗**：Arc 已宣布 2026-12-22 停止服务，且已有评论指出其渐进披露让产品价值依赖用户主动发现；我们的配置项低频、危险操作多，隐藏导航会直接增加找回成本。侧栏可以折叠，但默认常驻并记住状态。
- **Figma 式浮动面板**：Figma 自己在 open beta 后把浮动面板改回固定面板，原因是小屏遮挡、标尺失效、整体变慢；我们的 Electron 窗口更小，不能照搬。
- **Linear 式超高密度、无标签图标**：Linear 的用户每天在里面工作数小时；我们的用户是低频配置型，图标必须有文字标签（Vercel 准则也要求 icon 有 label）。
- **Raycast 式纯键盘命令面板作为唯一入口**：命令面板不可发现，且桌面端要和系统/应用快捷键竞争；我们只把 `⌘K` 作为补充，可见导航仍是主入口。
- **Notion 式自由画布 + 斜杠命令**：我们的数据是结构化表单（账号、预设、记忆文件），不需要 block editor；斜杠命令只会增加学习成本。
- **Vercel 式暗色优先**：我们已有 `prefers-color-scheme` 双主题；强制暗色会让浅色用户和日志可读性都变差。暗色只用于 raw/代码块。
- **全屏视频/插画式 onboarding**：Electron 窗口小、可能离线、首启只想连上；用 3 步表单 + 成功清单，不用媒体素材。

## 反例清单（不要做什么 + 原因）

| 不要做 | 原因 | 改成什么 |
| --- | --- | --- |
| 把五步引导做成 5 张等宽步骤卡一次性铺开 | 用户在第一屏就被告知后面还有 4 件事，认知负担最大；每张卡都同权重，当前步反而不突出 | 3 步 + 左侧竖向步骤轴，只显示当前问题；高级项折叠 |
| 在长页面顶部放 70px 渐变 hero | 桌面窗口垂直空间有限，hero 只展示品牌不承载操作；滚动后消失，层级断裂 | 48px 顶栏放品牌、账号、状态、命令入口 |
| 每张卡都加圆角 + 阴影 + 渐变 | 所有块视觉权重相同，层级消失；阴影在深色模式下还会发灰 | 1px 边框 + 背景色差；阴影只给抽屉/popover/toast |
| 用 `window.confirm` 做删除确认 | 阻塞、样式不可控、不能解释后果（如「记忆目录会保留」），也不能撤销 | 内联二次确认 + 后果说明 + 可选 Undo |
| 把日志做成整块黑底终端 | 与浅色主题割裂，行高浪费，筛选和复制都弱；日志是操作面，不是装饰 | 行式列表 + 级别色条 + 展开 raw；暗色只用于 raw |
| 用纯图标工具栏 + tooltip 承担导航 | 低频用户记不住图标含义；Vercel 准则要求图标有可访问名称，Arc 的教训是发现成本会拖累留存 | 图标 + 文字标签；tooltip 只做补充 |
| 常驻「启动全部 / 停止全部」 | 两个高影响操作占据主界面，误触代价大；账号少时浪费空间 | 勾选后浮出批量条，显示数量与进度 |
| 把所有设置塞进一张双列表单 | 保存范围不清晰，改一个字段要滚到底；错误离字段远 | 四页签 + 单列 + 吸底保存 + dirty 标记 |
| 用命令面板替代可见导航 | 命令面板对不知道命令名的用户等于不存在；桌面端还要处理快捷键冲突 | 可见左栏 + `⌘K` 作为加速器 |
| 4s 轮询时整页重建/闪骨架 | 当前已是 4s/5s 全量刷新；骨架每次都闪会让界面显得在抖 | 首次骨架，之后静默更新 + 「更新于」时间 |
| 引入 Tailwind / shadcn / Radix 等组件库 | 违反「不引组件库」约束，包体、样式覆盖和升级成本都不划算 | 继续用 `ui.tsx` + CSS 变量；只补 Drawer、Toast、Popover 三个自写组件 |
| 为移动端做一套重排 | 当前是 Electron 桌面应用，移动端不在范围；把时间花在 <900px 的折叠上收益低 | 1024px+ 优先；窗口最小宽度限制，窄窗口只做「抽屉盖住主栏」 |

## 参考链接

以下链接均在 2026-12-11 实际打开并读取；括号内是我从页面读到的、本文用到的信息。

- https://www.deepseek.com/en/harness/ （DSH 产品页：对象侧栏、composer、插件管理、trace、定时任务）
- https://www.deepseek.com/en/download/ （DSH 桌面端：后台运行、本地文件、长任务）
- https://deepseek-harness.github.io/deepseek-harness/en/guide/quickstart （Settings → Models、Choose workspace、未选工作区 composer 不可用）
- https://openai.com/chatgpt/desktop/ （ChatGPT 桌面下载页：以真实任务起步的配图与文案）
- https://help.openai.com/en/articles/9982051-using-the-chatgpt-windows-app （Alt+Space companion window、位置记忆、设置路径）
- https://learn.chatgpt.com/docs/reference/commands （⌘K 命令菜单、⌘B 侧栏、⌘, 设置、深链）
- https://claude.com/download （Quick Entry 全局热键、桌面扩展、Claude Code in desktop、极简下载页）
- https://cursor.com/features （Cmd+K 与完整 agent 的自主性粒度、cloud agents、跨工具）
- https://www.raycast.com/ （命令面板定位、键盘优先、Quick AI、Snippets/Quicklinks、扩展商店）
- https://linear.app/now/how-we-redesigned-the-linear-ui （inverted-L chrome、层级与密度、LCH 三变量、Inter Display、stress test）
- https://linear.app/blog/a-design-reset （设计债与整体重设计，不做零散补丁）
- https://www.notion.com/help/create-your-first-page （空白页底部的 import/template/table、斜杠命令与最近使用）
- https://www.notion.com/help/start-with-a-template （按 onboarding 回答生成 starter templates，可删）
- https://arc.net/ （Spaces/Profiles、侧栏 tab、Split View、停止服务公告）
- https://tidbits.com/2023/05/01/arc-will-change-the-way-you-work-on-the-web/ （Favorites/Pinned/Today 分层、Peek、Little Arc、Command Bar）
- https://sidney.me/writing/arc-obituary （渐进披露的收益与发现成本、留存问题）
- https://www.figma.com/blog/behind-our-redesign-ui3/ （可调面板、底部工具栏、属性优先级、可选标签）
- https://www.figma.com/blog/our-approach-to-designing-ui3/ （浮动面板回退、Minimize UI、固定面板与反馈）
- https://vercel.com/design/guidelines （骨架、四态、无死路、加载按钮、optimistic/undo、错误放置、tabular-nums、图标标签）
- https://vercel.com/blog/dashboard-redesign （状态优先的项目卡、部署内日志与筛选、标签页状态）
- https://docs.github.com/en/desktop/overview/creating-your-first-repository-using-github-desktop （Let's get started 四选一、教程即首任务、repository bar 上下文主操作、下一步建议）
- https://github.com/apps/desktop （GitHub Desktop 产品页：简化 Git 的主张）

打不开或不可用的链接（未作为论据）：

- https://www.raycast.com/core-features → 404；改用 Raycast 首页。
- https://www.notion.com/help/getting-started-with-notion → 404；改用 `create-your-first-page` 与 `start-with-a-template`。
- https://cursor.com/docs → 跳转到 `docs.grok.com/build` 时传输错误；改用 `cursor.com/features`，没有引用 Cursor 文档中的界面细节。
