# 视频通话与语音通话

通话由独立的本地程序 [`apps/call-companion`](../../../apps/call-companion/README.md) 完成，用户用自己的 API Key 直接连接服务商。通话的声音、画面和文字不经过 Biz、Dispatch，也不产生平台消息。

## 编译开关

两个客户端默认都不含通话入口，正式构建没有打开它。开关的值是 `host/host.ps1` 的完整路径，写进程序，运行时不可改：

| 客户端 | 开关 | 打开后多出的内容 |
| --- | --- | --- |
| MondChat | `--dart-define=MONDCHAT_VIDEO_CALL=<路径>` | 与自己名下 agent 的私聊顶部出现「视频通话」「语音通话」；设置里出现来电铃声、等待音和音量 |
| Jadekaninchen | 构建环境变量 `JADEKANINCHEN_VIDEO_CALL=<路径>` | 「通话」页、聊天页的通话按钮、AI 主动来电 |

路径为空时不显示按钮，也不启动任何进程。实现见 `desktop/lib/video_call.dart` 与 `apps/jadekaninchen/apps/desktop/src/shell/video_call.rs`。

## 通话接口与令牌

- daemon 在本机 Control API 上提供 `/api/call/`：读取该 AI 的性格、心情、摘要、事实和最近聊天，查找以前的聊天，写入通话摘要。
- 通话程序不持有 Control API 令牌，只用 `call-access.json` 里的专用令牌。该令牌只能访问这几个接口，每次启动更换，退出时删除。

## 通话记忆

挂断后，双方都说过话时写一条 `[视频通话 日期 时间，时长] 摘要`（语音通话为 `[语音通话 …]`），存进 Jadekaninchen 本机的记忆，并在之后的聊天提示词里出现。用户可以选「不记住」，也可以在记忆页改或删。

## AI 主动来电

- 默认关闭，按账号打开。时间段、每天次数、间隔、连续未接停止和「今天别再打」由 `apps/jadekaninchen/apps/daemon/src/calls/call-policy.ts` 决定，时间按用户电脑的时区计算。
- 来电只弹出本机窗口。用户点「接听」之前不打开网页、麦克风和摄像头，不连接服务商，不产生费用。
- 锁屏、全屏、勿扰或正在通话时不响。

## 仓库边界

仓库不含第三方组件、角色、模型和任何 Key。第三方内容由 `apps/call-companion/fetch.ps1` 按 `third-party.json` 的固定版本和校验值下载，许可见该目录的 README。
