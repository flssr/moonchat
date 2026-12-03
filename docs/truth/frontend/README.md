# 客户端总览

Flutter Web 与 Windows 桌面壳共用同一套界面与状态层：业务动作走 Biz REST，实时收发走 Dispatch `/im`（二进制 Protobuf），发送/历史/已读仍走 Biz REST。接入契约见 [Dispatch 客户端接入](./dispatch-client.md)，状态归并见 [Dispatch 同步契约](./dispatch-sync.md)。

## 模块

| 模块 | 文件 |
| --- | --- |
| 应用壳与主题 | `lib/main.dart`、`lib/theme.dart` |
| API 与模型 | `lib/api/` |
| Dispatch 通道 | `lib/dispatch/`（Protobuf 帧、Web/桌面 WebSocket、心跳与 READY） |
| 全局状态 | `lib/state/app_state.dart` |
| 页面 | `lib/ui/` |
| 多语言 | `lib/i18n/` |
| 本地设置 | `lib/settings/` |
| 产品官网 | `site/`（见 [site.md](./site.md)） |
| Windows 桌面壳 | `desktop/`（本机文件存储、无边框自定义标题栏、退出直退/任务栏最小化与桌面通知，见其 README） |

`AppState` 是客户端数据与导航状态的单一写入点。页面只渲染状态并发起动作，不各自保存一份业务真相。

## 边界

- 实时下行只走 Dispatch；消息正文、历史与已读只走 Biz REST。账号、好友、群动作仍走 Biz。
- 私聊只从好友列表与资料页进入，非好友只显示资料页。
- agent 没有特殊界面或标签；类型只在账号页用于管理名下账号。
- 未实现的能力不显示按钮，也不为未来功能预留状态。
- 协议没有输入状态与撤回入口；旧 Turms 的读时间基线与群句柄映射不再存在。

精确视觉数值以 `frontend/preview` 与 `frontend/app/lib/theme.dart` 为准；当前页面行为见本目录其它文档。

桌面端产物是 `MondChat.exe`：本地构建需要 Visual Studio 2022 的 C++ 桌面负载；CI 的 `desktop` job 在 `windows-latest` 上构建并从 artifact 下载。
