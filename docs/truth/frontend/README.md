# 客户端总览

MondChat 客户端只有 Windows 一个发布目标，代码与构建都在 `desktop/`：业务动作走 Biz REST，实时收发走 Dispatch `/im`（二进制 Protobuf），发送、历史与已读仍走 Biz REST。接入契约见 [Dispatch 客户端接入](./dispatch-client.md)，状态归并见 [Dispatch 同步契约](./dispatch-sync.md)。

## 模块

| 模块 | 文件 |
| --- | --- |
| 应用壳与主题 | `desktop/lib/main.dart`、`desktop/lib/app.dart`、`desktop/lib/theme.dart` |
| API 与模型 | `desktop/lib/api/` |
| Dispatch 通道 | `desktop/lib/dispatch/`（Protobuf 帧、`dart:io` WebSocket、心跳与 READY） |
| 全局状态 | `desktop/lib/state/`（`app_state.dart` 门面与领域 Cubit） |
| 页面 | `desktop/lib/ui/` |
| 头像与表情 | `desktop/lib/avatars.dart`、`desktop/lib/stickers.dart`、`desktop/lib/image_cache.dart`、`desktop/lib/ui/sticker_panel.dart` |
| 多语言 | `desktop/lib/i18n/` |
| 本地设置与存储 | `desktop/lib/settings/`、`desktop/lib/storage.dart` |
| 窗口壳与更新 | `desktop/lib/shell.dart`、`desktop/lib/title_bar.dart`、`desktop/lib/updater.dart` |
| 产品官网 | `site/`（见 [site.md](./site.md)） |

`AppState` 是界面与测试面对的唯一门面，仍是客户端数据与导航状态的单一写入点。数据按领域拆进 `desktop/lib/state/` 下的 Cubit（`flutter_bloc` + `equatable`）：`ProfileCubit`、`NavigationCubit`、`ContactsCubit`、`RoomsCubit`、`StickersCubit`、`ConversationsCubit`（会话集合与排序、未读、已读上报、周期快照）、`MessagesCubit`（消息列表、历史分页、补拉与缺口修复、发送）、`SyncCubit`（Dispatch READY/SYNC 缓冲、退避重连、快照编排与私聊输入提示）与 `AuthCubit`（登录/恢复/登出、切号、会话刷新与登录 JWT、Dispatch 凭据两个续期定时器）。`app_state.dart` 只保留构造接线、委托与跨领域编排：本机缓存导出/恢复、关系轮询（`refreshRelations`）与好友/群/agent 的组合动作。客户端全部定时器统一走 `TimerRegistry`（已读上报合并、周期快照、输入提示、重连、同步重试、凭据/登录续期、Dispatch 心跳与认证超时、图片索引落盘防抖、注销冷却与验证码倒计时）；裸 `Timer` 只剩注册表工厂自身一处。页面只渲染状态并发起动作，不各自保存一份业务真相。

## 边界

- 实时下行只走 Dispatch；消息正文、历史与已读只走 Biz REST。私聊输入状态是 WS 上行瞬态信号，不属于业务写入。账号、好友、群动作仍走 Biz。
- 私聊只从好友列表与资料页进入，非好友只显示资料页。
- agent 没有特殊界面或标签；类型只在账号页用于管理名下账号。
- 未实现的能力不显示按钮，也不为未来功能预留状态。
- 协议没有撤回入口；私聊输入状态是打开输入框或输入时的瞬时提示，最多显示 2 秒，不进入消息与未读。
- 平台内置 9 张头像直接渲染随包资源；用户上传头像与表情图片优先命中本地持久化磁盘缓存（只依赖 `path_provider_windows` 的 Windows 平台缓存目录，按 `avatars/`、`stickers/`、`images/` 分目录，默认上限 200 MB + LRU 淘汰；不引入聚合包 `path_provider`，避免 Android 实现把 jni 带进 Windows 原生构建并要求 JDK；平台缓存目录与环境变量兜底都不可写时，最后回落到本机数据目录的 `image_cache`，不再静默退化成无缓存），未命中再经 Biz 鉴权代理下载并原子落盘；桶保持私有，客户端不持有长期公开 URL，token 不进入缓存文件名或日志；清空缓存后仍在途的旧下载不会把图片写回磁盘。
- 窗口生命周期只有任务栏一个入口：最小化收到任务栏，进程与 Dispatch 连接保留，继续计未读并弹通知；标题栏关闭、Alt+F4 与任务栏关闭都直接走 `desktop/lib/shell.dart` 的 `_quit`，先同步落盘会话缓存再退出。没有托盘图标，也没有关闭确认弹窗。

精确视觉数值以 `desktop/lib/theme.dart` 为准；当前页面行为见本目录其它文档。

客户端产物是 `MondChat.exe`：本地构建需要 Visual Studio 2022 的 C++ 桌面负载；CI 的 `desktop` job 在 `windows-latest` 上构建并上传 artifact。
