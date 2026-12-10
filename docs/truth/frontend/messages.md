# 消息与会话

客户端经 Dispatch `/im` 收实时事件，发送、历史与已读走 Biz REST；归并规则见 [Dispatch 同步契约](./dispatch-sync.md)，接入步骤见 [Dispatch 客户端接入](./dispatch-client.md)。Windows 客户端统一用 `desktop/lib/dispatch/` 的帧编解码与状态归并，平台差异只在 `dart:io` WebSocket 传输层。

## 连接与 SYNC

- 登录/切号后 `POST /api/sessions` 取 `dispatch.gateway_url` 与 `dispatch.credential`，连二进制 WebSocket；首帧 `Authenticate { jwt }`，等 `Ready { connection_id, heartbeat_interval_ms }`。
- READY 回调先同步进入 `SYNCING`、开始缓冲事件，再请求 `GET /api/conversations/unread-snapshot`；快照与缓冲按版本规则归并完才进入 `LIVE`。
- READY 后按 `heartbeat_interval_ms` 发心跳；两倍间隔收不到任何下行就关连接，按 1/2/4/8/16/30 秒退避加抖动重连，每次重连重新换凭据、READY 与 SYNC。
- 缓冲上限 512 条；溢出关闭连接，重连带新缓冲重新同步。周期快照（60 秒）校准「最后事件丢失且没有后续 seq 暴露缺口」的情况。

## 未读与已读

- 未读以服务端 `ConversationState` 为唯一真相：`unread_count`、`read_seq`、`latest_seq` 与 `latest_message` 来自同一份快照/事件；总未读是可见会话 `unread_count` 之和。
- `MessageCreated` 按 `conv_seq` 归并：`<= latest_seq` 只按 `message_id` upsert；`== latest_seq + 1` 应用 `unread_delta` 并推进高水位；跳档不先应用增量，进入/保持 SYNCING 用快照与 `after_seq` 修复。
- `ConversationRead` 只接受 `read_seq >= 本地 read_seq` 且 `latest_seq >= 本地 latest_seq`，否则丢弃并重新同步。
- 打开会话、窗口回到前台、正看着会话收到新消息时上报 `POST /api/conversations/{type}/{ref}/read`，同一会话 1 秒去抖，只报已渲染的最高位置（`read_seq` + `read_message_id`）。上报失败保留角标，下次再试；历史翻页不改变未读、不上报已读、不弹通知。
- 打开会话或快照落到当前会话且有未读时，先用 `after_seq` 从本地最大 `conv_seq` 补到 `latest_seq`，补到的消息进入列表后再上报已读；本地已是最新时跳过，不发请求。同一会话共享一次补拉，最多 10 页。
- 会话列表按最后一条消息时间倒序；预览优先用已加载的最后一条，没加载过就用快照 `latest_message`；单会话未读显示在行尾（99+ 上限）。
- 会话行右键可以「置顶 / 取消置顶」和「删除」。置顶的会话固定排在列表最前，置顶组内部仍按最后一条消息时间排，可以置顶多个。删除只是本机隐藏，不动消息、未读与通知：之后来了新消息（`latest_seq` 前进）会话自动回到列表并照常计未读、弹通知。置顶与隐藏都存在本机缓存 `cache.json` 的 `pinned` / `hidden`，按账号分开，换机不跟随。

## 发送

- 发送走 `POST /api/conversations/{type}/{ref}/messages`，`type` 为 `dm`/`room`，`ref` 私聊是对端账号 id、群是业务群 id；`client_message_id` 由客户端生成，网络重试复用。
- 右键「回复」时发送带 `reply_to_message_id`；引用关系由服务端持久化，刷新、重登与历史分页都在。群聊里的「@对方」是独立开关，仍会在正文前补 `@名字 `，引用块不依赖它。
- 气泡顶部显示引用块：原发送者显示名 + 最多 80 字原文摘要；`reply_to = null` 不显示。看不到被引用消息或旧消息没有引用时按普通消息渲染，不能借引用跳读越权内容。
- 本地先插「发送中」；REST 返回已提交消息后用 `message_id`/`conv_seq` 落定。自己的 WS 回声也按 `client_message_id` 认领同一个气泡，不按正文认领（双方同发一句话不会吞消息）。`conflict` 表示这次重试的 `client_message_id` 已提交，客户端从最新一页认回消息。
- 错误按 Biz 的 `code` 分流：`not_friend`、`blocked`（提示「您已拉黑对方/被对方拉黑，暂时无法发送信息或申请」）、`not_room_member`、`rate_limited`、`account_frozen`（提示「当前账号或对方账号已冻结，暂时无法登录或发送消息」，不触发自动登出）、`invalid_reply` 等。失败保留正文可重试。
- 历史用 `before_seq`（不含游标）向前翻，`after_seq` 修缺口；所有 id/序号按十进制字符串接收，`conv_seq` 在客户端按整数比较。

## 群人数与私聊在线状态

- 群聊标题与列表预览的「{m} 人」优先取 `GET /api/rooms/{roomId}/member-count`；打开会话时刷新，关系轮询时对当前群再刷新，失败保留旧值。
- 打开群资料仍以成员列表 `total` 或群详情 `member_count` 为准，并回写同一份人数缓存。
- 私聊会话标题第二行在对端为未拉黑好友时显示在线状态：在线为绿色呼吸状态灯 +「在线」，离线为静态灰色状态灯 +「离线」（四语言同步），数据直接复用 `GET /api/friendships` 的 `online` 字段（零额外接口与轮询请求）；打开私聊、窗口切回前台与 15 秒关系轮询时经 `refreshRelations()` 刷新。非好友、已删好友或拉黑对象不显示在线状态；对方正在输入提示固定在输入框上方，互不干扰，也不影响消息收发与未读。

## 表情

- 输入框左侧的表情按钮打开个人表情面板：左侧是包列表，右侧是包内表情网格；点一个表情即关闭面板并发送。
- 表情包元数据与 `ETag` 持久化在本机 `MondChat\stickers.json`；表情图片按不可变 `sticker_id` 存入平台缓存目录的统一图片缓存 `image_cache/stickers/`（默认上限 200 MB + LRU，面板与消息气泡共用 `StickerImage` 组件）。退出登录清空表情包元数据但保留图片磁盘缓存，可在设置页「存储 → 图片缓存 → 清理」手动清空；注销账号时等待清空完成，清空后仍在途的旧下载不再落盘。
- 打开面板先立即渲染本地副本，随后带 `If-None-Match` 向服务端静默确认版本：未变化（`304`）不触发重绘，离线保持本地副本可读；面板与管理弹窗均提供主动刷新按钮，点击强制拉取一次。
- 发送仍走消息接口，正文固定为 `[sticker:{stickerId}]`；整条正文符合该标记时气泡渲染表情图片，会话预览、引用块与桌面通知显示 `[表情]`。不新增消息类型，也不改 WS 协议。
- 面板里的「管理」打开表情包管理：新建/删除包、给包添加 jpg/png/webp/gif（≤ 1MB）表情、删除单个表情。客户端对静态图将长边缩到 ≤512 并编码 WebP（质量 80，超限降尺寸降质重试一次），GIF 与 WebP 动图保留原文件不重编码；上传带 SHA-256 命中去重时跳过直传，增删包/表情成功后本地即时增量更新并同步最新 `ETag`，不再整表重拉。
- 删除包或表情是软删：管理面板里消失，但聊天历史里的旧表情仍按 `sticker_id` 读取原图。

## 通知、@ 与本地缓存

- 非当前会话或窗口不在前台时按设置弹桌面通知；登录后由快照恢复未读与预览，不逐会话补拉，也不把历史重算成未读；打开会话时才补该会话缓存尾部之后的缺口。
- 群消息正文出现 `@我的显示名`（后面不能紧跟字母/数字/汉字）时挂「有人@我」；只对实时事件判断，打开会话清掉。
- 客户端把每个会话最后 200 条、草稿、会话标题、@ 提醒、置顶与隐藏状态缓存到 `MondChat\cache.json`；重登先铺回缓存，再由快照与历史覆盖。
- 私聊输入状态：打开输入框（获得焦点）时，或输入非空内容时，立刻发一帧；对端最多显示 2 秒，2 秒内没有新帧自动消失。提示固定在输入框上方，不占用会话标题第二行；收到对方消息立即清除。信号只走 Dispatch `/im`，不写 PG、不进未读或快照，断线丢失不补发。

## 渲染

消息按发送者与时间分组后再进列表：同一人、五分钟内、同一天的消息算一组，头像只在组首出现，时间与发送状态挂在组尾，跨天插一条细线日期。群聊用成员资料里的名字与头像；成员还没加载时退回账号 id 与首字头像。气泡与列表的视觉规则见 [design.md](./design.md)。
