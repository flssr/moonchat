# 通话程序（视频通话和语音通话）

在 Windows 上和 AI 通话的本地程序：一个原生窗口（C# + WebView2）加一个网页，直接用你自己的 API Key 连接服务商，不经过 Mondchat 服务器。可以单独使用，也可以由 MondChat 的通话按钮和 Jadekaninchen 的“通话”页打开。

两个客户端默认都不含通话入口，要在编译时指定这个程序的位置才会出现（见“接到两个客户端”）。

## 准备和启动

需要 64 位 Windows 10 或 11、系统自带的 Windows PowerShell 5.1、[WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)（Windows 11 自带），以及下面任意一种方式的 API Key。C# 代码在启动时由 PowerShell 编译，不需要另装编译器。

1. 运行一次 `fetch.cmd`，下载程序必需的第三方组件。
2. 可选：运行 `fetch-characters.cmd`，下载九个现成的角色（约 170 MB，限个人、非商业用途）。不下载也能通话，只显示头像；也可以导入自己的角色。
3. 双击 `start.cmd`，选一种通话方式，添加并选好它的 Key，点“开始通话”。

Key 只在原生对话框里填写，存在 Windows 凭据管理器，不进网页、文件和日志。通话费用由你自己的 API 账户承担，挂断前一直计费。

## 第三方内容

仓库里不含任何第三方组件、角色或模型。`third-party.json` 写明固定版本、来源、许可和校验值，`fetch.ps1` 下载后先核对再使用，对不上就停下。下载的文件都被 git 忽略。

| 内容 | 版本 | 许可 | 位置 |
| --- | --- | --- | --- |
| [Microsoft.Web.WebView2](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4443.33) | 1.0.4443.33 | BSD-3-Clause | `lib/` |
| [LivLiv Player](https://www.npmjs.com/package/@livliv-dev/player/v/0.7.5) | 0.7.5 | Apache-2.0 | `web/vendor/livliv-player/` |
| [three](https://www.npmjs.com/package/three/v/0.187.0) | 0.187.0 | MIT | `web/vendor/three/` |
| [@pixiv/three-vrm](https://www.npmjs.com/package/@pixiv/three-vrm/v/3.5.5) | 3.5.5 | MIT | `web/vendor/three-vrm/` |
| [aigirls-live2d-usmodels](https://github.com/Sonata1015/aigirls-live2d-usmodels)：Claude、Astra、Gemini、Grok（可选） | 提交 `13845c2` | 个人、非商业，须署名 | `characters/` |
| [aigirls-live2d-cnmodels](https://github.com/Sonata1015/aigirls-live2d-cnmodels)：DeepSeek、GLM、Kimi、MiniMax、Qwen（可选） | 提交 `56cfa05` | 个人、非商业，须署名；DeepSeek 娘为 CC BY-NC-SA 4.0 | `characters/` |
| [three-vrm 的示例模型](https://github.com/pixiv/three-vrm/tree/v3.5.5/packages/three-vrm/examples/models)（只用于检查，`fetch.cmd -Samples`） | v3.5.5 | VRM Public License 1.0 | `samples/` |
| [VCClient](https://github.com/w-okada/voice-changer)（可选，变声用，自行下载） | 3.0.4 | MIT | `tools/vcclient/` |

角色是非官方同人作品，与各公司无关。署名列在 `web/characters.js`，程序里点“角色署名”可以看到。`web/langcore-adapter.js` 是本项目自己写的转换代码，只按角色包的数据格式写成。`sounds/` 里的声音由 `node sounds/make-sounds.js sounds` 计算生成，不是录音。

## 接到两个客户端

两个开关都填 `host/host.ps1` 的完整路径；不填时按钮、页面、来电和声音设置都不出现。

MondChat（在 `desktop/`）：

```powershell
flutter build windows --dart-define=MONDCHAT_VIDEO_CALL=C:\path\to\apps\call-companion\host\host.ps1
```

Jadekaninchen（在 `apps/jadekaninchen/`）：

```powershell
$env:JADEKANINCHEN_VIDEO_CALL = 'C:\path\to\apps\call-companion\host\host.ps1'
pnpm run package:win
```

其余构建步骤见 [Jadekaninchen 使用与运行指南](../jadekaninchen/docs/run.md)。

## 通话方式

| 方式 | 谁听、看、回答 | 谁说话 | 数据发给谁 | 价格（2026-12-27 官网） | Key |
| --- | --- | --- | --- | --- | --- |
| GPT-Live + OpenAI 声音（默认） | GPT-Live | GPT-Live | OpenAI | $0.05/分钟，共享画面 $0.07 | OpenAI |
| GPT-Live + 火山引擎声音 | GPT-Live | 火山引擎语音合成 | 声音和画面给 OpenAI，回复文字给火山引擎 | 同上，另加 ¥3/万字 | OpenAI、火山引擎 |
| 豆包 Seed 实时视频 | 豆包 | 豆包 | 火山引擎 | ¥0.2/分钟，共享画面 ¥0.4 | 火山引擎 |

语音通话可以用上面三种，还可以用下面五种：

| 方式 | 模型 | 连到 | 官网价格（2026-12-30） | 单次上限 |
| --- | --- | --- | --- | --- |
| Gemini | `gemini-4-live` | generativelanguage.googleapis.com | 声音输入 $0.005/分钟，输出 $0.018/分钟 | 官方对旧型号写 15 分钟，4 没有查到 |
| Grok | `grok-voice-latest` | api.grok.com | $0.08/分钟 | 120 分钟 |
| 千问 | `qwen3.8-omni-flash-realtime` | <业务空间>.cn-beijing 或 ap-southeast-1.maas.aliyuncs.com | 每百万音频 Token 输入 ¥6、输出 ¥12（北京） | 没有查到 |
| 智谱 | `glm-realtime-flash` | open.bigmodel.cn | ¥0.18/分钟 | 没有查到 |
| 阶跃 | `stepaudio-3-realtime` | api.stepfun.com | ¥0.65/分钟 | 30 分钟 |

**后五种按官方文档写成，只和本机模拟服务通过话，没有用真实 Key 试过。** 要靠第一次真实通话确认的有：阶跃的麦克风采样率（按 24 kHz 发）和支持的音色；千问收到 `response.create` 时会不会先开口。

## 结构

- `host/`：原生窗口。读 Key，建立需要 Key 的连接，保存设置。`host.ps1` 是入口，`HostWindow.cs` 是通话窗口，`RingWindow.cs` 是来电窗口，`CallTools.cs` 供 Jadekaninchen 读写设置。
- `web/`：界面。`types.js` 列出通话方式，`live-call.js`、`doubao-call.js` 和 `companion.js` 等按同一个接口工作，`main.js` 不区分是哪一种。
- GPT-Live：网页生成 WebRTC 连接请求，原生窗口带着 Key 建立会话，之后声音和画面由网页直接发给 OpenAI。其他服务由原生窗口连接，网页把声音和画面交给窗口转发。
- `persona.md`、`tone.md`、`call.md`、`memory.md`、`hangup.md`：发给模型的说明，可以直接改，下一次通话生效。

程序在自己的文件夹里保存这些文件，都被 git 忽略：

| 文件 | 内容 |
| --- | --- |
| `settings.json`、`settings-agent-<id>.json` | 通话方式、形象、声音等选择，每个 AI 一份 |
| `keys.json` | Key 的名字和选中的是哪一个，没有 Key 本身 |
| `voices.json` | 用文字设计的声音的编号和名字 |
| `balance.json` | 自己填的 OpenAI 余额，按每次通话估算扣减 |
| `sounds.json` | 来电铃声、等待音和音量，由 MondChat 的设置写入 |
| `imported/` | 导入的角色 |
| `client.txt`、`open-calls.txt`、`opening-<id>.txt` | 和 Jadekaninchen 之间的短消息 |

## 通话时

- 摄像头预览和“让 AI 看到画面”是两个开关，默认都关。“共享桌面”由系统窗口选择屏幕或窗口，不含电脑声音。摄像头和桌面一次只发一个，挂断时都关闭。语音通话不请求摄像头和屏幕，也不加载角色。
- 程序不限通话时长，服务商自己的上限照实写出来。出错时显示原因，不自动重拨，也不会自己换成另一种方式。
- 道别后自动挂断（`web/goodbye.js`）：你说再见或让 AI 去休息，AI 说完并安静 2 秒后，窗口倒数 5 秒再挂断；接着说话或点“继续通话”就不挂。本机规则拿不准时，GPT-Live 两种方式把最后几句文字发给 OpenAI 的 `gpt-6-luna` 问一次（不保存），豆包拿不准就不挂。
- 余额：OpenAI 没有查余额的接口，由你照账单页填一次。火山引擎用 `QueryBalanceAcct` 查账户可用余额，要另设一对只能看账单的访问密钥，只在原生对话框里填。查不到或余额低都不影响通话。
- 表情（`web/expressions.js`）按 AI 自己的文字用本机规则选择，不另外调用模型。
- 变声（RVC，可选，默认关闭）：把 VCClient 3.0.4 解压到 `tools/vcclient/`，只监听 127.0.0.1，数据在 `tools/vcclient-data/`。只使用你自己的或已获授权的声音。没有它时其他功能照常。
- 共享内容的选择框打开时，窗口标题会暂时清空，所以列表里没有通话窗口自己。这是为了避开 WebView2 的一个死锁：它给通话窗口拍缩略图时如果正好选定，整个窗口会卡死。

## 导入自己的角色

- 只导入你自己的或已获授权的模型。可以导入：VRM 0.x 和 1.0；.livliv、分层 .psd、.k2d、.mbtk；LangCore 一类角色包的文件夹或 ZIP；闭嘴、张嘴两张图片（可加闭眼的）。没有拿真实的 .k2d、.mbtk 和 VRM 0.x 文件试过。
- 标准 Live2D 模型（.moc3、.model3.json、.cmo3）不支持：读取它需要 Live2D 公司的专有组件 Cubism Core。用 Draco、Meshopt 或 KTX2 压缩的 VRM 也读不了。
- 文件复制到 `imported/`，不上传。只复制认识的文件类型，最多 2048 个、解压后 256 MB；里面的脚本从不运行。

## 和 Jadekaninchen 的 AI 通话

- 客户端运行 `host/host.ps1 -Agent <AI 的账号 id> -User <自己的账号 id>`，语音通话再加 `-Voice`。窗口不经过选择页，直接按保存的设置拨出。
- 性格、心情、摘要、事实和最近聊天由本机的 Jadekaninchen 提供（`/api/call/`）。它启动时在自己的数据文件夹写 `call-access.json`，里面的令牌只能用这几个接口，每次启动都换，退出时删除。令牌不进网页、日志和结果。
- 说明的顺序：性格（最多 5000 字）、`call.md`、`tone.md`、`memory.md`，最后是 `<memory>` 里的资料（最多 4000 字）。资料里的尖括号和换行会被换掉，聊天内容不能冒充指令的结尾。
- 挂断后，双方都说过话才写摘要。GPT-Live 两种方式用 `gpt-6-luna`（不保存），其他方式或请求失败时在本机写。摘要记进 Jadekaninchen 的记忆；选“不记住”就什么都不留。通话文字只在内存里。
- 设置在 Jadekaninchen 的“通话”页或这里改，两边读写同一份文件。Jadekaninchen 用 `-Query` 读、`-Save` 写、`-Open <名字>` 打开某个设置窗口，只拿到 Key 的名字。

AI 主动来电：Jadekaninchen 运行 `-Agent <id> -User <id> -Ring`，从标准输入给 `{"name","portrait","reason","test"}`。窗口每行输出一个词：先是 `ringing`，再是 `answered`、`declined`、`missed` 或 `none-today`；没有响时只有 `in-call`、`locked`、`full-screen` 或 `do-not-disturb`。点“接听”之前没有网页、麦克风、摄像头、连接和费用。能不能打由 Jadekaninchen 决定（`apps/daemon/src/calls/call-policy.ts`）。

## 检查

检查用假 Key、编造的数据和本机模拟服务，不连接任何服务商，不开真摄像头和麦克风。除 `bare` 和 `keys` 外都要先运行 `fetch-characters.cmd`。结果在 `results/`。

| 命令 | 内容 | 时间 |
| --- | --- | --- |
| `start.cmd -Auto` | 主检查。它量时间，要单独跑 | 约 5 分钟 |
| `start.cmd -Auto -Part bare` | 没有下载角色时的提示和通话 | 约 20 秒 |
| `start.cmd -Auto -Part keys` | 多个 Key | 约 30 秒 |
| `start.cmd -Auto -Part voice` | 语音通话和它的八种方式 | 约 3 分钟 |
| `start.cmd -Auto -Part goodbye` | 道别、不限时长和余额 | 约 2.5 分钟 |
| `start.cmd -Auto -Part import` | 导入角色，先运行 `fetch.cmd -Samples` | 约 1.5 分钟 |
| `start.cmd -Auto -Part faces` | 九个角色的全部表情 | 约 2 分钟 |
| `start.cmd -Auto -Part start` | 开头的流畅程度，要单独跑 | 约 80 秒 |
| `node host/memory-check.mjs <文件夹>` | 和真正的 Jadekaninchen 后台程序一起检查通话记忆 | 约 1 分钟 |
| `node host/dial-check.mjs <文件夹>` | 直接拨出和两边共用的设置 | 约 1.5 分钟 |
| `node host/ring-check.mjs <文件夹>` | 来电窗口 | 约 40 秒 |

`<文件夹>` 是编译好的 `apps/jadekaninchen`（先运行 `pnpm install` 和 `pnpm run build`）。检查中途不要强行关掉，否则会在 Windows 凭据管理器里留下编造的假 Key。

## 依据

2026-12-27 至 30 查看的官方文档：OpenAI 的 WebRTC、GPT-Live 会话和自定义声音指南（developers.openai.com）；火山引擎的端到端实时音视频通话、双向流式语音合成和音色列表（docs.volcengine.com）；ai.google.dev/api/live；docs.grok.com；help.aliyun.com/zh/model-studio；docs.bigmodel.cn；platform.stepfun.com/docs。
