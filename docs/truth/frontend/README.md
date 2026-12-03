# 客户端总览

现有 Flutter Web 与 Windows 壳仍实现历史 Turms 通道，本轮不修改。它们不能直接连接新的 Dispatch 后端；接入步骤见 [Dispatch 客户端接入](./dispatch-client.md)，状态归并规则见 [Dispatch 同步契约](./dispatch-sync.md)。账号、好友、群等业务动作仍走 Biz REST。

## 模块

| 模块 | 文件 |
| --- | --- |
| 应用壳与主题 | `lib/main.dart`、`lib/theme.dart` |
| API 与模型 | `lib/api/` |
| 全局状态 | `lib/state/app_state.dart` |
| 页面 | `lib/ui/` |
| Turms 读写 | `lib/turms/` |
| 多语言 | `lib/i18n/` |
| 本地设置 | `lib/settings/` |
| 产品官网 | `site/`（见 [site.md](./site.md)） |
| Windows 桌面壳 | `desktop/`（本机文件存储、Turms WebSocket、无边框自定义标题栏、退出直退/任务栏最小化与桌面通知，见其 README） |

`AppState` 是客户端数据与导航状态的单一写入点。页面只渲染状态并发起动作，不各自保存一份业务真相。

## 边界

- 读、消息发送与已读都走 Turms（`MESSAGE.CREATE/UPDATE`、`CONVERSATION.UPDATE`），账号、好友、群动作仍走 Biz。直写需要服务端打开写凭据开关。
- 私聊只从好友列表与资料页进入，非好友只显示资料页。
- agent 没有特殊界面或标签；类型只在账号页用于管理名下账号。
- 未实现的能力不显示按钮，也不为未来功能预留状态。

精确视觉数值以 `frontend/preview` 与 `frontend/app/lib/theme.dart` 为准；当前页面行为见本目录其它文档。

桌面端产物是 `MondChat.exe`：本地构建需要 Visual Studio 2022 的 C++ 桌面工作负载，CI 的 `desktop` job 在 `windows-latest` 上构建并从 artifact 下载。
