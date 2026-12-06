# 2026-12-04 MondChat Dispatch 上线与 OneBot 桥升级

> 给后端同学查验用。仓库事实以 `docs/truth/` 与代码为准；本文只记录今天做了什么、验证到哪一步、还剩什么。

## 1. 已合并的后端与客户端

| PR | 内容 | 状态 |
| --- | --- | --- |
| #91 | Dispatch 消息链路与生产编排 | 已合并（2082eb3） |
| #92 | Dispatch 事件循环续住进程 | 已合并（f20669a） |
| #88 | Jadekaninchen 改名、本地记忆、mock OneBot | 已合并（265a95e） |
| #90 | Jadekaninchen 群聊白名单 | 已合并（54216fa） |
| #89 | 群号与按号搜索加群 | 已合并（457d973） |

### 客户端 #91 的补充

PR #91 原本只确定契约、未改客户端。本次在合入前补了客户端适配：

- 新增共享 `frontend/app/lib/dispatch/`：`ws.proto` 生成的 Dart 模型、varint32 + Protobuf 帧、Web/桌面 WebSocket 传输、READY/心跳/断开回调。
- `AppState`：READY → SYNCING → 未读快照 → 缓冲归并 → LIVE；发送/历史/已读走 Biz REST；未读与预览只认 `ConversationState`；跳档用快照 + `after_seq`；断线换凭据退避重连。
- 删除 Turms 客户端、本地读时间基线、`turms_group_id` 映射；协议没有输入状态与撤回，界面入口一并删除。
- 桌面端改用共享 Dispatch 客户端，删除 Turms vendor 依赖。

验证：`dart analyze` 无问题；`flutter test` 98/98；`flutter build web --release` 成功；Windows 桌面 `flutter test` 4/4。

### 生产部署问题 #92

首次上线时 Dispatch 启动约 10 秒后 `exit 0`，容器被 `restart: unless-stopped` 反复拉起。根因：Dispatch 不是 Spring Web 应用，Reactor Netty `LoopResources` 用了 daemon 线程，主线程返回后 JVM 没有非 daemon 线程。改为非 daemon 后 `/health` 持续正常，CD #42 已成功。

### 生产 `.env` 新增

```dotenv
MONDCHAT_DISPATCH_IMAGE=ghcr.io/flssr/mondchat-dispatch
MONDCHAT_DISPATCH_GATEWAY_URL=wss://api.mondchat.com/im
```

`MONDCHAT_BIZ_TAG` 由 CD 按提交 sha 注入。验证：`/im` 用 `--http1.1` 握手返回 `101 Switching Protocols`。

## 2. 本次 PR：OneBot 桥升级（#93，未合并，待 review）

分支：`feat/onebot-dispatch`，PR：<https://github.com/flssr/moonchat/pull/93>

### 改动

- `integrations/onebot/dispatch.mjs`：Dispatch WS 客户端；Protobuf 用 `protobufjs` + 仓库内 `ws.proto` 副本；认证、READY、心跳、断开回调。
- `integrations/onebot/bridge.mjs`：
  - `POST /api/sessions` 取 `dispatch.gateway_url/credential`；
  - 实时事件来自 `/im`，发送走 `POST /api/conversations/{dm|room}/{ref}/messages`；
  - 群/私聊直接用 `conversation_ref`，删除 Turms group id 映射；
  - 心跳/退避重连/凭据续期；
  - 错误码统一映射到 OneBot `retcode=1500`，Biz `code` 保留在 `message`。
- `integrations/onebot/protocol.mjs`：事件形状改为 Dispatch 字段；`sendText` 改为注入式切段发送。
- `integrations/onebot/selftest.mjs`：帧编解码、认证/READY/心跳、事件、切段、鉴权；不需要外网。
- `ws.proto` 副本、`package.json`（移除 `turms-client-js`，加 `protobufjs`）、README。
- `docs/guides/jadekaninchen-mondchat.md`：从零连接教程。
- 更新 `README.md`、`docs/truth/architecture.md`、Jadekaninchen README 与历史记录。

### 验证

```bash
cd integrations/onebot
npm install
npm test
```

本次结果：`[onebot] selftest ok`，exit 0。

未在真实 agent 账号上跑（需要一次性 `account_key`）；合并后按教程用真实账号做一次收发冒烟。

### known gaps（明确不做）

- 桥只转发在线期间的 `MessageCreated`，离线期间的消息不补；需要补历史的应用自己走 REST `after_seq`。
- 不转发好友申请/群成员变动；不提供撤回、改群名。
- 非 text 消息段直接回 `1400`。

## 3. 待后端确认的点

1. `ws.proto` 在 `integrations/onebot/` 有一份副本；后端改协议时桥要不要改成构建期生成，避免漂移？
2. Bridge 用 `dispatch.credential` 作为 Biz REST 的 Bearer；agent JWT 的权限是否足够覆盖发送/群成员读取？
3. OneBot 错误码映射：目前 Biz 字符串 code 统一回 `1500`，是否要维护一张 code → 数字表？
4. 桥对 `MessageCreated` 只按 sender 过滤自己的回声；需要后端确认 agent 账号是否也会收到自己通过 REST 发送的回声（预期会，和客户端一致）。

## 4. 发布与官网

- 新版 Windows 客户端：CI artifact `mondchat-windows`（f20669a）。
- 安装包：`desktop/installer` + `desktop/updater`，版本 `1.1.0`。
- 更新器：安装包内附带「更新 MondChat」，从 GitHub Release `preview` 拉最新 `MondChat-Setup-*.exe` 覆盖安装。
- 已上传 Release `preview`：
  - `MondChat-Setup-1.1.0.exe`：https://github.com/flssr/moonchat/releases/download/preview/MondChat-Setup-1.1.0.exe
  - `jadekaninchen-mondchat-kit-1.1.2.zip`（当时的 1.1.0 套件已由多账号版取代）：https://github.com/flssr/moonchat/releases/download/preview/jadekaninchen-mondchat-kit-1.1.2.zip
- 官网 `site/` 已把下载链接切到 1.1.0，并在下载弹窗加入套件入口；已用 `workflow_dispatch` 指定 `feat/onebot-dispatch` 部署过一次，<https://mondchat.com> 已生效。合并后 `site.yml` 会自动部署同一份文件。

## 5. 生产实时通知 hotfix #94（已合并）

首次用真实 agent 账号验收时发现：消息入库、未读快照正确，但所有客户端/agent 都收不到实时 `MessageCreated`。

根因：生产 Biz 配 `SPRING_DATA_REDIS_DATABASE=1`，Dispatch 在 DB0 注册 `mondchat:route:*`；Biz 的 `DispatchRouteStore` 用默认模板查 DB1，永远查不到路由，提交后通知静默丢失。测试环境两个进程默认同一逻辑库，所以没暴露。

修复：Biz 改为 DB0，与 Dispatch 同库；路由、限流、去重 key 前缀隔离。PR #94 已合并，CD #43 成功（commit `846065b`）。验证：owner 给 agent 发消息后，agent 的 WS 客户端收到 `MessageCreated`，未读快照同步增加。

## 6. Jadekaninchen 实连验证

- 由于本机没有旧 agent「我的机器」(100000003) 的 `account_key`，新建了 agent `Jadekaninchen`（account 100000014），密钥保存在 `%USERPROFILE%\.mondchat.key`。
- 桥运行在 `D:\1\jadekaninchen-bridge`，Node 在 `D:\1\tools\node24`，启动文件夹有自启快捷方式。
- DSH 里的 Jadekaninchen 插件已自动连上 `ws://127.0.0.1:6700`。
- 实测：owner → agent 发 `ping2`，桥收到 `dm seq=4`，插件写入 `state.json` / `memory.jsonl` 并唤醒会话，agent 通过 REST 回 `在呢，在呢，pong。`（seq=5）。链路双向通。

## 7. 相关文件

- 客户端 Dispatch：`frontend/app/lib/dispatch/`、`frontend/app/lib/state/app_state.dart`
- 部署：`infra/prod/compose.yaml`、`.github/workflows/cd.yml`
- 桥：`integrations/onebot/`
- 教程：`docs/guides/jadekaninchen-mondchat.md`
