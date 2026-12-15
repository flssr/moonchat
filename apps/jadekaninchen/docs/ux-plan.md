# UX 施工方案

> 基于 [ux-research.md](./ux-research.md)（2026-12-11，提交 `0e291903`）与现有代码基线编写。面向施工者：照着切片顺序逐片实现即可落地，不依赖组件库、CDN、动画库或后端改接口。
>
> **硬约束基线**：React 19 + Vite + 纯 CSS + 自写组件；不改鉴权模型（`/api/*` 强制 `X-JK-Token`）、不改 Electron 外壳契约（`apps/desktop/src/**`，`minWidth: 880, minHeight: 600`）、不动打包配置；深浅色双主题（`prefers-color-scheme`）；每片 0.5–1 天。

---

## 0. 总览

### 桌面应用壳骨架

正常窗口（默认 `1140×780`，`≥ 1100px`）与窄窗口（Electron 下限 `880×600`）共用同一套倒 L 型应用壳（Inverted-L Chrome）：

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ TopBar (48px)                                                                │
│ [兔标] Jadekaninchen · [当前账号 ▾] · [● LIVE] · [更新于 12:03:11]  [Ctrl+K] [刷新] [EN] [锁定*] │
├──────────────────────────────────────────────────────────────────────────────┤
│ ErrorBanner (32px，仅当前账号有错误或全局错误时出现；无错时不占位)               │
│ [●] MondChat 鉴权失败或账号受限                        [详情] [查看日志] [重试] │
├──────────────────┬───────────────────────────────────────┬───────────────────┤
│ AccountRail      │ Main (独立纵向滚动，内容 max-w 860px)  │ RightDrawer       │
│ (232px; <1060px  │                                       │ (320px 连接/错误  │
│  可收起到 56px)   │  PageHeader (视图标题 20px + 主操作)   │  或 420px 预设编  │
│                  │  ┌─────────────────────────────────┐  │  辑；<1100px 改   │
│ 账号             │  │ 当前视图内容：                    │  │  fixed 覆层盖住   │
│ [ ] ● 兔子一号 ▸ │  │  • overview  概览 / 账号详情     │  │  主栏，不挤压)    │
│ [ ] ○ 兔子二号   │  │  • conversations 会话工作台      │  │                   │
│ + 添加账号       │  │  • presets 预设分组列表          │  │  Esc 关闭         │
│                  │  │  • settings 设置四页签           │  │  焦点圈定         │
│ ──────────────── │  └─────────────────────────────────┘  │                   │
│ 概览       Ctrl+1│                                       │                   │
│ 会话       Ctrl+2│  [吸底保存条 56px / 批量操作条 52px]    │                   │
│ 预设       Ctrl+3│                                       │                   │
│ 设置       Ctrl+4│                                       │                   │
│ ──────────────── │                                       │                   │
│ 日志       Ctrl+J├───────────────────────────────────────┴───────────────────┤
│ ▸ 收起侧栏 Ctrl+B│ LogsDrawer (底部抽屉，默认关闭；Ctrl+J 打开，40vh，        │
│                  │   min(240px, 45vh) ~ 520px；筛选栏 40px + 行式列表 28px)   │
└──────────────────┴───────────────────────────────────────────────────────────┘
  浮层：[CommandPalette 560px 居中 (Ctrl+K)]  [MoodPopover 280px 锚点]  [ToastHost 右下 360px]
  * 注：[锁定] 按钮与 authNeeded 解锁页仅在非 Electron 浏览器调试面板显示。
```

### 对调研结论的 4 处代码事实校偏

以下 4 点在核对现有代码后对 [ux-research.md](./ux-research.md) 做了必要修正，其余结论全部沿用：

| # | 调研原结论 | 实际代码事实 | 本方案修正 |
| --- | --- | --- | --- |
| 1 | 假定窗口最小 `1024×700`，低于 `1100px` 抽屉改覆层（`ux-research.md` L159、L242） | `apps/desktop/src/main.ts:124-127` 固定 `width: 1140, height: 780, minWidth: 880, minHeight: 600`，且本次不动 Electron 外壳 | 必须兼容到 **`880×600`**：`< 1100px` 右抽屉改 `position: fixed` 覆层；`< 1060px` 左栏默认可收起到 `56px`、会话工作台列表收窄到 `216px` 且可折叠；日志底部抽屉最小高改为 `min(240px, 45vh)` 避免在 `600px` 高时压扁主栏 |
| 2 | 改造清单未交代 `GroupPolicyCard` 与 `ProactiveCard` 的新位置（只在现状里提到） | `App.tsx:389-399` 与 `GroupAndProactiveSection.tsx` 承载完整的群白名单、防循环熔断与主动话题/安静时段配置 | 完整保留零功能丢失：概览页展示群策略与主动话题的一句话摘要卡（点击直达编辑）；完整表单迁入「账号详情」第 3 段，单列化并接入 dirty 保护 |
| 3 | 把心情 chip 放进会话工作台单会话标题栏，并更新 sparkline（L12、L175–176） | `control-server.ts:303-321` 的 `/api/accounts/:id/mood` 是**账号级**而非会话级，0 会话时也应可看可调；`history` 最多仅展示 5 条，sparkline 与历史时间轴信息重复 | 心情改为**账号级 Chip**，放概览页头与会话工作台顶栏右侧（显式标注「账号心情」而非贴在单会话 key 旁）；Popover 保留数值/进度条/±10/重置/原因/5 条历史时间轴，不做多余 sparkline |
| 4 | 删除成功后 4s Toast 可带「撤销（Undo）」（L159、L234）；日志轮询「只追加行不重渲染」（L186） | `DELETE /api/accounts/:id` 与 `/api/presets/:id` 立即硬删且 `accountKey` / `llmApiKey` / `preset.apiKey` 只写不回显，前端无原文可还原；`GET /api/logs` 返回无自增 `id` 的最近 200 条切片 | 删除统一用**内联二次确认**说明后果（不做伪 Undo），Toast action 仅用于「查看日志」等真实动作；日志改为**抽屉打开时才 4s 轮询**，用内容指纹 key + `React.memo(LogRow)` 避免未变行重渲染 |

---

## 1. 设计系统

### 文件位置与引入顺序

- **新增**：`apps/jadekaninchen/apps/web/src/styles/tokens.css`（唯一 token 定义文件，包含浅色 `:root` 与深色 `@media (prefers-color-scheme: dark)` 两套完整变量、动效降级与全局可访问性基线）。
- **修改**：`apps/jadekaninchen/apps/web/src/styles.css` — 顶部首行 `@import './styles/tokens.css';`，删除旧文件第 1–65 行的旧变量定义，逐步替换组件样式。

### 双主题 Token 规范（`apps/web/src/styles/tokens.css`）

```css
:root {
  color-scheme: light dark;

  /* ── 1. 颜色（浅色主题） ── */
  --bg-base: #f6f8fb;         /* 应用底色 / 输入框底色 */
  --bg-rail: #f0f3f8;         /* 左栏底色，与主栏形成 1 级色差 */
  --bg-surface: #ffffff;      /* 主内容面板 / 卡片 / 顶栏 / 抽屉 */
  --bg-subtle: #eef2f7;       /* 次级按钮 / 表头 / chip / hover 前底色 */
  --bg-hover: #e6ecf5;        /* 列表行 hover / 次级按钮 hover */
  --bg-elevated: #ffffff;     /* Popover / CommandPalette / Toast */
  --bg-code: #0f141c;         /* 仅用于展开后的日志 raw 与代码片段 */
  --bg-backdrop: rgba(15, 23, 42, 0.28);

  --border-l1: rgba(15, 23, 42, 0.09);  /* 面板分隔线、默认卡片 1px 边 */
  --border-l2: rgba(15, 23, 42, 0.16);  /* 控件边框、次级按钮边 */
  --border-strong: rgba(15, 23, 42, 0.26);

  --text-primary: #17202e;
  --text-secondary: #526074;
  --text-tertiary: #758396;
  --text-inverse: #ffffff;
  --text-code: #e2e8f0;

  --accent: #4c6ef5;
  --accent-hover: #3b5bdb;
  --accent-soft: rgba(76, 110, 245, 0.1);
  --accent-border: rgba(76, 110, 245, 0.34);

  /* 语义状态（前景 / 软底 / 边框） */
  --state-live: #15803d;
  --state-live-bg: rgba(21, 128, 61, 0.11);
  --state-live-border: rgba(21, 128, 61, 0.28);

  --state-syncing: #b45309;
  --state-syncing-bg: rgba(217, 119, 6, 0.12);
  --state-syncing-border: rgba(217, 119, 6, 0.32);

  --state-ready: #1d4ed8;
  --state-ready-bg: rgba(37, 99, 235, 0.11);
  --state-ready-border: rgba(37, 99, 235, 0.28);

  --state-connecting: #4f46e5;
  --state-connecting-bg: rgba(99, 102, 241, 0.11);
  --state-connecting-border: rgba(99, 102, 241, 0.28);

  --state-err: #dc2626;
  --state-err-bg: rgba(220, 38, 38, 0.1);
  --state-err-border: rgba(220, 38, 38, 0.32);

  /* ── 2. 间距刻度（4px 基准） ── */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;

  /* ── 3. 字体与字号 ── */
  --font-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC',
    'Microsoft YaHei', sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Cascadia Mono', monospace;

  --text-xs: 11px;            /* 元数据、快捷键提示、时间戳 */
  --text-sm: 12px;            /* 次要文案、字段 label、日志行 */
  --text-base: 13px;          /* 正文、输入框值、列表主文本 */
  --text-md: 15px;            /* 区块标题、会话顶栏 key */
  --text-lg: 20px;            /* 视图标题、引导步骤标题 */
  --text-xl: 28px;            /* 空状态大标题、首屏数字 */

  --lh-tight: 1.3;
  --lh-base: 1.5;
  --lh-relaxed: 1.65;
  --lh-editor: 1.7;

  /* ── 4. 骨架与控件尺寸 ── */
  --topbar-h: 48px;
  --banner-h: 32px;
  --rail-w: 232px;
  --rail-w-compact: 56px;
  --main-max-w: 860px;
  --form-max-w: 640px;
  --drawer-w-sm: 320px;
  --drawer-w-md: 420px;
  --cmd-w: 560px;
  --popover-w: 280px;
  --toast-w: 360px;
  --control-h: 30px;
  --tab-bar-h: 36px;
  --sticky-bar-h: 56px;
  --row-h-log: 28px;
  --row-h-sm: 32px;
  --row-h-md: 40px;
  --row-h-conv: 52px;
  --row-h-preset: 56px;

  /* ── 5. 圆角 ── */
  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 14px;
  --radius-pill: 999px;

  /* ── 6. 阴影（卡片零阴影，仅浮层使用） ── */
  --shadow-none: none;
  --shadow-popover: 0 6px 20px rgba(15, 23, 42, 0.12), 0 1px 3px rgba(15, 23, 42, 0.08);
  --shadow-drawer: -8px 0 28px rgba(15, 23, 42, 0.12);
  --shadow-drawer-bottom: 0 -8px 28px rgba(15, 23, 42, 0.12);
  --shadow-command: 0 16px 48px rgba(15, 23, 42, 0.2), 0 2px 8px rgba(15, 23, 42, 0.08);
  --shadow-toast: 0 8px 24px rgba(15, 23, 42, 0.14);

  /* ── 7. 层级 z-index ── */
  --z-topbar: 10;
  --z-sticky: 20;
  --z-batch: 25;
  --z-drawer-backdrop: 40;
  --z-drawer: 50;
  --z-popover: 60;
  --z-command: 70;
  --z-toast: 80;

  /* ── 8. 动效时长 ── */
  --dur-fast: 90ms;
  --dur-drawer: 120ms;
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);

  /* ── 9. 焦点环 ── */
  --focus-ring: 2px solid var(--accent);
  --focus-offset: 2px;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg-base: #0d1117;
    --bg-rail: #11161f;
    --bg-surface: #151b23;
    --bg-subtle: #1c2430;
    --bg-hover: #232d3c;
    --bg-elevated: #19212c;
    --bg-code: #090d12;
    --bg-backdrop: rgba(0, 0, 0, 0.52);

    --border-l1: rgba(240, 246, 252, 0.1);
    --border-l2: rgba(240, 246, 252, 0.18);
    --border-strong: rgba(240, 246, 252, 0.28);

    --text-primary: #e6edf3;
    --text-secondary: #9aa7b8;
    --text-tertiary: #738294;
    --text-inverse: #ffffff;
    --text-code: #e2e8f0;

    --accent: #6c8cff;
    --accent-hover: #5878f3;
    --accent-soft: rgba(108, 140, 255, 0.15);
    --accent-border: rgba(108, 140, 255, 0.38);

    --state-live: #4ade80;
    --state-live-bg: rgba(74, 222, 128, 0.14);
    --state-live-border: rgba(74, 222, 128, 0.32);

    --state-syncing: #fbbf24;
    --state-syncing-bg: rgba(251, 191, 36, 0.15);
    --state-syncing-border: rgba(251, 191, 36, 0.34);

    --state-ready: #60a5fa;
    --state-ready-bg: rgba(96, 165, 250, 0.15);
    --state-ready-border: rgba(96, 165, 250, 0.32);

    --state-connecting: #818cf8;
    --state-connecting-bg: rgba(129, 140, 248, 0.15);
    --state-connecting-border: rgba(129, 140, 248, 0.32);

    --state-err: #f87171;
    --state-err-bg: rgba(248, 113, 113, 0.15);
    --state-err-border: rgba(248, 113, 113, 0.34);

    --shadow-popover: 0 8px 24px rgba(0, 0, 0, 0.45);
    --shadow-drawer: -8px 0 32px rgba(0, 0, 0, 0.48);
    --shadow-drawer-bottom: 0 -8px 32px rgba(0, 0, 0, 0.48);
    --shadow-command: 0 20px 56px rgba(0, 0, 0, 0.6);
    --shadow-toast: 0 10px 28px rgba(0, 0, 0, 0.48);
  }
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --dur-fast: 0ms;
    --dur-drawer: 0ms;
  }
}
```

### 强制基础规则（写入 `styles.css` 顶段）

1. **去卡片阴影与渐变**：`.jk-card` 与所有主栏容器强制 `box-shadow: var(--shadow-none)`，背景只用 `--bg-surface` / `--bg-subtle` 与 `1px solid var(--border-l1)` 分层；去掉 `.jk-hero` 与 `.jk-card.highlight` 的线性渐变。
2. **等宽数字**：统计数字、时间戳、日志行、未读数、页签计数统一加 `.jk-num`（`font-variant-numeric: tabular-nums;`）。
3. **统一焦点环**：所有可聚焦控件使用 `:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }`，不再使用 `outline: none` 屏蔽键盘焦点。
4. **Windows 原生 `<select>` 显式配色**：`.jk-select, .jk-select option { background-color: var(--bg-surface); color: var(--text-primary); }`，防止 Windows 深色模式下展开下拉出现白底白字。
5. **非颜色唯一标识**：所有状态 badge 必须同时有圆点 + 文本；心情 chip 同时有 emoji + 文字 + 数值；日志级别同时有左侧 3px 色条 + 文本；图标按钮必须带 `aria-label` 或可见文字标签。

---

## 2. 切片划分

共 **10 片（S1–S10）**，每片控制在 **0.75–1.0 天**，合计 **8.25 天**，每片提交后均保持应用可编译、可运行、无回归。

> **半天可见明显效果策略**：优先落地 **S1 的前半（Token + `TopBar` + `AccountRail` + `AppShell` 四视图分栏，约 0.5 天）**。不改任何业务组件的数据流，先把现有卡片分派到 4 个视图中并去掉渐变 hero 与卡片阴影，半天内整页层级、留白与账号切换动线就会立刻成立。

| 切片 | 名称 | 依赖 | 预计工时 | 累计工时 | 可并行 | 独立交付价值 |
| --- | --- | --- | --- | --- | --- | --- |
| **S1** | 设计 Token + 应用骨架外壳 + 基础原语 | 无 | 0.75 天 | 0.75 天 | — | 告别单列长页，形成顶栏+左栏+四视图壳，补齐 Drawer/Toast/Popover/InlineConfirm 原语，失焦停轮询 |
| **S2** | 顶栏错误状态条、异常抽屉、骨架/空态与 `Ctrl/⌘K` 命令面板 | S1 | 0.75 天 | 1.50 天 | 与 S3 可并行 | 异常可一键下钻、首次加载不闪屏、0 账号有清晰入口、全站键盘加速器就位 |
| **S3** | 首启 3 步引导 + 概览激活清单 | S1 | 1.00 天 | 2.50 天 | 与 S2 可并行 | 5 屏压成 3 步，创建后直达概览+激活清单，不再困在向导 |
| **S4** | 日志 `Ctrl/⌘J` 底部抽屉 | S1, S2 | 0.75 天 | 3.25 天 | 与 S5 可并行 | 移除底部的 280px 黑底框，日志按需轮询、行式展开 raw、分段计数筛选 |
| **S5** | 设置四页签 + 吸底保存 | S1, S2 | 0.75 天 | 4.00 天 | 与 S4 可并行 | 拆分长表单为常规/桌面/运行/成本，人类单位、dirty 保护与吸底保存 |
| **S6** | 账号概览重排 + 左栏多选批量条 + 快速添加复用 | S1, S2, S3 | 0.75 天 | 4.75 天 | — | 概览聚焦核心状态与近期会话，移除常驻全启/全停，新增账号复用引导前 2 步 |
| **S7** | 账号详情四段式（含人格迁入、群策略/主动、凭据与危险区） | S6 | 1.00 天 | 5.75 天 | 与 S8 可并行 | 删掉旧 `AccountsSection`，所有账号级配置收敛一处，密钥只写不显、删除内联确认 |
| **S8** | 预设分组列表 + 420px 编辑抽屉 | S1, S2 | 0.75 天 | 6.50 天 | 与 S7 可并行 | ACP/Direct-LLM 分组三列列表、使用数统计、420px 抽屉折叠环境/超时 |
| **S9** | 会话工作台（列表 + 记忆/摘要/Topics/召回页签） | S1, S2, S7 | 1.00 天 | 7.50 天 | — | 合并会话与记忆编辑，320px 宽文本域、`Ctrl/⌘S` 保存、dirty 切换保护 |
| **S10** | 账号心情 Chip + Popover 与全局收口 | S6, S9 | 0.75 天 | 8.25 天 | — | 心情乐观更新 + 历史时间轴，清理死 CSS、对齐中英文词典、全量 880×600 双主题验收 |

---

## 3. 每片详情

### S1：设计 Token + 应用骨架外壳 + 基础原语（0.75 天）

#### 目标
- 把现有 `1120px` 单列长滚页面替换为固定视口高度的桌面应用壳：`48px` 顶栏 + `232px` 左侧账号与视图导航栏 + 独立滚动单主栏（`max-width: 860px`）。
- 去掉渐变 `.jk-hero` 和卡片阴影/渐变；落地浅色/深色两套完整 Token。
- 在 `ui.tsx` 补齐后续所有切片共用的 5 个零依赖原语（`Drawer`、`ToastHost`、`Popover`、`InlineConfirm`、`Skeleton`）。
- 窗口隐藏或失焦时暂停 4s/5s 轮询，回到前台立即补刷一次，顶栏显示「更新于 HH:MM:SS」。
- 先把现有业务组件原样分派进 4 个视图（`overview` / `conversations` / `presets` / `settings`），不改业务表单行为。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/styles/tokens.css`：双主题 CSS 变量、焦点环与减动效规则。
- **新增** `apps/jadekaninchen/apps/web/src/lib/navigation.ts`：视图类型 `ViewKey = 'overview' | 'conversations' | 'presets' | 'settings'`、`localStorage` + Web 调试模式 `location.hash` 同步纯函数、相对时间与时钟格式化。
- **新增** `apps/jadekaninchen/apps/web/src/lib/use-visibility-poll.ts`：监听 `visibilitychange` + `window.focus/blur` 的轮询 hook（后台暂停、回前台立刻触发一次）。
- **新增** `apps/jadekaninchen/apps/web/src/components/AppShell.tsx`：顶栏 `TopBar` + 左侧 `AccountRail`（含 `< 1060px` 收起态）+ 主栏容器 + `ToastHost` 挂载点。
- **新增** `apps/jadekaninchen/apps/web/src/test/navigation.test.ts`：`navigation.ts` 纯逻辑单测。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：引入 `tokens.css`，新增 `.jk-shell` / `.jk-topbar` / `.jk-rail` / `.jk-main` / `.jk-drawer` / `.jk-toast` / `.jk-popover` / `.jk-confirm-bar` / `.jk-skeleton` 样式，移除卡片阴影与 hero 渐变。
- **修改** `apps/jadekaninchen/apps/web/src/components/ui.tsx`：新增 `Drawer`、`ToastHost`、`Popover`、`InlineConfirm`、`Skeleton`、`Spinner` 与 `CopyBtn` 原语；保留旧 `Card`/`Field`/`Switch`/`Btn`/`StateBadge`/`StateMachineBar` 兼容。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：接入 `AppShell`、`view` 状态、`lastUpdatedAt`、`toasts` 状态与 `useVisibilityPoll`；保留 `!isElectronBridge()` 下的 `authNeeded` 解锁卡与顶栏「锁定面板」按钮。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：新增导航项、更新时间、收起侧栏、复制成功等中英文 key。

#### 组件树变化
```text
Before:
App
  div.jk-root > div.jk-wrap
    header.jk-hero
    p.jk-error / p.jk-notice
    [authNeeded ? Card(authForm) :
      OnboardingWizard?
      AccountsSection
      div.jk-stats + div.jk-grid(ConnectionCard, MoodCard, GroupPolicyCard, ProactiveCard, ConversationsSection, MemoryEditorCard, PersonaEditorCard)
      div.jk-grid(PresetsSection, SettingsCard, LogsCard)
    ]

After:
App
  [authNeeded ? AuthShell(Card(authForm)) :
    AppShell
      TopBar (兔标 · 当前账号快切 · 单一 StateBadge · 更新于 HH:MM:SS · 刷新 · EN/中文 · [锁定*])
      div.jk-shell-body
        AccountRail (账号列表 +「+ 添加账号」 | 四视图导航：概览/会话/预设/设置 | 日志入口占位 | 侧栏折叠)
        main.jk-main > div.jk-main-inner (max-w 860px)
          [view === 'overview']: OnboardingWizard? + AccountsSection + Stats + Connection/Mood/Group/Proactive
          [view === 'conversations']: ConversationsSection + MemoryEditorCard + PersonaEditorCard
          [view === 'presets']: PresetsSection
          [view === 'settings']: SettingsCard + LogsCard (暂留，S4 移出)
      ToastHost (右下角 360px，4s 自动消隐，支持可选 action 按钮)
  ]
```

#### 状态与数据流
- 复用现有接口：`GET /api/status`、`GET /api/presets`、`GET /api/config`、`GET /api/logs`（S1 暂不改日志轮询，S4 移出）、`GET /api/accounts/:id/{conversations,memory,mood,personas,proactive,cost}`。
- 状态新增：
  - `view: ViewKey`（初始读取 `localStorage['jadekaninchen.view']`，浏览器模式优先读 `location.hash` 如 `#/presets`，非法值回落 `'overview'`）。
  - `railCollapsed: boolean`（读取 `localStorage['jadekaninchen.railCollapsed']`；窗口宽 `< 1060px` 时允许自动收起但尊重用户手动展开）。
  - `lastUpdatedAt: number | null`（每次 `refreshCore` 成功写入 `Date.now()`）。
  - `toasts: ToastItem[]`（最多同时显示 3 条，默认 4000ms 自动移除）。
- 轮询策略：4s（core）与 5s（account details）在 `document.hidden === true` 时暂停；`visibilitychange` 恢复可见后立刻执行一次刷新；不引入乐观更新。

#### 空状态 / 加载态 / 错误态
- **空状态**（`status !== null && accounts.length === 0`）：左栏账号区显示「还没有账号」+ 按钮「+ 添加账号」；非引导视图（如切到会话页）主栏提示「请先连接一个账号，再查看会话与记忆。」+「去连接」按钮。
- **加载态**（首次 `status === null && !authNeeded`）：主栏渲染 `Skeleton` 占位，文案 `aria-label="正在加载工作区…"`；后续 4s/5s 轮询静默更新，**严禁**重新渲染骨架屏；刷新按钮点击中仅在按钮内显示 spinner，保留「刷新」文案。
- **错误态**：`/api/status` 返回 401 → 进入 `AuthShell` 解锁页（仅浏览器调试面板）；非 401 网络/服务错误 → 主栏顶部红色提示条显示「无法连接本地后台服务：{message}」+「重试」按钮。

#### 键盘与焦点
- 顶栏按钮、左栏账号项、左栏 4 个视图导航项均使用原生 `<button>`，支持 `Tab` / `Shift+Tab` 顺序遍历，`aria-current="page"` 标注当前视图与当前账号。
- `Drawer` 与 `Popover` 打开时记录 `triggerRef`，关闭（点击遮罩、点关闭按钮或按 `Esc`）后焦点自动归还触发按钮；`Drawer` 内实现 Tab 焦点圈定（focus trap）。
- `Esc` 在 IME 输入法组合中（`e.isComposing === true`）不触发关闭。

#### 验收标准
1. 窗口 `1140×780`（默认）与 `880×600`（Electron 最小）下无横向滚动条；滚动主栏时顶栏（48px）与左栏固定不动。
2. 浅色与深色模式（DevTools `Emulate CSS media feature prefers-color-scheme`）切换时，底色、左栏色、主栏色、边框、状态 badge、原生 `<select>` 下拉均清晰可读，无阴影发灰或白底白字。
3. 刷新页面后保留上次选中的 `view` 与 `selectedAccountId`；切到其他浏览器标签页 10 秒后查看 Network 面板，确认无 `/api/status` 轮询发出，切回瞬间立刻发出 1 次。
4. 浏览器模式访问 `http://127.0.0.1:<port>/` 时，未带 token 正常展示解锁卡，解锁后顶栏可见「锁定面板」按钮；Electron 模式下不显示「锁定面板」。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/navigation.test.ts`（覆盖 `parseViewFromHash`、非法 hash 回落、localStorage 读写兜底、`formatClockTime`）。
- 运行命令（工作目录 `apps/jadekaninchen`）：
  - `node --test apps/web/src/test/navigation.test.ts`
  - `pnpm --filter @jadekaninchen/web run build`
  - `pnpm run test`（重点确认 `security-regressions.test.ts` `#4`、`#4b` 与 `desktop.test.ts` 全绿）

---

### S2：顶栏错误状态条、异常详情抽屉、骨架/空态与 `Ctrl/⌘K` 命令面板（0.75 天）

#### 目标
- 顶栏只保留单一状态 badge；当当前账号存在 `lastError`/`humanError` 时，顶栏正下方出现 32px 红色状态条，点击「详情」拉出右侧 320px 异常/连接抽屉，不再把报错堆满主栏。
- 新增 `Ctrl/⌘K` 命令面板（560px）与全站快捷键分发器（`Ctrl/⌘1..4`、`Ctrl/⌘,`、`Ctrl/⌘B`、`Ctrl/⌘J` 钩子），键盘用户 2 次按键可达任意账号或视图。
- 落地与最终骨架同形的首次加载骨架与无账号单任务空状态（0 账号时不渲染空统计条与空卡片）。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/lib/shortcuts.ts`：跨平台修饰键判定（Windows `Ctrl` / macOS `⌘`）、输入框焦点与 IME `isComposing` 守卫、命令面板模糊过滤纯函数。
- **新增** `apps/jadekaninchen/apps/web/src/components/ErrorBanner.tsx`：32px 红色状态条（错误标题 +「详情」「查看日志」「重试连接」）。
- **新增** `apps/jadekaninchen/apps/web/src/components/ConnectionDrawer.tsx`：右侧 320px 抽屉（4 态管线、`humanError` 分类/标题/建议/raw、服务地址/平台 ID、启动/停止/重启按钮）。
- **新增** `apps/jadekaninchen/apps/web/src/components/CommandPalette.tsx`：560px 居中命令面板（切账号、切 4 视图、添加账号、刷新、开日志、切语言）。
- **新增** `apps/jadekaninchen/apps/web/src/test/shortcuts.test.ts`：快捷键匹配、输入框豁免、命令检索排序单测。
- **修改** `apps/jadekaninchen/apps/web/src/components/AppShell.tsx`：挂载 `ErrorBanner`、顶栏 `Ctrl+K` 触发按钮与状态 badge 点击打开 `ConnectionDrawer`、首次加载骨架屏。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：接入 `CommandPalette`、`connectionDrawerOpen` 状态与全局 `keydown` 监听；无账号时主栏仅渲染引导/空状态（不渲染空 `AccountsSection`）。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-error-banner`、`.jk-cmd-backdrop`、`.jk-cmd-dialog`、`.jk-cmd-item` 样式。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：新增命令面板分组与占位词、错误条文案、骨架无障碍标签。

#### 组件树变化
```text
Before (S1 后):
AppShell
  TopBar
  div.jk-shell-body
    AccountRail
    main.jk-main
  ToastHost

After:
AppShell
  TopBar (点击 StateBadge 打开 ConnectionDrawer；新增 [Ctrl+K] 按钮)
  ErrorBanner? (32px 红色条；点「详情」开 ConnectionDrawer，点「查看日志」触发日志抽屉)
  div.jk-shell-body
    AccountRail (首次加载显示 3 行 Skeleton)
    main.jk-main (首次加载显示 标题+3 行 Skeleton；0 账号显示 EmptyState 或 OnboardingWizard)
    ConnectionDrawer? (320px；<1100px 改 fixed 覆层)
  CommandPalette? (560px 模态搜索面板)
  ToastHost
```

#### 状态与数据流
- 复用接口：`GET /api/status` 中的 `account.runtime.{syncState,lastError,lastErrorAt,humanError,running,platformAccountId,displayName,startedAt,stats}`；抽屉内操作复用 `POST /api/accounts/:id/start` 与 `/stop`（重启 = 顺序 `stop` → `start`）。
- 不新增轮询；命令面板纯客户端过滤 `accounts` + 静态命令列表。
- 关键状态：`connectionDrawerOpen: boolean`、`commandOpen: boolean`、`retryBusy: boolean`。

#### 空状态 / 加载态 / 错误态
- **空状态（0 账号）**：主栏居中空态——标题「还没有账号」，副文「连接你的第一个 MondChat Agent 账号后，会话、记忆与状态会出现在这里。」主按钮「连接第一个账号」（点击进入首启引导）。命令面板搜索无结果时显示「没有匹配的命令或账号，试试输入『设置』『日志』或账号名」。
- **加载态**：首次 `status === null` 时左栏显示 3 行等高 `32px` 骨架、主栏显示 `20px` 标题条 + 3 行 `48px` 骨架；抽屉内点启动/停止/重启时按钮保留原文案 + spinner。
- **错误态**：`ErrorBanner` 显示 `humanError.title`（无 `humanError` 时显示 `lastError` 首行）；若 `ConnectionDrawer` 内启停请求失败，抽屉底部展示内联红字错误并保留抽屉打开。

#### 键盘与焦点
- 全局快捷键（Windows 用 `Ctrl`，macOS 用 `Meta/⌘`，`e.isComposing` 时一律忽略）：
  - `Ctrl/⌘ + K`：打开/关闭 `CommandPalette`（`preventDefault()`）。
  - `Ctrl/⌘ + 1` / `2` / `3` / `4`：分别切到概览 / 会话 / 预设 / 设置（在 `input`/`textarea` 聚焦时仍生效，因带主修饰键）。
  - `Ctrl/⌘ + ,`：进入设置视图。
  - `Ctrl/⌘ + B`：折叠/展开左侧 `AccountRail`。
  - `Ctrl/⌘ + J`：切换日志抽屉（S2 注册分发钩子，S4 正式挂载抽屉）。
  - `Esc`：按优先级依次关闭最上层浮层（`CommandPalette` > `Popover` > `ConnectionDrawer` > `LogsDrawer`），关闭后焦点归还触发元素。
- `CommandPalette` 内：`↑`/`↓` 循环移动高亮项（`aria-activedescendant`），`Enter` 执行选中项并关闭，`Tab` 锁定在对话框内。

#### 验收标准
1. 触发账号连接错误（如填入错误 `account_key` 或断开目标 API）后，顶栏下方立刻出现 `32px` 红色 `ErrorBanner`，不遮挡顶栏按钮；点「详情」右侧滑出 `320px` 抽屉展示 `humanError.title / suggestion / raw`。
2. 窗口宽 `< 1100px`（如 `960×700`、`880×600`）打开 `ConnectionDrawer` 时，抽屉覆盖主栏右侧且带半透明遮罩，主栏不发生三栏挤压变形。
3. 仅用键盘按 `Ctrl+K` → 输入账号名 → `↓` → `Enter` 可切换账号，且焦点平滑回到触发元素；按 `Ctrl+1..4` 可无鼠标切换四个视图。
4. 首次加载（可用 DevTools Slow 3G 或阻塞 `/api/status` 1s 观测）展示与最终结构同形的骨架屏；加载完成后的 4s 轮询不再出现任何骨架闪烁。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/shortcuts.test.ts`（测试 Windows/macOS 修饰键匹配、输入框中普通键不误触发、IME `isComposing` 忽略、命令面板中英文关键词过滤）。
- 运行命令：`node --test "apps/web/src/test/*.test.ts"`、`pnpm --filter @jadekaninchen/web run build`、`pnpm run test`。

---

### S3：首启 3 步引导 + 概览激活清单（1.0 天）

#### 目标
- 把当前 5 张等宽步骤卡平铺的 5 步向导压缩为 **720px 无套卡居中面板、左侧 200px 竖向 3 步轴**（1 连接账号 → 2 运行方式 → 3 确认）。
- 默认选 ACP，工作区路径、API Base、具体预设折叠进「高级设置」；Direct-LLM 的 LLM Key 在步骤 2 内联展开。
- 创建完成后（即使自动连接失败）直接落入该账号概览页，并展示三行「激活清单」（密钥已保存 / 已连接 / 等待第一条消息），彻底告别「创建失败被拉回第 1 步或困在向导里」。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/lib/onboarding-model.ts`：字段校验（名称、密钥、API Base URL 合法性）、激活清单三项状态派生纯函数（输入 `AccountItem` + `conversations.length`）。
- **新增** `apps/jadekaninchen/apps/web/src/components/ActivationChecklist.tsx`：概览页顶部三行激活清单（支持连接失败时内联提供「重试连接 / 查看日志 / 修改配置」，全部就绪后支持「收起清单」并持久化到 `localStorage`）。
- **新增** `apps/jadekaninchen/apps/web/src/test/onboarding-model.test.ts`：步骤校验与清单状态派生单测。
- **修改** `apps/jadekaninchen/apps/web/src/components/OnboardingWizard.tsx`：重写为 3 步 720px 两列面板；支持 `mode?: 'onboarding' | 'quick-add'`（为 S6 复用步骤 1–2 做准备）；`account_key` 旁增加「粘贴」按钮；blur 校验 + 提交聚焦首个错误字段（不预先禁用提交按钮）。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：`onCreated` 改为关闭向导、切换 `selectedAccountId`、切至 `overview`、发 Toast「已创建，正在连接…」（若带 `startError` 则不拦截进主界面，交由顶部 `ErrorBanner` + `ActivationChecklist` 处理）。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-wizard`（720px）、`.jk-wizard-rail`（200px 竖向步骤轴 + 1px 连接线）、`.jk-wizard-body`（420px）、`.jk-wizard-footer`（64px）、`.jk-checklist` 样式；移除旧 `.jk-steps-bar` / `.jk-step-box`。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：更新 3 步引导标题/说明、粘贴按钮、高级设置折叠、激活清单文案（中英双语）。

#### 组件树变化
```text
Before:
OnboardingWizard (Card.highlight.jk-span2)
  div.jk-steps-bar (5 个等宽 jk-step-box 同时展开)
  step 1..5 切换内容 (双列 jk-form)
  p.jk-error

After:
OnboardingWizard (section.jk-wizard, max-w 720px, 无 Card 外壳)
  aside.jk-wizard-rail (200px 竖向 3 步轴：✓ 完成态 / accent 当前态 / tertiary 未来态)
  div.jk-wizard-main (420px)
    header (步骤标题 20px + 说明 12px)
    form (单列，gap 16px)
      [Step 1 连接账号]: 账号名称 + account_key(password +「粘贴」按钮) + <details 高级设置: API Base>
      [Step 2 运行方式]: ACP(默认) / Direct-LLM 卡片 + [Direct-LLM 时内联 LLM Key] + <details 高级设置: 工作区目录 + 选择预设>
      [Step 3 确认]: 配置核对列表 (mono)
    footer.jk-wizard-footer (64px：左「上一步」，右唯一主按钮「继续」/「创建并连接」)

OverviewView 顶部新增:
ActivationChecklist (仅未全部完成且未被手动关闭时显示)
  Row 1: 密钥已保存 (hasAccountKey)
  Row 2: 已连接 (syncState ∈ READY/SYNCING/LIVE；失败时内联「重试连接 / 查看日志 / 修改配置」)
  Row 3: 等待第一条消息 (inboundReceived + outboundSent > 0 || conversations.length > 0)
```

#### 状态与数据流
- 复用接口：
  - 创建前若修改了工作区：`PUT /api/config`（`{ workspaceRoot }`）。
  - 创建账号：`POST /api/accounts`（`{ label, accountKey, presetId, apiBase, llmApiKey, autoStart: true }`）。
  - 激活清单重试连接：`POST /api/accounts/:id/start`。
  - 激活清单状态：完全派生自既有 `GET /api/status` 与 `GET /api/accounts/:id/conversations`（无需新接口、无需额外轮询）。
- 清单收起状态按账号存于 `localStorage['jadekaninchen.checklistDismissed.<accountId>']`。

#### 空状态 / 加载态 / 错误态
- **空状态**：无可选预设时（极端配置被删空），步骤 2 高级区提示「当前没有可用预设，将使用默认 ID `opencode-acp`，创建后可在『预设』页补配。」激活清单第 3 行未收到消息时显示「等待中 · 给这个 Agent 发一条私聊消息即可激活」。
- **加载态**：点击「创建并连接」期间主按钮保持文案「创建并连接」+ 左侧 CSS spinner 并禁用，「上一步」按钮同步禁用；创建成功后主界面弹出 Toast「已创建，正在连接…」。
- **错误态**：
  - 表单校验失败（空名称、空密钥、非法 URL）：在对应字段正下方显示红字错误（如「请填写账号名称」「请粘贴 account_key」），提交时自动 `focus()` 第一个出错字段，**不预先禁用「继续」按钮**。
  - `POST /api/accounts` 返回 400/500（创建前失败）：留在步骤 3，底部展示接口错误文案，按钮恢复可用，可重试或点「上一步」修改。
  - 创建成功但 `startError` 非空（创建后连接失败）：照常进入概览页，顶部 `ErrorBanner` 显示原因，激活清单第 2 行标红「连接失败：{title}」并提供「重试连接」「查看日志」「修改配置」三个按钮。

#### 键盘与焦点
- `Enter` 提交当前步（步骤 1/2 前进，步骤 3 触发创建；焦点在 `<details>` 摘要上时保留原生展开行为，不误提交）。
- `Esc` 在步骤 2/3 时返回上一步；在步骤 1 且 `canDismiss === true`（从主界面「添加账号」进入）时关闭向导。
- 切换步骤后焦点自动移到新步骤的第一个输入控件（步骤 1：账号名；步骤 2：当前选中的运行方式卡片；步骤 3：「创建并连接」按钮）。
- 「粘贴」按钮支持 `navigator.clipboard.readText()`，若浏览器权限拒绝则聚焦到 `account_key` 输入框并提示「请直接按 Ctrl+V 粘贴」。

#### 验收标准
1. 清空账号后启动应用，首屏展示居中 `720px` 3 步面板（无 `Card` 外框与 5 格步骤条），默认选中 ACP，API Base / 工作区 / 预设处于折叠态。
2. 步骤 1 不填内容直接点「继续」，「继续」按钮可点击并在名称与密钥下方出现字段级错误，焦点跳到名称输入框。
3. 填入假密钥完成创建后，页面直接切至该账号概览页，不再停留在向导；顶部出现红色 `ErrorBanner`，激活清单显示「✓ 密钥已保存 / ✕ 连接失败 / ○ 等待第一条消息」，点「重试连接」发起 `POST /api/accounts/:id/start`。
4. 窗口缩至 `880×600` 时，720px 向导完整居中显示，无横向溢出。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/onboarding-model.test.ts`（覆盖步骤 1 校验、错误字段定位、激活清单三态与失败态派生）。
- 运行命令：`node --test "apps/web/src/test/*.test.ts"`、`pnpm --filter @jadekaninchen/web run build`、`pnpm run test`。

---

### S4：日志 `Ctrl/⌘J` 底部抽屉（0.75 天）

#### 目标
- 把日志从页面最底部的 280px 整块黑底装饰框解放出来，变成任意视图下按 `Ctrl/⌘J` 或点左栏底部「日志」即可呼出的底部操作抽屉。
- 日志改为**行式列表**（亮暗双主题自然融入，暗色只用于点击展开后的 raw 块），带按级别计数的分段筛选、自动暂停跟随与单条复制。
- 将 `/api/logs` 从全局 4s `refreshCore` 移出，仅在日志抽屉打开时拉取，降低后台空转开销。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/lib/log-filter.ts`：日志级别计数、过滤、稳定指纹 key 生成（解决 `/api/logs` 无自增 ID 问题）、单条格式化与 `.log` 导出文本生成纯函数。
- **新增** `apps/jadekaninchen/apps/web/src/components/LogRow.tsx`：`React.memo` 单行组件（28px 高，`mono 12 + tabular-nums`，左侧 3px 级别色条，点行展开暗色 raw 块 +「复制这条」）。
- **新增** `apps/jadekaninchen/apps/web/src/components/LogsDrawer.tsx`：底部抽屉（高 `40vh`，`min(240px, 45vh)` ~ `520px`），40px 工具栏（分段级别计数 / 账号下拉 / 搜索框 / 跟随开关 / 导出当前筛选 / 关闭）。
- **新增** `apps/jadekaninchen/apps/web/src/test/log-filter.test.ts`：级别统计、重复时间戳指纹 key、筛选与导出纯逻辑单测。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：从 `refreshCore` 中移除 `/api/logs` 请求；新增 `logsDrawerState: { open: boolean; presetLevel?: LogLevelFilter; presetAccountId?: string }` 与按需 4s 日志轮询；把错误 Toast / `ErrorBanner` / `ActivationChecklist` 的「查看日志」回调接到打开抽屉并预置 `level='error'` + 当前账号。
- **修改** `apps/jadekaninchen/apps/web/src/components/SettingsAndLogsSection.tsx`：移除 `LogsCard` 导出（保留 `SettingsCard` 待 S5 拆）。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-logs-drawer`、`.jk-log-toolbar`、`.jk-segmented`、`.jk-log-row`、`.jk-log-raw` 样式；删除旧 `.jk-log-box` 黑底整框样式。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：新增分段计数、暂停跟随/恢复、复制该条、加载失败文案。

#### 组件树变化
```text
Before:
SettingsView (暂留)
  SettingsCard
  LogsCard (280px 整块黑底 .jk-log-box)

After:
AppShell
  ...
  LogsDrawer? (底部抽屉，任意视图可开)
    div.jk-log-toolbar (40px)
      SegmentedLevelFilter (All N / Error N / Warn N / Info N / Debug N，0 条置灰)
      select (账号筛选)
      input (关键词筛选，按 / 聚焦)
      FollowToggle (跟随中 / 已暂停跟随 · 恢复)
      Btn (导出当前筛选 .log) + Btn (刷新) + Btn (关闭)
    div.jk-log-list (独立滚动，监听 scroll 判断是否离开底部)
      LogRow* (React.memo，28px，时间 76px | 级别 48px+3px色条 | scope 120px | message 自适应)
        [expanded]: pre.jk-log-raw (暗色 --bg-code 块 +「复制这条」按钮)
```

#### 状态与数据流
- 复用接口：`GET /api/logs?limit=200`（选中账号筛选时拼 `&accountId=<id>`）。
- 轮询策略：**仅当 `logsDrawerOpen === true` 且窗口可见时**每 4s 拉取一次；打开瞬间或切换 `accountFilter` 时立刻拉取一次；抽屉关闭时取消定时器。
- 不做乐观更新；`expandedKeys: Set<string>` 按指纹 key 维持展开行，轮询刷新不会自动合上用户正在看的 raw 块。
- 跟随逻辑：当容器 `scrollHeight - scrollTop - clientHeight > 24`（用户向上滚动）时自动将 `following` 置为 `false` 并切换按钮文案为「已暂停跟随 · 恢复」；点击按钮滚动到底部并恢复 `following = true`。

#### 空状态 / 加载态 / 错误态
- **空状态**：
  - 后端返回 0 条日志：「暂无运行日志。启动账号后实时事件会记录在这里。」
  - 有日志但当前级别/关键词无命中：「当前筛选条件下没有匹配日志。」+「清除筛选」按钮。
- **加载态**：抽屉首次打开且 `logs === null` 时显示 5 行 `28px` 骨架；后续 4s 轮询静默更新。
- **错误态**：`/api/logs` 请求失败时，抽屉正文区显示错误提示「拉取日志失败：{message}」+「重试」按钮，工具栏保持可操作。

#### 键盘与焦点
- 任意视图按 `Ctrl/⌘ + J` 开关 `LogsDrawer`（打开时焦点落入抽屉工具栏或搜索框，关闭时焦点归还触发前元素）。
- 抽屉打开且焦点不在输入框时按 `/` 聚焦关键词搜索框。
- 焦点在日志行上按 `Enter` 或 `Space` 展开/收起该行 raw 块；按 `Esc`（若搜索框有内容先清空并保持打开，或直接关闭抽屉——采用：搜索框聚焦时首按 `Esc` 失焦，再按 `Esc` 关闭抽屉；非搜索框聚焦时单按 `Esc` 关闭抽屉）。

#### 验收标准
1. 抽屉关闭时打开 Network 面板观察 12 秒，确认**零次** `/api/logs` 请求；按 `Ctrl+J` 打开抽屉，立刻发出 1 次 `/api/logs`，且顶部出现分段级别计数（如 `All 42 / Error 1 / Warn 3 / Info 38`），数量为 0 的级别呈置灰态。
2. 浅色模式下日志列表为浅底黑字，左侧有 3px 级别色条；点击任意一行后仅展开的 raw 区域呈暗色（`--bg-code`），并出现「复制这条」按钮，点击后弹出 Toast「已复制日志」。
3. 向上滚动日志列表后，「跟随」按钮自动变为「已暂停跟随 · 恢复」，点击后立即滚回最底部。
4. 点击 `ErrorBanner` 或错误 Toast 中的「查看日志」，底部抽屉自动打开并预置 `Error` 筛选与当前账号筛选。
5. `880×600` 窗口下打开日志抽屉，抽屉高度不超过视口 45%，主栏仍保留可见区域与滚动能力。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/log-filter.test.ts`（覆盖级别计数、关键词过滤、同毫秒多条日志指纹唯一性、仅导出当前筛选行）。
- 运行命令：`node --test "apps/web/src/test/*.test.ts"`、`pnpm --filter @jadekaninchen/web run build`、`pnpm run test`。

---

### S5：设置页四分页签 + 吸底保存（0.75 天）

#### 目标
- 把当前双列长表单 `SettingsCard` 拆分为 **常规 / 桌面 / 运行 / 成本** 四页签、单列 `max-width: 640px` 页面。
- 底部增加 `56px` 吸底保存条（左侧「未保存」圆点，右侧「放弃」「保存」），支持 `Ctrl/⌘S` 保存与切换页签/离开视图时的 dirty 内联确认；后台 4s 轮询绝不覆盖未保存草稿。
- 运行参数（`debounceMs`、`chunkPauseMs`、`backlogThresholdMs`）默认折叠进「高级运行参数」，并附人类可读单位（如 `3 秒` / `0.4 秒` / `30 分钟`）与用途解释。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/lib/settings-model.ts`：草稿与服务端 `GlobalConfig` 的 dirty 比较、常见 IANA 时区预设列表与自定义时区判断、毫秒转人类单位格式化、字段合法性校验。
- **新增** `apps/jadekaninchen/apps/web/src/components/SettingsView.tsx`：四页签容器 + 四个子分区组件（`GeneralSection`、`DesktopSection`、`RuntimeSection`、`CostSection`）+ `56px` 吸底操作条。
- **新增** `apps/jadekaninchen/apps/web/src/test/settings-model.test.ts`：dirty 检测、毫秒转人类单位、时区识别与校验单测。
- **删除** `apps/jadekaninchen/apps/web/src/components/SettingsAndLogsSection.tsx`（`LogsCard` 已在 S4 移除，`SettingsCard` 由此片替代）。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：将 `settings` 视图挂载 `SettingsView`；注册视图切换前的 dirty 拦截回调（若设置页 dirty，切走前先出现内联确认条）。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-tabs`（36px 下划线页签）、`.jk-settings-body`（max-w 640px 单列，字段间距 16px，分组间距 24px）、`.jk-sticky-bar`（56px 吸底）、`.jk-cost-bar` 样式。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：新增 4 页签标题、吸底放弃/未保存提示、人类单位说明、非桌面端提示、无账号成本空态文案。

#### 组件树变化
```text
Before:
SettingsCard (Card.jk-span2)
  [Electron 桌面 callout]
  div.jk-form (7 字段双列平铺)
  [Cost callout]
  div.jk-actions (表单最底部保存按钮)

After:
SettingsView (max-w 640px)
  header.jk-page-head (标题「设置」20px + 说明)
  nav.jk-tabs (role="tablist", 36px 下划线：常规 | 桌面 | 运行 | 成本)
  [dirtyConfirmBanner?]: InlineConfirm (「当前页有未保存的设置更改，是否放弃？」[放弃并切换] [留下])
  div.jk-settings-panel (role="tabpanel", 单列 gap 16px)
    [tab === 'general']: 时区(常用 select + 自定义输入) · 默认语言 · 默认 API Base · 工作区根目录(含 Electron 选择目录/恢复默认)
    [tab === 'desktop']: [isElectronBridge() ? 开机自启开关 + 当前版本/检查更新/下载 + 本机 daemon PID/uptime : 浏览器调试模式提示卡]
    [tab === 'runtime']: 简要说明 + <details 高级运行参数: 防抖(人类单位预览) / 分段间隔 / Backlog 阈值>
    [tab === 'cost']: 当前选中账号标签 + 调用次数进度条 + 估算花费进度条（只读，不触发吸底保存条）
  footer.jk-sticky-bar (56px，仅在 general/runtime 且存在修改或保存中可见：左「● 未保存」，右「放弃」「保存」)
```

#### 状态与数据流
- 复用接口：`GET /api/config`、`PUT /api/config`、`GET /api/accounts/:id/cost`；Electron IPC：`setDesktopAutoLaunch`、`checkDesktopUpdates`、`pickDesktopDirectory`、`openExternalUrl`。
- **Dirty 守卫（核心）**：`isDirty = isSettingsDirty(draft, config)`。当 `isDirty === true` 时，`useEffect` 监听 `config` 更新**跳过**覆盖 `draft`；点击「放弃」或保存成功后重新用最新 `config` 同步草稿。
- 桌面页的「开机自启」属于即时生效 OS 开关（沿用现有立即调用 `setDesktopAutoLaunch` + Toast 反馈），不纳入 `PUT /api/config` 的吸底保存条。

#### 空状态 / 加载态 / 错误态
- **空状态**：
  - 成本页在无选中账号或 `cost === null` 时：「当前没有选中的账号，或该账号今日尚无后台模型调用记录。」
  - 桌面页在非 Electron 浏览器调试面板打开时：「当前正通过浏览器调试面板访问；开机自启与版本更新仅在 Jadekaninchen 桌面应用中可用。」下方仍展示只读 daemon PID、版本与运行时长。
- **加载态**：`config === null` 时显示 4 行表单骨架；点击「保存」时按钮保留「保存」文案 + spinner 并禁用；「检查更新」保留现有「正在检查更新…」态。
- **错误态**：
  - 校验错误（空时区、非 `http(s)://` API Base、负数时间）：在对应字段下方标红并聚焦首个错误字段。
  - `PUT /api/config` 失败：保留用户草稿不清空，吸底条上方展示错误提示，并弹出错误 Toast（带「查看日志」）。

#### 键盘与焦点
- 页签条实现标准 ARIA `tablist` / `tab` / `tabpanel`：`←`/`→` 在 4 个页签间移动焦点并切换，`Tab` 进入当前页签第一个表单控件。
- 在 `general` / `runtime` 页签内按 `Ctrl/⌘ + S`（`preventDefault()`）触发保存（仅 `isDirty && !busy` 时提交）。
- 点击「放弃」后焦点回到页面首个可聚焦控件，并清除未保存圆点。

#### 验收标准
1. 进入设置页默认展示「常规」单列（`≤ 640px`），时区下拉提供「Asia/Shanghai、UTC、America/New_York、Europe/London、Asia/Tokyo、自定义…」；选「自定义」后出现自由输入框。
2. 修改默认语言或防抖毫秒数后，底部立刻出现 `56px` 吸底条显示「● 未保存」与「放弃」「保存」按钮；等待 8 秒（经历 2 次 4s 轮询）确认草稿**未被覆盖**。
3. 未保存时点左栏「概览」或切换页签，弹出内联确认条（非 `window.confirm`），点「留下」保留草稿，点「放弃并切换」恢复并跳转。
4. 「运行」页签中防抖/分段/Backlog 默认折叠在「高级运行参数」内，展开后输入 `3000` 旁边实时显示「当前约 3 秒」。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/settings-model.test.ts`（覆盖 dirty 比较、常见/自定义时区解析、`formatDurationHuman(3000) === '3 秒'` / `1800000 === '30 分钟'`、字段校验）。
- 运行命令：`node --test "apps/web/src/test/*.test.ts"`、`pnpm --filter @jadekaninchen/web run build`、`pnpm run test`。

---

### S6：账号概览重排 + 左栏多选批量条 + 快速添加复用（0.75 天）

#### 目标
- 把概览视图收拢为聚焦当前账号的一屏仪表板：激活清单（未完成时）+ 紧凑 4 指标条（`tabular-nums`）+ 连接与只读配置 chip + 群策略/主动话题一句摘要卡 + 最近 5 个活跃会话预览 + 右上「管理账号」入口。
- 去掉主界面常驻的「启动全部 / 停止全部」高危按钮；左栏账号列表支持勾选多选，勾选后底部浮出批量操作条（显示数量、进度 `2/5` 与逐行失败清单）。
- 左栏「+ 添加账号」直接复用 `OnboardingWizard`（步骤 1–2，不再维护第二套 5 字段新增表单）。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/components/OverviewView.tsx`：当前账号概览页（含 `ActivationChecklist`、4 指标条、连接状态管线与启停重启、只读配置 chip、群策略/主动话题摘要卡、近期 5 会话预览）。
- **新增** `apps/jadekaninchen/apps/web/src/components/BatchActionBar.tsx`：勾选 1 个以上账号时底部浮出的操作条（「已选 N 个 · 启动 N / 停止 N / 取消」，支持执行进度与分项错误展开）。
- **新增** `apps/jadekaninchen/apps/web/src/lib/batch-runner.ts`：顺序批量启停执行器纯逻辑（进度回调、单条异常隔离、汇总成功/失败明细）。
- **新增** `apps/jadekaninchen/apps/web/src/test/batch-runner.test.ts`：批量执行进度与部分失败汇总单测。
- **修改** `apps/jadekaninchen/apps/web/src/components/AppShell.tsx`：在 `AccountRail` 账号行左侧加入多选 checkbox（hover 或已有勾选时显式常驻），挂载 `BatchActionBar`；「+ 添加账号」按钮打开 `OnboardingWizard(mode="quick-add")`。
- **修改** `apps/jadekaninchen/apps/web/src/components/OnboardingWizard.tsx`：补齐 `mode="quick-add"`（隐藏顶部「首次启动」大字，标题改为「添加账号」，步骤 2 底部主按钮直接为「创建并连接」，2 步完成）。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：`overview` 视图改挂 `OverviewView`；保留临时跳转至旧账号编辑（下一片 S7 正式替换为 `AccountDetailView`）；点击概览中的近期会话行切到 `conversations` 并选中该 `convKey`。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-overview-grid`、`.jk-config-chips`、`.jk-batch-bar`、`.jk-recent-convs` 样式。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：新增概览摘要、批量进度、快速添加文案。

#### 组件树变化
```text
Before:
App (view === 'overview')
  OnboardingWizard?
  AccountsSection (含常驻启动全部/停止全部 + 内联新增表单 + 当前编辑表单)
  div.jk-stats
  div.jk-grid (ConnectionCard, MoodCard, GroupPolicyCard, ProactiveCard)

After:
AppShell
  AccountRail
    AccountRow* (checkbox + 状态点 + 账号名 + 选中指示)
    Btn (+ 添加账号 → 打开 OnboardingWizard[mode="quick-add"])
  main.jk-main (view === 'overview')
    OverviewView
      PageHeader (账号名 20px + 只读配置 chips[预设/工作方式/人格] + [管理账号] 按钮)
      ActivationChecklist? (未全部就绪时显示)
      StatsStrip (4 列 tabular-nums：会话 / 未读 / 收发 / 今日后台调用)
      ConnectionSummaryBlock (4 态管线 + 启动/停止/重启 +「查看详情」开 ConnectionDrawer)
      PolicySummaryRow (两张紧凑只读摘要：群聊接入策略 + 主动话题与安静时段，各带「配置」跳转账号详情对应段)
      RecentConversationsBlock (最近 5 个活跃会话，点行切到会话工作台并选中)
  BatchActionBar? (勾选账号 >= 1 时底部浮出：已选 N 个 | 启动 N | 停止 N | 取消 | 执行进度 x/y)
```

#### 状态与数据流
- 复用接口：`GET /api/status`、`GET /api/accounts/:id/{conversations,proactive,cost}`、`POST /api/accounts/:id/start`、`POST /api/accounts/:id/stop`、`POST /api/accounts`。
- 新增局部状态：`checkedAccountIds: Set<string>`、`batchProgress: { action: 'start' | 'stop'; done: number; total: number; failures: Array<{ id: string; label: string; error: string }> } | null`。
- 批量启停执行期间依次调用 `POST /api/accounts/:id/{start|stop}`，每完成一个立即递增 `done` 更新进度文字（如 `正在启动 2/5…`），全部结束后调用 `refreshAll()`；若有部分失败，保留批量条展示失败账号明细与「关闭」按钮，不静默吞错。

#### 空状态 / 加载态 / 错误态
- **空状态**：近期会话区 0 条会话时显示「还没有收到消息，给这个 Agent 发一条私聊后会话会出现在这里。」+「刷新」按钮；未选中账号时不渲染 `OverviewView`（由 S2 统一空状态兜底）。
- **加载态**：单账号启停/重启中仅禁用操作按钮并保留文案 + spinner；批量执行中展示「正在启动 2/5…」与禁用操作按钮。
- **错误态**：单账号启停失败弹出错误 Toast（带「查看日志」）；批量部分失败在 `BatchActionBar` 上方展开逐行错误列表（`兔子二号：缺少 account_key`），其余成功账号照常刷新为最新状态。

#### 键盘与焦点
- 左栏账号项的 checkbox 与账号切换按钮各自独立可 `Tab` 到，勾选框有明确 `aria-label="选择账号 {label}"`。
- `BatchActionBar` 出现时不抢占当前焦点（避免中断用户连续勾选）；按 `Esc`（无上层抽屉打开时）可清空勾选并隐藏批量条。
- 近期会话预览行使用 `<button>` 元素，支持 `Tab` + `Enter` 直接跳入会话工作台。

#### 验收标准
1. 概览主栏顶部不再有「启动全部 / 停止全部」常驻按钮，也不再直接平铺 10+ 字段的群策略/主动话题/账号表单。
2. 在左栏勾选 2 个账号后底部浮出 `BatchActionBar` 显示「已选 2 个 · 启动 2 · 停止 2 · 取消」；点击「启动 2」可见进度递增并更新左栏状态点，其中若 1 个失败可按行看到具体原因。
3. 点击左栏「+ 添加账号」进入 2 步快速添加面板（复用 `OnboardingWizard`），创建成功自动切至新账号概览。
4. 点击概览中任意近期会话行，视图切至 `conversations` 并自动定位该会话。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/batch-runner.test.ts`（测试全成功、部分失败隔离、进度递增顺序）。
- 运行命令：`node --test "apps/web/src/test/*.test.ts"`、`pnpm --filter @jadekaninchen/web run build`、`pnpm run test`。

---

### S7：账号详情四段式（含人格迁入、群策略/主动、凭据与危险区）（1.0 天）

#### 目标
- 建立统一的账号配置中心 `AccountDetailView`（从概览页「管理账号」或策略摘要「配置」进入），单列 `max-width: 640px`，按 **基础与运行 / 人格配置 / 群聊与主动策略 / 凭据与危险区** 四段排布。
- 把原 `PersonaEditorCard` 从会话区迁回账号详情，把 `GroupPolicyCard` 与 `ProactiveCard` 完整收敛为单列分组表单。
- 密钥（`account_key`、`llmApiKey`）永远不回显：已存时仅展示「已存（只写不显）」chip +「替换」按钮，点击后才展开空密码框；移除账号改用危险区红边 + 内联二次确认，彻底移除 `window.confirm` 并删除旧 `AccountsSection.tsx`。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/components/AccountDetailView.tsx`：四段式账号详情页（段间 24px + 1px 分隔线，锚点快捷跳转条，吸底保存条）。
- **新增** `apps/jadekaninchen/apps/web/src/components/PersonaSection.tsx`：从 `MemoryAndPersonaSection.tsx` 迁出并重构的人格管理段（去掉 `window.confirm`，改为 `InlineConfirm`）。
- **新增** `apps/jadekaninchen/apps/web/src/lib/account-detail-model.ts`：账号基础+群策略+主动配置 dirty 对比、凭据替换态管理、群号与忽略发送者解析校验。
- **新增** `apps/jadekaninchen/apps/web/src/test/account-detail-model.test.ts`：dirty 检测与凭据只写不显状态机单测。
- **删除** `apps/jadekaninchen/apps/web/src/components/AccountsSection.tsx`。
- **删除** `apps/jadekaninchen/apps/web/src/components/GroupAndProactiveSection.tsx`（功能迁入 `AccountDetailView.tsx`）。
- **修改** `apps/jadekaninchen/apps/web/src/components/MemoryAndPersonaSection.tsx`：移除 `PersonaEditorCard`（仅保留 `MemoryEditorCard` 待 S9 重构）。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：新增 `overviewSubView: 'summary' | 'detail'`（及可选定位段 `detailAnchor?: 'base' | 'persona' | 'policy' | 'credentials'`），切换账号或离开 `overview` 时若详情 dirty 先触发内联确认。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-detail-section`、`.jk-secret-row`、`.jk-danger-zone`（红字 + `1px solid var(--state-err-border)`，无整块红底）样式。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：新增「管理账号」「返回概览」「替换密钥」「取消替换」、四段标题与危险区说明文案。

#### 组件树变化
```text
Before:
AccountsSection (编辑表单 + window.confirm 删除)
GroupPolicyCard (独立卡)
ProactiveCard (独立卡)
PersonaEditorCard (在会话区折叠)

After:
AccountDetailView (max-w 640px，从 OverviewView「管理账号」进入)
  header.jk-page-head (「← 返回概览」+ 账号名 + 子锚点：基础 / 人格 / 群聊与主动 / 凭据与危险区)
  section#sec-base (基础与运行：账号名 · 预设选择 · API Base[mono+复制] · 平台 ID[mono+复制] · 预设 ID[mono+复制])
  section#sec-persona (PersonaSection：选择/新建人格 · Markdown 编辑器 · 保存 / 保存并设为当前 / 模板 / 内联删除确认)
  section#sec-policy
    GroupPolicyBlock (仅 @提及开关 · 群白名单 + 实时生效预览 · 忽略发送者 · 熔断上限 · 冷却分钟)
    ProactiveBlock (开启主动 · 安静时段 · 安静分钟 · 限频参数 · 群主动开关 · 追踪摘要)
  section#sec-credentials
    SecretRow(account_key): [已存(只写不显) chip + 替换按钮 → 点后展开空 password 框]
    SecretRow(llmApiKey): [已存 / 未设置 chip + 替换按钮 → 点后展开空 password 框]
  section.jk-danger-zone (红字标题 + 1px 红边，无整块红底)
    Btn.danger(移除此账号) → 展开 InlineConfirm (「仅删除本地配置，不影响 MondChat 远端账号，本地记忆目录保留」[确认移除] [取消])
  footer.jk-sticky-bar (56px：左侧「● 未保存」，右侧「放弃」「保存」；覆盖基础 + 群策略 + 主动 + 新密钥)
```

#### 状态与数据流
- 复用接口：
  - 基础配置 + 群策略 + 新密钥：`PUT /api/accounts/:id`（仅在用户输入了新 `accountKey`/`llmApiKey` 时携带该字段，保持只写不显）。
  - 主动话题配置：`PUT /api/accounts/:id/proactive`（点击吸底「保存」时，若主动段落有改动则并发/顺序提交两个 PUT，任一失败保留草稿并明确告知哪一段保存失败）。
  - 人格管理：`PUT /api/accounts/:id/personas/:personaId`、`DELETE /api/accounts/:id/personas/:personaId`（人格段自带独立「保存人格 / 保存并设为当前」按钮，与账号表单解耦，避免误覆盖）。
  - 移除账号：`DELETE /api/accounts/:id` → 成功后弹出 Toast「账号已移除」，自动选中剩余第一个账号（无剩余则进入首启空态）。
- **Dirty 守卫**：基础/群策略/主动/凭据任一处 dirty 时，4s/5s 轮询不得覆盖表单草稿。

#### 空状态 / 加载态 / 错误态
- **空状态**：`personas` 列表为空时仅提供「+ 新建人格」与「填入模板」；`platformAccountId` 为空（尚未首次上线）时显示「尚未上线获取」。
- **加载态**：保存中吸底「保存」按钮保留文案 + spinner 并禁用；移除确认中「确认移除」按钮展示 spinner 并禁用取消按钮。
- **错误态**：
  - 账号名为空或 API Base 非法：字段下方标红并聚焦。
  - 保存成功后若改动了密钥或群策略且账号运行中，Toast 提示「账号配置已保存，重启后生效」并附动作按钮「立即重启」（调用 stop+start）。
  - 移除失败：内联确认条下方展示错误文案，不关闭详情页。

#### 键盘与焦点
- 详情页内 `Ctrl/⌘ + S` 保存脏更改；点击「替换」密钥按钮后焦点自动移入新展开的密码框；点击「取消替换」清空输入并归还焦点给「替换」按钮。
- API Base / 平台 ID / 预设 ID 旁的复制按钮为可聚焦 `<button aria-label="复制 {字段名}">`，复制成功临时切换图标/文案为「已复制」1.5s。
- 危险区点击「移除此账号」展开内联确认条后，焦点移至「取消」（防误按 Enter 直接删除）。

#### 验收标准
1. 概览点「管理账号」进入 `AccountDetailView`，单列最大宽 `640px`，可见 4 个清晰分段，底部危险区为红字 + 1px 红边、无整块红底。
2. 已配置密钥的账号进入凭据段时，**不渲染**明文或空输入框，仅显示「已存（只写不显）」与「替换」按钮；点击「替换」后才出现空 `type="password"` 输入框。
3. 修改群白名单或主动话题并点吸底「保存」，刷新页面后新配置持久化生效；修改未保存时切左栏账号弹出内联确认。
4. 点击「移除此账号」展开内联说明「仅删除本地配置，不影响 MondChat 远端账号，本地记忆目录保留」（全程无 `window.confirm`），确认后删除成功并自动切到下一个账号。
5. 全仓库 `apps/web/src` 中不再存在 `AccountsSection.tsx` 与 `GroupAndProactiveSection.tsx`。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/account-detail-model.test.ts`（覆盖多段 dirty 聚合、仅在替换态提交密钥字段、群号清洗）。
- 运行命令：`node --test "apps/web/src/test/*.test.ts"`、`pnpm --filter @jadekaninchen/web run build`、`pnpm run test`。

---

### S8：预设分组列表 + 420px 编辑抽屉（0.75 天）

#### 目标
- 把 5 列密集表格 + 下方十余字段内联表单的 `PresetsSection` 改造成 **ACP / Direct-LLM 两个分组标题的三列列表 + 右侧 420px 编辑抽屉**。
- 每行展示「被 N 个账号使用」（直接由前端 `accounts` 派生，不改后端），删掉冗余的「类型」列。
- 抽屉内把「环境变量 / passEnv / 超时 / 兜底回复」默认折叠进「高级与环境」，`passEnv` 安全提示仅在展开「环境」时出现；删除预设改用行内 `InlineConfirm` 并明确告知当前被 N 个账号使用。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/lib/preset-model.ts`：预设按 `acp` / `direct-llm` 分组、计算各预设被账号使用数、Draft 与 `PresetItem` 互转、字段校验与 `parseEnvLines`。
- **新增** `apps/jadekaninchen/apps/web/src/components/PresetListView.tsx`：分组三列列表（`minmax(0,1.4fr) minmax(0,1.6fr) auto`，行高 56px）+ 行内删除 `InlineConfirm` + 命令/端点复制按钮。
- **新增** `apps/jadekaninchen/apps/web/src/components/PresetDrawer.tsx`：420px 右侧抽屉（基础字段单列 + 折叠「高级与环境」含 `passEnv` 警告 + 吸底保存/取消）。
- **新增** `apps/jadekaninchen/apps/web/src/test/preset-model.test.ts`：分组、使用数统计、env 解析、表单校验单测。
- **删除** `apps/jadekaninchen/apps/web/src/components/PresetsSection.tsx`。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：`presets` 视图改挂 `PresetListView`，传入 `presets` 与 `accounts`。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-preset-group`、`.jk-preset-row`（56px 三列 grid）、`.jk-ellipsis` 样式。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：新增分组标题、「被 {count} 个账号使用」、高危删除提醒、折叠区标题文案。

#### 组件树变化
```text
Before:
PresetsSection (Card.jk-span2)
  div.jk-callout.warn (常驻卡顶的 passEnv 警告)
  table.jk-table (5 列表格 + window.confirm 删除)
  [editorOpen]: div.jk-divider.jk-form (十余字段双列内联展开)

After:
PresetListView
  header.jk-page-head (标题「预设」20px + 右侧主按钮「新建预设」)
  section.jk-preset-group (分组标题：ACP 外部 CLI Agent)
    PresetRow* (56px，三列：名称+一句描述 | 命令/参数单行省略+hover全文+复制 | 使用数 badge + 编辑 + 删除)
      [confirmingDelete]: InlineConfirm (「确认删除预设『{name}』？当前被 {count} 个账号使用。」)
  section.jk-preset-group (分组标题：Direct-LLM 轻量直连)
    PresetRow* (同上，第二列为 Base URL · model)
  PresetDrawer? (420px 右侧抽屉，<1100px 覆层)
    form (单列 gap 16px：ID / 名称 / 类型 / 说明 / 核心命令或 Base URL+Model)
    <details 高级与环境 (默认折叠)>
      [ACP]: passEnv 安全警告 callout + cwd + passEnv + extraEnv + 超时 + 兜底开关
      [Direct-LLM]: apiKeyEnv + apiKey(已存只写不显+替换) + timeoutMs
    footer.jk-sticky-bar (取消 / 保存预设)
```

#### 状态与数据流
- 复用接口：`GET /api/presets`、`POST /api/presets`（upsert）、`DELETE /api/presets/:id`。
- 使用数派生：`usageMap = countPresetUsage(accounts)`（纯前端计算，无需新接口）。
- 抽屉内编辑独立持有 `draft` 状态，不受后台 4s `presets` 轮询影响；保存成功关闭抽屉、刷新列表并弹出 Toast「预设已保存」；保存失败**不关抽屉**、标红字段、恢复保存按钮可用。

#### 空状态 / 加载态 / 错误态
- **空状态**：某一分组下无预设时，该分组显示一行柔和空态「暂无此类型预设，点击右上角『新建预设』添加。」（若全部预设为空则显示居中空态 +「新建第一个预设」主按钮）。
- **加载态**：抽屉保存中按钮保留「保存预设」文案 + spinner 并禁用；行内删除中确认按钮显示 spinner。
- **错误态**：
  - 校验失败（缺 ID、名称、ACP 缺命令、Direct-LLM 缺 Base URL 或 Model）：字段正下方标红并聚焦首个错误字段，不预先禁用保存按钮。
  - 接口返回错误：抽屉底部显示红字错误，抽屉保持打开，草稿不丢失。

#### 键盘与焦点
- 列表每行「编辑」「删除」「复制命令」均为独立 `<button>`，可顺序 `Tab` 访问。
- 点击「编辑」或「新建预设」打开 420px 抽屉，焦点移至首个可编辑字段（新建为 `ID`，编辑为 `名称`），抽屉内焦点圈定；`Ctrl/⌘ + S` 保存；`Esc`（若草稿有修改则弹出抽屉内联确认，否则直接关闭并归还焦点给触发按钮）。

#### 验收标准
1. 预设页显示「ACP」与「Direct-LLM」两个分组标题，无 5 列表格与「类型」列，每行 56px 展示名称+描述、单行省略命令/端点（hover `title` 显示全文 + 可复制）、`被 N 个账号使用` 与编辑/删除。
2. 列表页顶部不再常驻黄色 `passEnv` 警告条；打开 ACP 预设抽屉后，默认只看到基础字段，展开「高级与环境」时才看到 `passEnv` 警告与环境变量字段。
3. 删除正在被账号使用的预设时，行内展开 `InlineConfirm` 明确标出「当前被 1 个账号使用」，无 `window.confirm`。
4. 在 `880×600` 窗口下打开 420px 抽屉时，抽屉以固定覆层贴右显示，内部滚动正常，吸底保存条可见。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/preset-model.test.ts`（覆盖分组、账号使用数统计、env 文本解析、ACP/Direct-LLM 必填校验）。
- 运行命令：`node --test "apps/web/src/test/*.test.ts"`、`pnpm --filter @jadekaninchen/web run build`、`pnpm run test`。

---

### S9：会话工作台（列表 + 记忆/摘要/Topics/召回页签）（1.0 天）

#### 目标
- 把分散的 `ConversationsSection`（5 列表格）与 `MemoryEditorCard`（下拉框 + 并排两个 200px 窄文本域 + details）合并为一个高效率的**会话工作台**：左侧 `260px` 会话列表 + 右侧自适应编辑器（`max-width: 720px`）+ 4 个下划线页签（`记忆` / `摘要` / `Topics` / `召回`）。
- 记忆与摘要各自独占一页签，正文 `textarea` 增高至 `min-height: 320px`（`mono 12.5/1.7`），支持 `Ctrl/⌘S` 保存；切会话或切视图时若存在未保存草稿，弹出内联确认条「放弃 / 留下」。
- 在 `< 1060px`（含 `880×600` 最小窗口）时自动将列表收窄至 `216px` 并提供「收起列表」切换，保障右侧编辑区充裕宽度。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/lib/memory-model.ts`：会话列表合并（runtime 会话 + 仅存在于磁盘记忆的会话键）、会话 key 中段省略函数（如 `dm:1000…0004`）、相对时间文案（如「3 分钟前」）、记忆/摘要 dirty 判定。
- **新增** `apps/jadekaninchen/apps/web/src/components/ConversationWorkbench.tsx`：左 `260px` 列表（52px 行高 + 底部自定义会话键入口）+ 右侧详情顶栏（48px）+ dirty 切换拦截条 + `MemoryTabs`。
- **新增** `apps/jadekaninchen/apps/web/src/components/MemoryTabs.tsx`：36px 下划线页签条 + 记忆编辑器 + 摘要编辑器 + Topics（40px 可折叠行 + 只读 `archive.md` 折叠）+ 召回搜索面板（36px 结果行 + 空态可点示例词）。
- **新增** `apps/jadekaninchen/apps/web/src/test/memory-model.test.ts`：会话列表合并排序、中段省略、相对时间与 dirty 判定单测。
- **删除** `apps/jadekaninchen/apps/web/src/components/ConversationsSection.tsx`。
- **删除** `apps/jadekaninchen/apps/web/src/components/MemoryAndPersonaSection.tsx`。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：`conversations` 视图改挂 `ConversationWorkbench`，接入 `requestedMemoryConv` 选中联动与视图切换 dirty 拦截。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-workbench`、`.jk-conv-list`（260px / `<1060px` 216px）、`.jk-conv-row`（52px + 选中左侧 2px accent 竖线）、`.jk-editor-area`（`min-height: 320px; font: 12.5px/1.7 var(--font-mono)`）、`.jk-topic-row`（40px）、`.jk-recall-row`（36px）样式。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：新增工作台空态、相对时间、页签名称、示例召回词、dirty 切换确认文案。

#### 组件树变化
```text
Before:
App (view === 'conversations')
  ConversationsSection (5 列表格，点「编辑记忆」平滑滚到下方)
  MemoryEditorCard (select 选会话 + 并排两个 200px textarea + 召回 + archive/topics details)

After:
ConversationWorkbench
  aside.jk-conv-list (260px; <1060px 可收窄至 216px 或折叠)
    div.jk-conv-list-head (会话总数 + 刷新 + [窄屏折叠按钮])
    ul (每行 52px：首行 [私聊/群聊 badge] + key 中段省略[mono 12]；次行 相对时间 + 未读/思考中/Backlog badge；选中行左 2px accent 竖线)
    form.jk-conv-custom (紧凑底部输入：手动打开指定会话键，如 dm:100000004)
  section.jk-conv-detail (max-w 720px)
    header.jk-conv-detail-head (48px：convKey[mono 15] + seq/原话数 + ACP Session 复制 badge + [账号心情 chip 占位，S10 填入] + 保存按钮[含未保存圆点])
    [dirtyPrompt?]: InlineConfirm (「当前会话有未保存的记忆更改，是否放弃？」[放弃修改] [留下编辑])
    MemoryTabs
      nav.jk-tabs (36px 下划线：记忆 | 摘要 | Topics (N) | 召回)
      [tab === 'memory']: textarea.jk-editor-area (min-h 320px, MEMORY.md)
      [tab === 'summary']: textarea.jk-editor-area (min-h 320px, summary.md)
      [tab === 'topics']: 40px 可折叠行列表 (topics/*) + 底部 archive.md 只读折叠行
      [tab === 'recall']: 搜索框(Enter 提交) + 36px 结果行(左 source badge / 中正文 / 右 score tabular-nums) + 空态可点示例词
```

#### 状态与数据流
- 复用接口：
  - 列表：`GET /api/accounts/:id/conversations` + `GET /api/accounts/:id/memory`（继续复用 `App.tsx` 5s 账号详情轮询，仅更新列表元数据，**绝不**触发重新加载当前编辑中的 `memoryMd` / `summaryMd`）。
  - 加载文件：`GET /api/accounts/:id/memory/:convKey`。
  - 保存文件：`PUT /api/accounts/:id/memory/:convKey`（`{ memoryMd, summaryMd }`）——**不做乐观更新**，请求期间禁用保存按钮 + spinner，保存成功后用返回值回填并清 dirty + 弹 Toast「记忆已保存，FTS5 索引已重建」。
  - 召回测试：`GET /api/accounts/:id/memory/:convKey/recall?q=...&limit=8`。
- 切换账号时清空当前会话草稿并自动选中新账号第一个会话。

#### 空状态 / 加载态 / 错误态
- **空状态**：
  - 账号无任何会话与记忆：「这个账号还没有会话，收到第一条消息后会自动出现。」+「刷新」按钮（左下仍保留手动输入会话键入口）。
  - Topics 页签无 topic 且无 archive：「这个会话还没有沉淀专题或归档记录。」
  - 召回页签未搜索 / 无结果：「输入关键词测试 FTS5 记忆召回」/「没有命中相关记忆片段，试试点击示例词：」，下方提供可一键点击检索的示例词 chip：「咖啡」「工作」「生日」。
- **加载态**：
  - 首次加载会话列表：左列渲染 5 行 `52px` 骨架。
  - 切换会话加载记忆文件：右侧编辑区渲染标题 + 5 行正文骨架，期间屏蔽编辑。
  - 保存记忆中：按钮保持「保存记忆」文案 + spinner 并禁用。
- **错误态**：
  - 加载某会话记忆失败：右侧编辑区显示「加载会话记忆失败：{message}」+「重试」按钮。
  - 保存失败：**保留已编辑草稿绝不丢失**，顶部展示红字错误并弹出错误 Toast（带「查看日志」），保存按钮恢复可用。

#### 键盘与焦点
- 在记忆或摘要编辑器内按 `Ctrl/⌘ + S`（`preventDefault()`）触发保存。
- 左侧会话列表支持 `↑`/`↓` 切换焦点，`Enter` 选中会话（若有 dirty 先弹出内联确认条并把焦点移到「留下编辑」）。
- 页签条支持 `←`/`→` 切换 4 个页签；召回输入框 `Enter` 直接提交检索（IME `isComposing` 时不提交）。

#### 验收标准
1. 进入「会话」视图即见左 `260px` 会话列表 + 右侧「记忆」编辑器，不再出现 5 列会话表格与并排两个 200px 窄文本框。
2. 编辑 `MEMORY.md` 后顶部「保存」按钮旁出现未保存圆点，按 `Ctrl+S` 发起 `PUT /api/accounts/:id/memory/:convKey`，期间按钮带 spinner 且禁用，成功后 Toast 提示并消除圆点。
3. 存在未保存内容时点击另一会话或左栏「设置」，出现内联确认条（无 `window.confirm`），选「留下编辑」草稿完好。
4. 切到「召回」页签，输入无结果关键词后点击示例词 chip「咖啡」可自动填入并触发检索；结果行高 36px，左侧 source badge、右侧对齐 score 数字。
5. `880×600` 窗口下列表收窄且可折叠，折叠后编辑区完整展开无截断。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/memory-model.test.ts`（覆盖 runtime + 磁盘会话去重合并、长 key 中段省略、相对时间分段、dirty 判定）。
- 运行命令：`node --test "apps/web/src/test/*.test.ts"`、`pnpm --filter @jadekaninchen/web run build`、`pnpm run test`。

---

### S10：账号心情 Chip + Popover 与全局收口（0.75 天）

#### 目标
- 移除旧 `MoodCard`，落地**账号级心情 Chip + 280px Popover**（挂在概览页头与会话工作台顶栏右侧，显式标为「账号心情」避免误导为单会话心情）。
- 心情保存采用**乐观更新**（即时更新 chip 表情/文案/数值与进度条，失败自动回滚并弹出错误 Toast）。
- 全局收口：清理所有已废弃的旧 CSS 类与死代码，校验中英文双语字典 `zh`/`en` 键 100% 一致，完成双主题 + `880×600` / `1140×780` + 纯键盘全路径终验。

#### 文件清单
- **新增** `apps/jadekaninchen/apps/web/src/lib/mood-model.ts`：与后端 `packages/companion/src/mood-service.ts` 对齐的 `clampMood`（5–100）、`moodLevelOf`（85/70/50/35 阈值）与乐观快照构造纯函数。
- **新增** `apps/jadekaninchen/apps/web/src/components/MoodPopover.tsx`：触发器 Chip（emoji + 文字 + 数值，带 `aria-haspopup="dialog"`）+ 280px `Popover`（数值+文案+`toneTag`+横条、`+10`/`−10`/`重置`、滑杆+数字框、原因输入、保存、最近 5 条历史竖线时间轴）。
- **新增** `apps/jadekaninchen/apps/web/src/test/mood-model.test.ts`：阈值对齐与乐观回滚逻辑单测 + 中英文词典 key 完整对齐校验测试。
- **删除** `apps/jadekaninchen/apps/web/src/components/ConnectionAndMoodSection.tsx`（`ConnectionCard` 已由 S2 抽屉 + S6 概览替代，`MoodCard` 由此片替代）。
- **修改** `apps/jadekaninchen/apps/web/src/components/OverviewView.tsx`：在页头配置 chip 旁挂载 `MoodPopover`。
- **修改** `apps/jadekaninchen/apps/web/src/components/ConversationWorkbench.tsx`：在详情顶栏右侧挂载 `MoodPopover`（带「账号心情」tooltip/前缀说明）。
- **修改** `apps/jadekaninchen/apps/web/src/App.tsx`：将 `moodData` 乐观更新 + 失败回滚逻辑下传给 `MoodPopover`。
- **修改** `apps/jadekaninchen/apps/web/src/styles.css`：新增 `.jk-mood-chip`、`.jk-mood-popover`（280px）、`.jk-mood-timeline`（5 条竖线时间轴）样式；删除废弃的 `.jk-hero*`、`.jk-account*`、`.jk-steps-bar`、`.jk-log-box`、`.jk-table*` 死规则。
- **修改** `apps/jadekaninchen/apps/web/src/locale/index.ts`：补齐并清理废弃词条，确保 `zh` 与 `en` 键集严格相等。

#### 组件树变化
```text
Before:
ConnectionAndMoodSection (ConnectionCard + MoodCard 常驻卡片)
OverviewView / ConversationWorkbench (无心情 chip)

After:
OverviewView.PageHeader / ConversationWorkbench.Header
  MoodPopover
    button.jk-mood-chip (emoji + 等级文案 + 数值，如「🙂 心情不错 72」)
    Popover (280px，锚定在 chip 下方)
      div.jk-mood-summary (emoji + 等级 + value/100 + toneTag + 进度条)
      div.jk-actions ([+10] [−10] [重置 60])
      div.jk-mood-form (range 滑杆 + number 框 + 原因输入 + [保存])
      ol.jk-mood-timeline (最多 5 条历史竖线时间轴：时间 · ±delta → value · 原因)
```

#### 状态与数据流
- 复用接口：`GET /api/accounts/:id/mood`、`POST /api/accounts/:id/mood`（`{ value, reason }`）。
- **乐观更新**：
  1. 用户点 `+10` / `−10` / `重置` 或「保存」时，先快照当前 `prevMoodData`。
  2. 立刻用 `buildOptimisticMood(prevMoodData, nextVal, reason)` 更新 `moodData`（Chip 与进度条 0ms 响应）。
  3. 发起 `POST /api/accounts/:id/mood`；成功后触发一次 `refreshAccountDetails(accountId)` 同步服务端时间戳与真实历史；失败则立刻回滚 `setMoodData(prevMoodData)` 并弹出错误 Toast「更新心情失败：{message}」。

#### 空状态 / 加载态 / 错误态
- **空状态**：`history.length === 0` 时时间轴区域显示「还没有心情变化记录。」；`moodData === null` 时 chip 显示默认「😐 平平常常 60」。
- **加载态**：Popover 内点击保存或快捷按钮后，仅给当前触发按钮加轻微忙碌态防连点，Chip 已乐观反映目标值。
- **错误态**：请求失败自动回滚 Chip 数值到旧值，Popover 内显示红字错误并弹出错误 Toast（带「查看日志」），Popover 保持打开方便重试。

#### 键盘与焦点
- 心情 Chip 为原生 `<button aria-expanded={open} aria-haspopup="dialog" aria-label="账号心情：{label} {value}/100">`，按 `Enter`/`Space` 打开 Popover，焦点移至 `+10` 按钮。
- Popover 内 `Tab` 循环遍历快捷按钮 → 滑杆 → 数值框 → 原因输入 → 保存；原因输入框按 `Enter` 提交保存；按 `Esc` 或点击外部关闭 Popover 并将焦点归还心情 Chip。

#### 验收标准
1. 概览页头与会话工作台顶栏均可看到心情 Chip（同时显示 emoji + 中文/英文等级 + 数字，不只靠颜色）；鼠标悬停或展开标题明确标注为「账号心情」。
2. 断网或模拟 `/mood` 返回 500 时点击 `+10`：Chip 瞬间变 `+10`，请求失败后立即回滚回原值并出现错误 Toast。
3. 正常保存后，Chip 与下方 5 条竖线历史时间轴立刻包含刚提交的变化与原因。
4. 运行词典对齐单测通过；全站浅/深双主题下在 `880×600`、`1140×780`、`1440×900` 三个视口截图核验无横向溢出、无截断、无遗留渐变 hero 或整块黑底日志框。

#### 测试与验证命令
- 新增单测：`apps/web/src/test/mood-model.test.ts`（覆盖 `clampMood`/`moodLevelOf` 与后端阈值一致、乐观快照生成与失败回滚、`DICTS.zh` 与 `DICTS.en` key 集合 100% 相等断言）。
- 运行命令：
  - `node --test "apps/web/src/test/*.test.ts"`
  - `pnpm --filter @jadekaninchen/web run typecheck`
  - `pnpm --filter @jadekaninchen/web run build`
  - `pnpm run test`

---

## 4. 需要新增/改动的后端接口

**无。**

本方案全部 10 个切片均 100% 建立在现有 `apps/daemon/src/control-server.ts` 已暴露的本地控制面 HTTP 接口与 `apps/desktop/src/preload.cts` 既有 Electron IPC 桥上，不需要新增或修改任何后端接口、鉴权规则或 Electron IPC 通道。

以下为现有能力复用对照，供施工者核对，避免误改后端：

| 新界面需求 | 复用的现有接口 / IPC | 前端派生说明 |
| --- | --- | --- |
| 账号列表、状态机、错误、`hasAccountKey`、统计、版本/PID | `GET /api/status` | 激活清单第 1/2/3 项直接派生自 `hasAccountKey`、`runtime.syncState`、`runtime.stats` |
| 创建账号（3 步引导 / 快速添加） | `PUT /api/config` + `POST /api/accounts`（`autoStart: true`） | 返回 `startError` 时照常进入概览，由 `ErrorBanner` + 清单承接 |
| 账号启停、重启、批量启停 | `POST /api/accounts/:id/start`、`/stop` | 重启沿用先 `stop` 后 `start`；批量由前端 `batch-runner` 顺序执行并回报进度 |
| 账号详情编辑与移除 | `PUT /api/accounts/:id`、`DELETE /api/accounts/:id` | 密钥字段仅在用户点「替换」并输入非空值时提交 |
| 群聊白名单与主动话题 | `PUT /api/accounts/:id`、`GET/PUT /api/accounts/:id/proactive` | 收纳进账号详情第 3 段，零改动接口 |
| 人格增删改与激活 | `GET /api/accounts/:id/personas`、`PUT/DELETE .../personas/:pid` | 迁入账号详情第 2 段 |
| 预设分组列表、使用数、编辑、删除 | `GET/POST /api/presets`、`DELETE /api/presets/:id` | 「被 N 个账号使用」由前端遍历 `status.accounts` 计算 |
| 会话列表、记忆/摘要读写、Topics/Archive、召回 | `GET /api/accounts/:id/conversations`、`GET /memory`、`GET/PUT /memory/:key`、`GET /memory/:key/recall` | 合并 runtime 与磁盘 memory 会话键 |
| 账号心情乐观更新与历史 | `GET/POST /api/accounts/:id/mood` | 前端用与 `mood-service.ts` 一致的 5–100 / 85-70-50-35 阈值做乐观渲染 |
| 全局设置与后台成本 | `GET/PUT /api/config`、`GET /api/accounts/:id/cost` | 运行参数毫秒值由前端换算展示人类单位 |
| 日志抽屉按需拉取与导出 | `GET /api/logs?limit=200&accountId=...` | 抽屉打开时才轮询；级别计数、关键词过滤、指纹 key 与 `.log` 导出全在前端完成 |
| 桌面端开机自启、更新、选目录、外链 | `window.jkDesktop.{getAppMeta,setAutoLaunch,checkForUpdates,pickDirectory,openExternal}` | 非 Electron 环境自动降级，保持 Web 调试面板完整可用 |

---

## 5. 测试计划

### 零新增依赖测试策略

`apps/web/package.json` 未安装 Vitest/jsdom/Testing Library，且仓库运行在 **Node v22.19+**（原生支持 `.ts` 类型剥离 + `node:test`）。为遵守不膨胀依赖的约束，采用三层验证：

1. **纯 TS 视图模型与逻辑单测（`node --test`）**：把状态派生、校验、dirty 守卫、快捷键分发、日志指纹与筛选、批量执行器、词典对齐全部抽进 `apps/web/src/lib/*.ts`，用与 `daemon`/`desktop` 一致的 `node:test` + `node:assert/strict` 编写 `apps/web/src/test/*.test.ts`。
   - 注意：`apps/web/tsconfig.json` 已开启 `"allowImportingTsExtensions": true` 与 `"noEmit": true` 且 `"include": ["src"]`。`src/test/*.test.ts` 引用 `../lib/*.ts` 时显式带 `.ts` 后缀，即可同时通过 `tsc --noEmit` 与 Node 22 原生 `node --test "apps/web/src/test/*.test.ts"`（零额外依赖）；Vite 仅打包 `main.tsx` 引用图，不会把 `src/test/` 打入 `dist/`。
2. **构建与全仓回归测试**：每片合入前必须跑完类型检查、Vite 构建与既有 `daemon`/`desktop` 安全回归测试（`security-regressions.test.ts` `#4`/`#4b` 会实际验证打包后的 `apps/web/dist/index.html` 与资源文件）。
3. **双主题 + 视口 + 键盘手工验收**：每片在默认窗口（`1140×780`）与 Electron 最小窗口（`880×600`）下各验一次浅/深主题与键盘可达性。

### 分片测试清单与命令

工作目录均为 `apps/jadekaninchen`：

| 切片 | 新增/更新测试文件 | 重点覆盖断言 | 必跑命令 |
| --- | --- | --- | --- |
| **S1** | `apps/web/src/test/navigation.test.ts` | hash/storage 视图恢复、非法值回落、时钟格式 | `node --test apps/web/src/test/navigation.test.ts` + `pnpm --filter @jadekaninchen/web run build` + `pnpm run test` |
| **S2** | `apps/web/src/test/shortcuts.test.ts` | Ctrl/⌘ 平台识别、输入框豁免、IME 组合态豁免、命令过滤 | `node --test "apps/web/src/test/*.test.ts"` + `pnpm --filter @jadekaninchen/web run build` + `pnpm run test` |
| **S3** | `apps/web/src/test/onboarding-model.test.ts` | 3 步字段校验、首错误字段顺序、激活清单三态与连接失败态 | 同上 |
| **S4** | `apps/web/src/test/log-filter.test.ts` | 级别计数、0 条置灰、同毫秒指纹 key 唯一、导出仅含筛选集 | 同上 |
| **S5** | `apps/web/src/test/settings-model.test.ts` | dirty 判定、毫秒转人类单位、时区预设/自定义、URL 校验 | 同上 |
| **S6** | `apps/web/src/test/batch-runner.test.ts` | 批量顺序执行、进度回调、部分失败不中断其余账号 | 同上 |
| **S7** | `apps/web/src/test/account-detail-model.test.ts` | 多段 dirty 聚合、未点替换绝不提交空密钥、群号清洗 | 同上 |
| **S8** | `apps/web/src/test/preset-model.test.ts` | ACP/Direct-LLM 分组、使用数统计、env 行解析、必填校验 | 同上 |
| **S9** | `apps/web/src/test/memory-model.test.ts` | runtime+磁盘会话合并去重、长 key 中段省略、相对时间、dirty | 同上 |
| **S10** | `apps/web/src/test/mood-model.test.ts` | 与 `mood-service.ts` 阈值一致、乐观快照与回滚、`zh`/`en` 词典键 100% 对齐 | `node --test "apps/web/src/test/*.test.ts"` + `pnpm run typecheck` + `pnpm run test` |

### 终验手工核对矩阵（S10 收口必过）

| 维度 | 检查项 |
| --- | --- |
| **视口** | `880×600`（Electron 最小）、`1140×780`（默认）、`1440×900`（宽屏）均无横向滚动条、无按钮截断 |
| **主题** | 浅色 & 深色（`prefers-color-scheme`）下所有状态 badge、输入框、Windows 原生 `<select>`、展开 raw 块均清晰可读 |
| **双运行态** | Electron 桌面端（无解锁卡、无锁定按钮、开机自启/更新/选目录正常）；浏览器调试面板（未解锁显示解锁卡、解锁后有「锁定面板」、hash 同步正常） |
| **纯键盘** | 不碰鼠标完成：`Ctrl+K` 切账号 → `Ctrl+1..4` 切视图 → `Ctrl+J` 开关日志 → `/` 搜日志 → `Esc` 关闭抽屉 → `Ctrl+S` 保存设置/记忆 |
| **无回归** | `apps/web/index.html` 保留标题 `Jadekaninchen 本地控制面` 与 `<div id="root"></div>`；无内联 `onclick`/`onchange`；`apps/desktop/src/**` 与 `apps/daemon/src/**` 零改动 |

---

## 6. 风险与回滚

### 施工最易踩的三大坑与防线

1. **坑 1：4s/5s 后台轮询覆盖用户正在编辑的草稿**
   - **风险**：`App.tsx` 每 4s 拉 `status/presets/config`、每 5s 拉账号详情。旧组件直接用 `useEffect` 同步服务端数据，未加 dirty 锁时一旦后台刷新或账号 `updatedAt` 变化就会清空用户未保存输入。
   - **防线**：S1 起引入 `useVisibilityPoll`（窗口隐藏即停）；S5/S7/S8/S9 所有表单统一实现「`isDirty === true` 时忽略轮询回填」，并配单元测试覆盖。
2. **坑 2：误伤安全回归测试或浏览器调试面板分支**
   - **风险**：`security-regressions.test.ts` 硬断言 `apps/web/dist/index.html` 包含 `Jadekaninchen 本地控制面` 与 `<div id="root"></div>` 且不含内联事件；`desktop.test.ts` 锁死 `preload.cjs` 与 `main.ts` 契约；重写 `AppShell` 时容易遗漏 `!isElectronBridge()` 下的 `authNeeded` 解锁流与「锁定面板」按钮。
   - **防线**：不动 `apps/web/index.html`、不动 `apps/desktop/**`、不动 `apps/daemon/**`；S1 即把 `AuthShell` 作为 `App` 顶层分支显式保留，每片必跑 `pnpm run test`。
3. **坑 3：Windows `880×600` 窄屏挤压 + 原生 `<select>` 暗色白底 + 中文 IME 误触快捷键**
   - **风险**：Electron 下限是 `880×600` 而非 `1024×700`，三栏并排或固定 `280px` 日志抽屉会压扁编辑区；Windows 下原生 `<option>` 未显式配色在深色模式会白底白字；中文输入法选词按 `Enter`/`Esc` 若未判断 `e.isComposing` 会误提交向导或误关抽屉。
   - **防线**：S1 在 `tokens.css` 与 `styles.css` 全局兜底 `<select>/<option>` 配色与 `<1100px`/`<1060px` 断点；S2 在 `shortcuts.ts` 统一拦截 `e.isComposing || e.keyCode === 229`。

### 其他技术风险与回滚方式

- **轮询并发乱序**：快速切换 `selectedAccountId` 时，前一个账号的慢请求可能晚于新账号返回，导致旧账号会话/心情串台。
  - **防线**：在 `App.tsx` 的 `refreshAccountDetails` 中引入自增请求序号 `accountReqSeqRef`（或 `AbortController`），返回时比对 `seq !== accountReqSeqRef.current` 直接丢弃过期响应。
- **回滚策略**：
  - 每个切片（S1–S10）保持 **1 片 = 1 个独立提交**，且不涉及数据库/配置格式迁移与后端/Electron 改动。
  - 任一片在验收发现问题，可直接 `git revert <slice-commit>` 单独回退该片（或按依赖逆序回退），重新执行 `pnpm --filter @jadekaninchen/web run build` 即可无损恢复上一可用版本。

---

## 7. 不做什么

为防止范围蔓延、保证 8.25 天可控落地，以下明确**不做**：

1. **不动后端与 Electron 外壳**：不改 `apps/daemon/src/**` 接口与鉴权、不改 `apps/desktop/src/**`（含窗口 `minWidth: 880`、托盘、预加载、端口注入）与 `electron-builder.yml` 打包配置。
2. **不引外部 UI / 样式 / 动画依赖**：不引 Tailwind、Radix、shadcn、MUI、Framer Motion、Icon 库或任何外链字体/CDN；图标继续用轻量内联 SVG，动效只用纯 CSS `transition`。
3. **不做伪「删除撤销（Undo）」**：因 `account_key`、`llmApiKey`、`preset.apiKey` 只写不回显且后端硬删，删除操作只做内联二次确认与后果说明，不伪造延迟删除队列。
4. **不做冗余可视化与装饰**：不做心情 sparkline、不做大插画/视频式引导、不做每张卡的阴影与渐变、不做整块黑底终端日志框。
5. **不做移动端重排与浮动自由面板**：不适配 `< 880px` 手机视口；不照搬 Figma 浮动工具板或 Arc 隐藏式主导航（侧栏默认常驻，可手动折叠）。
6. **不引入前端路由库与全局状态管理库**：不装 `react-router` / `zustand` / `redux`，视图与抽屉状态保持在 `App.tsx` 的 React 状态 + `localStorage`（Web 模式轻量同步 `location.hash`）。
7. **不新增产品范围外能力**：不做聊天消息收发预览流、多端同步、全局全文搜索、自定义主题编辑器或批量导入导出。
