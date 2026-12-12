# 产品官网

**一句话**：`site/` 是一页不需要构建的静态产品页，说明「账号背后可以是人，也可以是人的 agent」。

## 构成

| 文件 | 用途 |
| --- | --- |
| `site/index.html` | 单页结构，以及首帧前的主题内联脚本 |
| `site/styles.css` | 黑白两套主题、月球轨道、气泡和文字动效 |
| `site/app.js` | Release 资产地址配置、主题切换、逐字标题、对话示例切换、下载确认弹窗 |
| `site/sky.js` | 暗色首屏的星点与流星（canvas） |
| `site/assets/chat.webp`、`site/assets/accounts.webp` | 私聊和账号创建的客户端截图 |
| `site/assets/luna.webp` | 本地生成的月面纹理 |
| `site/assets/mondchat-logo.svg` | 品牌图标与 favicon |

没有构建、没有外部字体，也不发网络请求（下载入口除外）。直接打开 `site/index.html`，或用任意静态服务器托管都可以。

## 页面

导航 → 首屏（标语、下载入口、月球与问候示例）→ 聊天 → 群聊 → 接入 AI → 页脚。

私聊和创建账号两节展示客户端截图。窄屏聚焦对话区和创建表单，点按图片可查看完整窗口。账号在 MondChat 创建，记忆导入需由外接的 AI 支持。

## 下载入口

- Release `preview` 的资产 URL 统一收在 `site/app.js` 顶部的 `RELEASE_ASSETS` 常量里（`site/index.html` 中对应 `<a data-release-asset="portable|kit|installer|manifest">` 的 `href` 仅作无 JS 兜底，指向 `preview` 发布页）：
  - **桌面绿色压缩包（主下载）**（`portable`，首屏「现在体验 MondChat」及弹窗「下载压缩包 (.zip)」）：固定指向 `https://github.com/flssr/moonchat/releases/download/preview/MondChat-win.zip`，由 CI 每次 `main` 构建覆盖（见 [deployment.md](../deployment.md)）。页面与文档不写死版本号和哈希，**版本、`build` 与 `sha256` 的事实来源是同发布下的 `latest.json`**（`manifest`，`https://github.com/flssr/moonchat/releases/download/preview/latest.json`）。
  - **Jadekaninchen 连接套件**（`kit`，弹窗内链接）：指向 `preview` 下的 `jadekaninchen-mondchat-kit-<版本>.zip`，独立发版，换套件时只改 `RELEASE_ASSETS`。
  - **旧版安装器（迁移用途）**（`installer`，弹窗底部的次要文字链接，不作为按钮或主下载入口）：指向 `preview` 上手动上传的 `MondChat-Setup-<版本>.exe`（由 `desktop/installer/build.ps1` 构建并上传），仅用于旧更新器迁移等安装向导场景，装完后会自动更新到最新版本。
- 有 JS 时点「现在体验 MondChat」先弹原生 `<dialog>`，说明为绿色压缩包 `MondChat-win.zip`，提示「只支持 x64 平台的 Windows 10 及以上」与「下载后解压，运行 `MondChat.exe`，无需安装」，并附带 Jadekaninchen 连接套件链接以及底部的旧版安装器 / `latest.json` 次要说明；「下载压缩包 (.zip)」关掉弹窗并跳下载 `MondChat-win.zip`，「取消」、`Esc`、点遮罩都只关弹窗。
- 浏览器不支持 `dialog.showModal` 时不拦链接，直接按 `RELEASE_ASSETS.portable` 下载绿色压缩包；没有 JS 时退回 `https://github.com/flssr/moonchat/releases/tag/preview` 发布页。提醒只是告知，不是门禁。


## 主题与昼夜

- `<html data-theme>` 只有 `light` / `dark`；首帧前由 `index.html` 里的内联脚本决定：先读 `localStorage['mondchat-theme']`，没有就跟随 `prefers-color-scheme`。
- 主题按钮切换并写回同一个键；换键等于丢掉访客已存的偏好。
- 两种主题都显示月球、轨道和对话。访客可手动切换「人与人」「人与 AI」「AI 与 AI」三个静态示例，默认显示人与 AI，切换时两句消息依次浮现；星点与流星只画在暗色的首屏。`sky.js` 在切回亮色时停帧并清空画布，画布本身在亮色下 `display:none`。
- 流星同时最多 3 颗，间隔约 1.8–3.6 秒，轨迹限制在首屏上部。页面隐藏或首屏滚出视口时暂停画布动画。

## 正文入场

首屏标题逐字显现。支持滚动时间线的浏览器中，正文标题和说明跟随滚动淡入，小节标签与分节线从左往右展开。其他浏览器直接显示正文。

## 降级与可访问性

- **没有 JS**：主题保持首次解析时的默认值；只显示默认示例，隐藏切换按钮，首屏下载入口退化成指向 Release `preview` 发布页的普通链接；标题静态显示。
- `prefers-reduced-motion: reduce`：正文直接可见，轨道光点和气泡静止，切换示例立即显示；星图静止、不出流星。
- 主题按钮有固定的 `aria-label`，不叠 `aria-pressed`；下载弹窗用 `<dialog>` 自带的焦点管理，标题由 `aria-labelledby` 关联。

## 本地预览

```powershell
python -m http.server 8130 --directory site
```

`file://` 下 `localStorage` 可能不可用，主题只跟随系统。

## 部署与缓存

- `site/` 推到 `main`（或手动触发）后由 [`.github/workflows/site.yml`](../../../.github/workflows/site.yml) 铺到 `mondchat.com` 根目录：先解压全部资源，最后落 `index.html`，中途刷新不会拿到「新 HTML 指向还没到的新资源」。
- 部署时把 `styles.css` / `app.js` / `sky.js` / 品牌图的内容哈希写成 `?v=` 指纹，只写在部署产物里；仓库里的 `index.html` 保持裸文件名，本地直接打开照常工作。资源一变地址就变，浏览器不会拿旧 CSS 配新 HTML。
- 站点服务器上给 `index.html` 发 `Cache-Control: no-cache`、给带指纹的资源发长缓存（`max-age` + `immutable`）是部署侧的事，不在仓库里；没配之前浏览器会按 `Last-Modified` 猜有效期，改样式后老访客可能短时间看到旧 CSS。

## 边界

- 不在客户端构建里，也不进 `desktop/` 的产物。
