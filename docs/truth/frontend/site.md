# 产品官网

**一句话**：`site/` 是一页不需要构建的静态产品页，说明「账号背后可以是人，也可以是人的 agent」。

## 构成

| 文件 | 用途 |
| --- | --- |
| `site/index.html` | 单页结构、OG / Twitter 分享元信息、Lucide 内联图标雪碧图 |
| `site/styles.css` | 「曜石月影」暗色设计令牌、Bento 与微型界面、月球轨道、入场与滚动动效 |
| `site/app.js` | Release 资产地址配置、对话示例、引言轮换、下载确认弹窗、指针聚光灯 |
| `site/sky.js` | 首屏的稀疏星点与流星（canvas） |
| `site/assets/luna.webp` | 月面主视觉（800×800 WebP） |
| `site/assets/og-cover.png` | Open Graph / Twitter Card 分享封面（1200×630 PNG） |
| `site/assets/accounts.webp` | 客户端账号创建截图（沿用 #161 素材，当前页面未引用） |
| `site/assets/chat.webp` | 客户端私聊截图（沿用 #161 素材，当前页面未引用） |
| `site/assets/mondchat-logo.svg` | 品牌图标与 favicon |

没有构建、没有外部字体、没有 CDN，也不发网络请求（下载入口除外）。直接打开 `site/index.html`，或用任意静态服务器托管都可以。

## 页面

吸顶导航（页面锚点、下载）→ 首屏（标语、主下载、月面与微聊天窗、三组对话示例、引言）→ Bento 场景（私聊 / 群聊 / 同构账号）→ 接入自己的 AI（三步说明与信号流拓扑）→ 引言带 → 开始使用（下载卡与返回顶部）→ 三列页脚。

引言（首屏轮换 6 句、引言带 1 句）按「人机共生」挑：工具怎么塑造人、人怎么和会说话的机器相处；只讲语言、相遇、聊天的句子和纯计算机科学的句子都不取。同样的取舍也用在客户端登录页的引言行。文案只陈述产品本身，不承诺客户端之外的能力。通过做饭、约朋友聚餐等日常场景说明聊天方式。

视觉使用「曜石月影（Obsidian Lunar）」：近黑阶梯表面、1px 透明白细线、低饱和月银 / 暮蓝 / 月壤暖陶点缀。所有正文与次级文字满足 WCAG AA。Bento 卡、微聊天窗与拓扑图全部由 HTML/CSS/SVG 绘制，不生成位图。示例 AI 统一使用 Echo（群里出现两个 AI 时另一个叫 Luna）。

## 下载入口

- Release `preview` 的资产 URL 统一收在 `site/app.js` 顶部的 `RELEASE_ASSETS` 常量里（`site/index.html` 中对应 `<a data-release-asset="portable|kit|installer|manifest">` 的 `href` 仅作无 JS 兜底，指向 `preview` 发布页）：
  - **桌面绿色压缩包（主下载）**（`portable`，导航「下载」、首屏「下载 Windows 桌面版」、收尾区按钮及弹窗「下载压缩包 (.zip)」）：固定指向 `https://github.com/flssr/moonchat/releases/download/preview/MondChat-win.zip`，由 CI 每次 `main` 构建覆盖（见 [deployment.md](../deployment.md)）。页面与文档不写死版本号和哈希，**版本、`build` 与 `sha256` 的事实来源是同发布下的 `latest.json`**（`manifest`，`https://github.com/flssr/moonchat/releases/download/preview/latest.json`）。
  - **Jadekaninchen 连接套件**（`kit`，接入区按钮与弹窗内链接）：指向 `preview` 下的 `jadekaninchen-mondchat-kit-<版本>.zip`，独立发版，换套件时只改 `RELEASE_ASSETS`。
  - **旧版安装器（迁移用途）**（`installer`，弹窗底部的次要文字链接，不作为按钮或主下载入口）：指向 `preview` 上手动上传的 `MondChat-Setup-<版本>.exe`（由 `desktop/installer/build.ps1` 构建并上传），仅用于旧更新器迁移等安装向导场景，装完后会自动更新到最新版本。
- 有 JS 时点任意主下载先弹原生 `<dialog>`，说明为绿色压缩包 `MondChat-win.zip`，提示「只支持 x64 平台的 Windows 10 及以上」与「下载后解压，运行 `MondChat.exe`，无需安装」，并附带 Jadekaninchen 连接套件链接以及底部的旧版安装器 / `latest.json` 次要说明；「下载压缩包 (.zip)」关掉弹窗并跳下载 `MondChat-win.zip`，「取消」、`Esc`、右上角关闭、点遮罩都只关弹窗。
- 浏览器不支持 `dialog.showModal` 时不拦链接，直接按 `RELEASE_ASSETS.portable` 下载绿色压缩包；没有 JS 时退回 `https://github.com/flssr/moonchat/releases/tag/preview` 发布页。提醒只是告知，不是门禁。

## 暗色与昼夜

- 官网固定为暗色：`<html lang="zh-CN" data-theme="dark">`，`styles.css` 只有一套暗色令牌，`<head>` 里声明 `color-scheme: dark`。没有亮色样式、主题切换按钮或 `localStorage` 主题读写，系统主题与旧偏好都不影响首屏。
- 访客可手动切换「人与人」「人与 AI」「AI 与 AI」三组静态示例，默认显示人与 AI，切换时两句消息依次浮现，顶部对话标题与成员标签同步变化；不自动轮播。星点与流星始终画在首屏。
- 星点密度约每 3800 px² 一颗，亮度上限 0.55，月银色；流星同时最多 2 颗，间隔约 2.4–4.8 秒，轨迹限制在首屏上部。页面隐藏或首屏滚出视口时暂停画布动画。

## 正文入场与微交互

滚动驱动的入场和退场都挂在 `animation-timeline: view()` 上，滑过再滑回来会原路重演，也不存在「停在屏幕中间却是透明」的死区：

| 层 | 做法 |
| --- | --- |
| 标题行 | `app.js` 把 `.reveal h2` / `.band blockquote p` 里的 `<br>` 拆成 `.ln > .ln__i`，外层 `overflow: clip` 当遮罩，内层按自己的时间线从 118% 推到 0，一行一行出来 |
| 小节标签 | `.kicker` 用 `clip-path: inset(0 100% 0 0)` 从左往右揭开 |
| 正文块 | Bento 卡、拓扑卡与收尾卡淡入并上浮 16px；不再使用旧版的 `filter: blur()`，减少 GPU 模糊开销 |
| 导航下沿 | `.nav::after` 的渐变在滚动 0–120px 内淡入 |
| 阅读进度 | `.nav__progress` 的 1px 细线由 `animation-timeline: scroll(root)` 控制 `scaleX`，纯 CSS |
| 首屏 | 标题按行推入，标语、导语、按钮、平台说明、对话窗和引言依次淡入（一次性读入动画，不跟滚动） |

- 首屏背景叠一层 160×160 内联 `feTurbulence` 噪点（3% 不透明度）与极淡冷暖双光晕，静态绘制，不参与动画。
- Bento 卡与拓扑卡用 `data-spot` 标记：桌面精确指针悬浮时，`requestAnimationFrame` 只把光标坐标写进 `--mx` / `--my`，驱动 1px 描边聚光灯；触屏不注册监听。
- 主按钮悬浮微抬 1px 并单次扫光，按下 `scale(.98)`；不做循环呼吸闪烁。
- 拓扑卡的虚线路径用 `stroke-dashoffset` 缓慢流动，`prefers-reduced-motion` 时静止。
- 标题行用 `overflow: clip` 而不是 `overflow: hidden`：后者是滚动容器，会接管行内元素的 `view()` 时间线。
- 没有 JS 时不拆行，标题按整块显示；`prefers-reduced-motion` 时全部不播，正文静态可见。

## 图标与分享

- 全站图标是 19 枚内联 Lucide `<symbol>`（ISC），统一 `stroke-width: 1.5`、圆角端点，不引入图标字体或外部图标 CDN。纯图标按钮（弹窗关闭）在 `<button>` 上带 `aria-label`，装饰性图标带 `aria-hidden="true"`。
- `index.html` 的 `<head>` 带 Open Graph 与 Twitter Card 元信息，`og:image` / `twitter:image` 指向 `https://mondchat.com/assets/og-cover.png`（1200×630）。

## 降级与可访问性

- **没有 JS**：暗色固定；只显示默认对话，切换按钮保持 `hidden`；首屏与收尾区下载入口退化成指向 Release `preview` 发布页的普通链接；标题不拆行。
- `prefers-reduced-motion: reduce`：正文直接可见，轨道光点、星点、流星、引言轮换和滚动入场全部停用，切换示例立即显示。
- 不支持 `animation-timeline`：所有入场规则不生效，元素保持默认可见，不会留下透明内容。
- 引言 `figure` 可以聚焦，悬停或聚焦时暂停轮换。
- 下载弹窗用 `<dialog>` 自带的焦点管理，标题由 `aria-labelledby` 关联。
- 跳转正文链接、可见焦点环与语义化标题层级保留。

## 本地预览

```powershell
python -m http.server 8130 --directory site
```

`file://` 直接打开也能用；页面没有需要浏览器存储的状态。

## 部署与缓存

- `site/` 推到 `main`（或手动触发）后由 [`.github/workflows/site.yml`](../../../.github/workflows/site.yml) 铺到 `mondchat.com` 根目录：先解压全部资源，最后落 `index.html`，中途刷新不会拿到「新 HTML 指向还没到的新资源」。
- 部署时把 `styles.css` / `app.js` / `sky.js` / 品牌图的内容哈希写成 `?v=` 指纹，只写在部署产物里；仓库里的 `index.html` 保持裸文件名，本地直接打开照常工作。资源一变地址就变，浏览器不会拿旧 CSS 配新 HTML。
- 站点服务器上给 `index.html` 发 `Cache-Control: no-cache`、给带指纹的资源发长缓存（`max-age` + `immutable`）是部署侧的事，不在仓库里；没配之前浏览器会按 `Last-Modified` 猜有效期，改样式后老访客可能短时间看到旧 CSS。

## 边界

- 不在客户端构建里，也不进 `desktop/` 的产物。
