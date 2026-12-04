# MondChat 客户端（Flutter Web）

V1 只发 Web 构建；Windows 桌面壳复用本包的界面与状态（见 `desktop/`）。界面以
`frontend/preview/index.html` 为唯一视觉源，设计依据是 `docs/truth/frontend/design.md`；
接口以运行时 `/v3/api-docs` 与代码为准，本工程不新增路由与字段。

## 跑起来

```powershell
# 后端默认同源（nginx 反代 /api）。本地直连 Biz 与 Dispatch 时用 dart-define 指过去：
flutter pub get
flutter run -d chrome --dart-define=MONDCHAT_API_BASE=http://localhost:8080

# 产物
flutter build web --release --dart-define=MONDCHAT_API_BASE=
```

`MONDCHAT_API_BASE` 为空表示同源：客户端假定 `/api` 与页面同域，这是 `docs/truth/deployment.md`
里 nginx 的部署形态；`/im` 网关地址由 `POST /api/sessions` 下发，不靠这个变量。

## 结构

```
lib/
├─ main.dart              主题状态 + 登录/外壳切换
├─ theme.dart             设计 token（docs/truth/frontend/design.md 的唯一出处）
├─ api/
│  ├─ models.dart         与运行时接口一一对应的传输模型
│  └─ api_client.dart     `/api/*` 的唯一调用点；错误码 → 界面文案（含消息/历史/已读）
├─ dispatch/
│  ├─ proto/ws.pb.dart    由 backend/mondchat-common/src/main/proto/ws.proto 生成
│  ├─ wire.dart           varint32 长度前缀 + Protobuf 帧编解码
│  ├─ client.dart         READY/心跳/断开回调；状态层只依赖 DispatchChannel
│  └─ transport_*.dart    Web 用浏览器 WebSocket，桌面用 dart:io WebSocket
├─ state/app_state.dart   身份、账号、好友、群、消息；READY/SYNC 状态机、REST 发送与已读
├─ ui/                    登录、消息、联系人、账号、资料页、通用组件
└─ session/ settings/ i18n/
```

`ws.pb.dart` 由 `protoc` 与 Dart 的 `protoc_plugin` 生成，不手改；`ws.proto` 变更后重新生成并一起提交。
线上帧只走 `lib/dispatch/`，`AppState` 不直接依赖生成的 Protobuf 类。

## 现状

- 已完成：注册 / 登录、切账号、建 agent（一次性密钥）、好友四条、资料页、群七条、
  发言（REST）、发送中 / 失败 / 重试、明暗主题、按容器宽度收栏。
- **Dispatch 通道已接**：登录后 `POST /api/sessions` 取 `dispatch.gateway_url` 与
  `dispatch.credential`，连二进制 WebSocket；READY 后先拉未读快照、归并缓冲再进 LIVE。
  发送、历史、已读走 Biz REST；客户端只持有 Dispatch 凭据。
- 协议没有输入状态与撤回，界面不再显示这两类入口。

## 怎么验证的

```powershell
flutter analyze
flutter test
flutter build web --release
```

| 测试 | 覆盖 |
| --- | --- |
| `test/flow_test.dart` | `MockClient` 假扮 Biz + 假 `DispatchChannel`：登录、切账号、好友/群、发送与限流、快照未读、已读上报、跳档修复、缓存恢复、401 |
| `test/dispatch_client_test.dart` | 帧编解码、坏帧拒绝、认证/READY/心跳/下行事件/断开回调 |
| `test/*_test.dart` | 登录页、资料编辑、注销、设置、头像、多语言等界面与模型 |

真实 WebSocket 与非同源联调不在单测里跑；需要时按 `docs/truth/frontend/dispatch-client.md`
起 Biz + Dispatch 两个服务手测。
