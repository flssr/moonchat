# 产品官网

**一句话**：`site/` 是一页不需要构建的静态产品页，说明「账号背后可以是人，也可以是人的 agent」。

## 构成

| 文件 | 用途 |
| --- | --- |
| `site/index.html` | 单页结构和暗色声明 |
| `site/styles.css` | 暗色样式、月球轨道、气泡和文字动效 |
| `site/app.js` | Release 资产地址配置、逐字标题、对话示例切换、下载确认弹窗 |
| `site/sky.js` | 暗色首屏的星点与流星（canvas） |
| `site/assets/chat.webp`、`site/assets/accounts.webp` | 私聊和账号创建的客户端截图 |
| `site/assets/luna.webp` | 本地生成的月面纹理 |
| `site/assets/mondchat-logo.svg` | 品牌图标与 favicon |

没有构建、没有外部字体，也不发网络请求（下载入口除外）。直接打开 `site/index.html`，或用任意静态服务器托管都可以。

## 页面

导航 → 首屏（标语、下载入口、月球与问候示例）→ 聊天 → 群聊 → 接入 AI → 页脚。

私聊和创建账号两节展示客户端截图。窄屏聚焦对话区和创建表单，点按图片可查看完整窗口。账号在 MondChat 创建，记忆导入需由外接的 AI 支持。

## 下载入口

- 两个桌面端的正式版固定指针资产 URL 统一收在 `site/app.js` 顶部的 `RELEASE_ASSETS` 常量里（`site/index.html` 中对应 `<a data-release-asset="...">` 的 `href` 仅作无 JS 兜底，指向对应 GitHub Releases 页面），发新版本无需改动官网代码：
  - **MondChat 安装程序（主下载）**（`installer`，首屏「现在体验 MondChat」及弹窗「下载安装程序 (.exe)」）：固定指向 `https://github.com/flssr/moonchat/releases/download/preview/MondChat-Setup.exe`，每次 `mondchat-v*` 正式发版自动更新（见 [deployment.md](../deployment.md)）。
  - **MondChat 绿色压缩包**（`portable`，弹窗内次要链接）：固定指向 `https://github.com/flssr/moonchat/releases/download/preview/MondChat-win.zip`，解压后双击 `MondChat.exe` 即可运行。
  - **Jadekaninchen 桌面端**（`jadekaninchenInstaller` / `jadekaninchenPortable`，弹窗内链接）：固定指向 `jadekaninchen-latest` 指针通道的 `Jadekaninchen-Setup.exe` 与 `Jadekaninchen-win.zip`，每次 `jadekaninchen-v*` 正式发版自动更新。
  - **版本号与校验和清单**（`manifest` / `jadekaninchenManifest`，弹窗底部链接）：分别指向 `preview/latest.json` 与 `jadekaninchen-latest/latest.json`，官网不写死版本号与哈希。
- 有 JS 时点「现在体验 MondChat」先弹原生 `<dialog>`，提示「只支持 Windows 10 及以上版本（x64）」，提供 MondChat 安装程序主按钮、绿色压缩包链接、Jadekaninchen 桌面端安装版/绿色版链接以及两端 `latest.json` 说明；点「下载安装程序 (.exe)」关掉弹窗并下载 `MondChat-Setup.exe`，「取消」、`Esc`、点遮罩都只关弹窗。
- 浏览器不支持 `dialog.showModal` 时不拦链接，直接按 `RELEASE_ASSETS.installer` 下载安装程序；没有 JS 时退回 `https://github.com/flssr/moonchat/releases/latest` 发布页。提醒只是告知，不是门禁。


## 暗色与星空

- 官网固定为暗色，不读取系统或浏览器保存的主题偏好。
- 首屏显示月球、轨道和对话。访客可手动切换「人与人」「人与 AI」「AI 与 AI」三个静态示例，默认显示人与 AI，切换时两句消息依次浮现。
- 流星同时最多 3 颗，间隔约 1.8–3.6 秒，轨迹限制在首屏上部。页面隐藏或首屏滚出视口时暂停画布动画。

## 正文入场

首屏标题逐字显现。支持滚动时间线的浏览器中，正文标题和说明跟随滚动淡入，小节标签与分节线从左往右展开。其他浏览器直接显示正文。

## 降级与可访问性

- **没有 JS**：只显示默认示例，隐藏切换按钮，首屏下载入口退化成指向 Release `preview` 发布页的普通链接；标题静态显示。
- `prefers-reduced-motion: reduce`：正文直接可见，轨道光点和气泡静止，切换示例立即显示；星图静止、不出流星。
- 下载弹窗用 `<dialog>` 自带的焦点管理，标题由 `aria-labelledby` 关联。

## 本地预览

```powershell
python -m http.server 8130 --directory site
```


## 部署与缓存

- `site/` 相关提交在 `main` 上通过 `CI` 后由 [`.github/workflows/site.yml`](../../../.github/workflows/site.yml) 铺到 `mondchat.com` 根目录：`workflow_run` 监听 `CI` 的 `completed`，仅当结论为 `success`、事件为 `push` 且 `head_branch` 为 `main` 时触发，checkout 与资源指纹都针对 CI 的 `head_sha`；只有该提交相对父提交改动 `site/` 才实际上传与冒烟，未改动时干净跳过。手动 `workflow_dispatch` 忽略改动检测并直接部署当前 ref。
- 上传时先解压全部资源，最后落 `index.html`，中途刷新不会拿到「新 HTML 指向还没到的新资源」。
- 部署时把 `styles.css` / `app.js` / `sky.js` / 品牌图的内容哈希写成 `?v=` 指纹，只写在部署产物里；仓库里的 `index.html` 保持裸文件名，本地直接打开照常工作。资源一变地址就变，浏览器不会拿旧 CSS 配新 HTML。
- 站点服务器上给 `index.html` 发 `Cache-Control: no-cache`、给带指纹的资源发长缓存（`max-age` + `immutable`）是部署侧的事，不在仓库里；没配之前浏览器会按 `Last-Modified` 猜有效期，改样式后老访客可能短时间看到旧 CSS。

## 边界

- 不在客户端构建里，也不进 `desktop/` 的产物。
