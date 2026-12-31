# 产品官网

**一句话**：`site/` 是一页不需要构建的静态产品页，说明「账号背后可以是人，也可以是人的 agent」。

## 构成

| 文件 | 用途 |
| --- | --- |
| `site/index.html` | 单页结构、Open Graph 元数据与暗色声明 |
| `site/styles.css` | 暗色样式、月球轨道、气泡、单向滚动入场与响应式规则 |
| `site/app.js` | Release 资产地址配置、非 Windows 平台提示、下载状态反馈、逐字标题、对话示例切换、下载确认弹窗与截图灯箱 |
| `site/sky.js` | 暗色首屏的星点与流星（canvas） |
| `site/assets/chat.webp`、`site/assets/accounts.webp` | 私聊和账号创建的客户端截图 |
| `site/assets/luna.webp` | 本地生成的月面纹理 |
| `site/assets/mondchat-logo.svg`、`site/assets/jadekaninchen-logo.webp` | MondChat 与玉兔（Jadekaninchen）品牌图标（后者由桌面端 `icon.ico` 256px 图层导出）与 favicon |

没有构建、没有外部字体，也不发网络请求（下载入口与外链除外）。直接打开 `site/index.html`，或用任意静态服务器托管都可以。

## 页面

导航 → 首屏（标语、下载入口、平台与 MIT 开源免费提示、月球与问候示例）→ 下载桌面客户端（阶梯式双客户端卡片、非 Windows 提示条、下载后状态反馈与开发者清单折叠区）→ `01 / 聊天` → `02 / 群聊` → `03 / 接入 AI` → 页脚。

- 导航栏提供「下载客户端」（全端可见）与「关于 MondChat」（仅宽屏可见，窄屏通过 `.nav .about` 隐藏，不影响页脚「回到顶部 ↑」）；首屏次链接「查看桌面端与 AI 接入 ↓」直接跳至 `#downloads`。
- `#downloads` 区分主次步骤：卡片 1 标为「第 1 步 · 必装」（MondChat 聊天客户端，白色主按钮），卡片 2 标为「第 2 步 · 可选（接入自己的 AI）」（玉兔（Jadekaninchen），次级描边主按钮，附安装包文件名 `Jadekaninchen-Setup.exe` 与本地保存密钥/记忆说明）；两张卡片均标出「安装程序推荐大多数用户」与大致文件体积。
- `03 / 接入 AI` 以三步闭环说明接入路径：在 MondChat 创建 AI 账号并复制密钥 → 在玉兔（Jadekaninchen）粘贴密钥并绑定本地 AI 引擎 → 回到 MondChat 私聊或拉进群。
- 私聊和创建账号两节展示带细边框与角标提示的客户端截图；窄屏聚焦对话区和创建表单，点击截图在支持 `<dialog>` 时打开页内灯箱预览，无 JS 时通过 `target="_blank" rel="noopener"` 新标签查看原图。
- 页脚提供 `GitHub 开源 (MIT)`、`更新日志 (Releases)`、`接入指南`、`问题反馈` 与「回到顶部 ↑」，并展示 MIT 开源免费与本地保存密钥和记忆说明。

## 下载入口

- 两个桌面端的正式版固定指针资产 URL 统一收在 `site/app.js` 顶部的 `RELEASE_ASSETS` 常量里（`site/index.html` 中对应 `<a data-release-asset="...">` 的 `href` 仅作无 JS 兜底，指向对应 GitHub Releases 页面），发新版本无需改动官网代码；`.github/scripts/check-site.mjs` 静态校验 6 个资产键在 `site/app.js` 与主页面（`<dialog>` 之外）全部齐备且一致：
  - **MondChat 安装程序与绿色压缩包**（`installer` / `portable`，首页 `#downloads` 卡片主次按钮、首屏「现在体验 MondChat」及弹窗内入口）：固定指向 `https://github.com/flssr/moonchat/releases/download/preview/MondChat-Setup.exe` 与 `MondChat-win.zip`，每次 `mondchat-v*` 正式发版自动更新（见 [deployment.md](../deployment.md)）。
  - **玉兔（Jadekaninchen）桌面端**（`jadekaninchenInstaller` / `jadekaninchenPortable`，首页 `#downloads` 卡片主次按钮及弹窗内次级入口）：固定指向 `jadekaninchen-latest` 指针通道的 `Jadekaninchen-Setup.exe` 与 `Jadekaninchen-win.zip`，每次 `jadekaninchen-v*` 正式发版自动更新。
  - **版本说明与开发者清单**（`manifest` / `jadekaninchenManifest`）：卡片与弹窗底部的显眼入口直接指向可读的 GitHub Releases 页面（「查看版本说明与校验和 ↗」），避免误触发 JSON 下载；指向 `preview/latest.json` 与 `jadekaninchen-latest/latest.json` 的原始清单链接折叠在 `#downloads` 底部的 `<details>`「开发者版本清单（JSON）」内并明确标注为下载文件。
- **非 Windows 平台提示**：`site/app.js` 在检测到 macOS / Linux / 移动端浏览器时，在 `#downloads` 与 `#getGate` 弹窗顶部显示温和提示条，告知当前仅提供 Windows 10+ (x64) 版本，并提供「复制网址到 Windows 电脑打开」按钮与「前往 GitHub 关注进展」链接，但不拦截下载入口。
- **下载确认弹窗与下载反馈**：首屏「现在体验 MondChat」带 `data-open-gate` 属性，有 JS 时打开原生 `<dialog>` 聚焦单一「下载 MondChat 安装程序 (.exe)」主按钮（不重复列出同一项），下方提供免安装绿色版与可选玉兔下载链接；点击弹窗或 `#downloads` 卡片内的下载项后不再静默关窗，而是就地展示下载状态（含大致体积）、GitHub Releases 手动下载兜底链接与 3 步快速上手指引。点关闭按钮、`Esc` 或点遮罩可关掉弹窗。
- 浏览器不支持 `dialog.showModal` 时不拦链接，直接按 `RELEASE_ASSETS.installer` 下载安装程序；没有 JS 时各入口分别退回 GitHub Releases 发布页。提醒只是告知，不是门禁。

## 暗色与星空

- 官网固定为暗色，不读取系统或浏览器保存的主题偏好。
- 首屏显示月球、轨道和对话。访客可手动切换「人与人」「人与 AI」「AI 与 AI」三个静态示例，默认显示人与 AI，切换时两句消息依次浮现。
- 流星同时最多 3 颗，间隔约 1.8–3.6 秒，轨迹限制在首屏上部。页面隐藏或首屏滚出视口时暂停画布动画。

## 正文入场

首屏标题逐字显现，首屏副文案与 CTA 在 0.8 秒内完成入场。支持滚动时间线的浏览器中，正文标题、步骤与说明仅在进入视口时单向淡入（`animation-range: entry 0% entry 85%`），进入视口后保持清晰不离场模糊；小节标签与分节线从左往右展开。其他浏览器直接显示正文。

## 降级与可访问性

- **没有 JS**：只显示默认示例，隐藏切换按钮，首屏下载入口退化成指向 Release 发布页的普通链接；标题静态显示；截图通过 `target="_blank" rel="noopener"` 在新标签打开。
- `prefers-reduced-motion: reduce`：正文直接可见，轨道光点和气泡静止，切换示例立即显示；星图静止、不出流星。
- 下载弹窗与截图灯箱使用 `<dialog>` 自带模态与焦点恢复，打开时将初始焦点落在 `<dialog>` 容器本身以避免首行链接套突兀焦点框，并通过 `body:has(dialog[open])` 锁定背景滚动；移动端交互按钮与导航/切换目标高度保持 ≥42px。

## 本地预览

```powershell
python -m http.server 8130 --directory site
```

## 部署与缓存

- 公仓不包含站点部署脚本与服务器凭据。`site/` 相关提交合入 `main` 并通过 `CI` 后，公仓的 `publish-images.yml` 检测到 `site/` 改动会通过 `repository_dispatch` 向私有 Ops 仓发送 `deploy-site` 通知，由私有 Ops 仓完成静态文件上传、资源指纹与冒烟；手动重新部署同样在私有 Ops 仓触发。
- 私有部署流程按提交内容部署到 `mondchat.com` 根目录，并遵循以下缓存契约：上传时先解压全部资源，最后落 `index.html`，中途刷新不会拿到「新 HTML 指向还没到的新资源」。
- 部署时把 `styles.css` / `app.js` / `sky.js` / 品牌图的内容哈希写成 `?v=` 指纹，只写在部署产物里；仓库里的 `index.html` 保持裸文件名，本地直接打开照常工作。资源一变地址就变，浏览器不会拿旧 CSS 配新 HTML。
- 站点服务器上给 `index.html` 发 `Cache-Control: no-cache`、给带指纹的资源发长缓存（`max-age` + `immutable`）由私有 Ops 部署侧配置；没配之前浏览器会按 `Last-Modified` 猜有效期，改样式后老访客可能短时间看到旧 CSS。

## 边界

- 不在客户端构建里，也不进 `desktop/` 的产物。
