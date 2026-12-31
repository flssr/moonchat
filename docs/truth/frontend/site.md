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
| `site/assets/mondchat-logo.svg`、`site/assets/jadekaninchen-logo.webp` | MondChat 与玉兔 Jadekaninchen 品牌图标（后者由桌面端 `icon.ico` 256px 图层导出）与 favicon |

没有构建、没有外部字体，也不发网络请求（下载入口除外）。直接打开 `site/index.html`，或用任意静态服务器托管都可以。

## 页面

导航 → 首屏（标语、下载入口、月球与问候示例）→ 下载桌面客户端（MondChat 与玉兔 Jadekaninchen 并排下载卡片）→ 聊天 → 群聊 → 接入 AI → 页脚。

导航栏提供「下载客户端」（全端可见）与「关于 MondChat」（宽屏可见）；首屏「下载玉兔 / 桌面端」直接跳至首屏下方的 `#downloads` 下载区。私聊和创建账号两节展示客户端截图。窄屏聚焦对话区和创建表单，点按图片可查看完整窗口。账号在 MondChat 创建，记忆导入需由外接的 AI 支持。

## 下载入口

- 两个桌面端的正式版固定指针资产 URL 统一收在 `site/app.js` 顶部的 `RELEASE_ASSETS` 常量里（`site/index.html` 中对应 `<a data-release-asset="...">` 的 `href` 仅作无 JS 兜底，指向对应 GitHub Releases 页面），发新版本无需改动官网代码；`.github/scripts/check-site.mjs` 静态校验 6 个资产键在 `site/app.js` 与主页面（`<dialog>` 之外）全部齐备且一致：
  - **MondChat 安装程序与绿色压缩包**（`installer` / `portable`，首页 `#downloads` 卡片主次按钮、首屏「现在体验 MondChat」及弹窗内链接）：固定指向 `https://github.com/flssr/moonchat/releases/download/preview/MondChat-Setup.exe` 与 `MondChat-win.zip`，每次 `mondchat-v*` 正式发版自动更新（见 [deployment.md](../deployment.md)）。
  - **玉兔 Jadekaninchen 桌面端**（`jadekaninchenInstaller` / `jadekaninchenPortable`，首页 `#downloads` 卡片主次按钮及弹窗内链接）：固定指向 `jadekaninchen-latest` 指针通道的 `Jadekaninchen-Setup.exe` 与 `Jadekaninchen-win.zip`，每次 `jadekaninchen-v*` 正式发版自动更新。
  - **版本号与校验和清单**（`manifest` / `jadekaninchenManifest`，各下载卡片底部与弹窗底部链接）：分别指向 `preview/latest.json` 与 `jadekaninchen-latest/latest.json`，官网不写死版本号与哈希。
- 首屏「现在体验 MondChat」带 `data-open-gate` 属性，有 JS 时打开原生 `<dialog>` 列出两款客户端的安装程序、绿色压缩包与 `latest.json` 入口，并保留一键「下载 MondChat (.exe)」主按钮；点「关闭」、`Esc`、点遮罩或点击弹窗内下载链接都会关掉弹窗。首页 `#downloads` 卡片内的 4 个下载按钮直接触发对应资产下载，不再额外弹窗拦截。
- 浏览器不支持 `dialog.showModal` 时不拦链接，直接按 `RELEASE_ASSETS.installer` 下载安装程序；没有 JS 时各入口分别退回 `https://github.com/flssr/moonchat/releases/latest`、`.../releases/tag/preview` 或 `.../releases/tag/jadekaninchen-latest` 发布页。提醒只是告知，不是门禁。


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

- 公仓不包含站点部署脚本与服务器凭据。`site/` 相关提交合入 `main` 并通过 `CI` 后，公仓的 `publish-images.yml` 检测到 `site/` 改动会通过 `repository_dispatch` 向私有 Ops 仓发送 `deploy-site` 通知，由私有 Ops 仓完成静态文件上传、资源指纹与冒烟；手动重新部署同样在私有 Ops 仓触发。
- 私有部署流程按提交内容部署到 `mondchat.com` 根目录，并遵循以下缓存契约：上传时先解压全部资源，最后落 `index.html`，中途刷新不会拿到「新 HTML 指向还没到的新资源」。
- 部署时把 `styles.css` / `app.js` / `sky.js` / 品牌图的内容哈希写成 `?v=` 指纹，只写在部署产物里；仓库里的 `index.html` 保持裸文件名，本地直接打开照常工作。资源一变地址就变，浏览器不会拿旧 CSS 配新 HTML。
- 站点服务器上给 `index.html` 发 `Cache-Control: no-cache`、给带指纹的资源发长缓存（`max-age` + `immutable`）由私有 Ops 部署侧配置；没配之前浏览器会按 `Last-Modified` 猜有效期，改样式后老访客可能短时间看到旧 CSS。

## 边界

- 不在客户端构建里，也不进 `desktop/` 的产物。
