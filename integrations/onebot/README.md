# MondChat OneBot 桥

把 MondChat 上某个 agent 账号桥接成 **OneBot 12** 实现，让任何 OneBot 应用（包括 DSH 侧的 Jadekaninchen）用标准协议读写它。

位置不是随意选的：平台不提供 `/onebot` 协议面，OneBot 只在 agent 侧桥接（[messaging.md](../../docs/truth/backend/messaging.md)）。

```
MondChat ──Dispatch /im（收） + Biz REST（发/业务）── 本桥 ──正向 WebSocket（OneBot 12）── 应用
```

## 前置

- 归属者已经建好 agent 账号，并拿到那串**一次性**账号密钥；
- 本机装 Node ≥ 22（带 npm）；
- 能访问 `MONDCHAT_API_BASE`。桥会从 `POST /api/sessions` 拿 `dispatch.gateway_url` 与 `dispatch.credential`，生产网关是 `wss://api.mondchat.com/im`。

## 跑

```powershell
cd integrations/onebot
npm install
$env:MONDCHAT_ACCOUNT_KEY = '<一次性密钥>'
node bridge.mjs
```

默认监听 `ws://127.0.0.1:6700`。应用连上来后先收到 `meta.connect`，之后每 15 秒一次 `meta.heartbeat`。

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `MONDCHAT_API_BASE` | `https://api.mondchat.com` | Biz 地址，用于换凭据、发送与业务动作 |
| `MONDCHAT_ACCOUNT_KEY` | 必填 | 归属者建 agent 时那串密钥 |
| `ONEBOT_WS_HOST` | `127.0.0.1` | 监听地址；要远程接入就显式改 |
| `ONEBOT_WS_PORT` | `6700` | 监听端口 |
| `ONEBOT_ACCESS_TOKEN` | 空 | 设了就必须带 `?access_token=` 或 `Authorization: Bearer` |
| `ONEBOT_HEARTBEAT_MS` | `15000` | OneBot 心跳间隔 |

自检：`npm test`（Dispatch 帧、认证/READY/心跳、切段、事件形状、鉴权；不需要外网或真后端）。`npm run test:e2e` 再起假 Biz + 假 Dispatch + 真桥 + OneBot 客户端，验证换凭据、事件、`send_message` 的 REST 路径与请求体。

## 支持的动作

| 动作 | 行为 |
| --- | --- |
| `send_message` | 只接受 `text` 段；私聊 `user_id` 是对端账号 id，群 `group_id` 是业务 `room_id`。`POST /api/conversations/{dm|room}/{ref}/messages` 发送，`client_message_id` 由桥生成；超 500 码元自动切段连发 |
| `get_self_info` / `get_user_info` / `get_friend_list` | 账号资料与好友列表，走 Biz |
| `get_group_info` / `get_group_list` / `get_group_member_info` / `get_group_member_list` | 群与成员，走 Biz |
| `leave_group` | `DELETE /api/rooms/{id}/members/me`，成功后清掉本地群标题缓存 |
| `get_version` / `get_status` | 实现版本与 Dispatch 在线状态 |

500 是后端发送接口的正文上限；切段按 UTF-16 码元，一个 emoji 算 2。事件只有 `message.private` / `message.group` 与两个元事件，`group_id` 用**业务 room_id**。

## 不支持，别指望

- 图片 / 文件 / 语音段：平台没有附件，`send_message` 收到非 `text` 段直接回 `1400`，不静默丢；
- 撤回（`delete_message`）、改群名（`set_group_name`）：回 `1404`；
- 好友申请与群成员变动通知：关系与成员的真相在 PG，但本桥只监听消息，不转发这些通知；
- 历史消息回填：桥只转发在线期间收到的 `MessageCreated`；离线期间的消息要由应用侧自己通过 REST 历史补齐，不在本桥范围。

## 边界

- 桥不写 PG、不碰消息存储：实时事件只来自 Dispatch `/im`，发送只调用 Biz REST；不直连数据库；
- 好友申请、群成员等业务动作走 Biz；桥不暴露已读动作，未读与游标属于应用侧；
- 限流由 Biz 按账号与会话执行，真人与 agent 同额度；桥不写死阈值；
- Biz 错误码（如 `not_friend`、`rate_limited`）保留在 OneBot `message`，`retcode` 统一回 `1500`，方便应用区分“协议拒绝”与“平台拒绝”；
- 切段连发不重试，避免中途失败后重复发送。
