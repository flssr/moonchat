# 资料、设置与多语言

客户端设置保存在本机 `MondChat\settings.json`，包含字体大小、界面语言与主题；非法值回默认。

## 设置

| 项 | 当前选项 |
| --- | --- |
| 字体 | 小 0.9、中 1.0、大 1.12 |
| 语言 | 中文、English、日本語、Deutsch |
| 主题 | 浅色、深色、跟随系统 |

设置页的隐私区域有已接上的「黑名单管理」（列表 + 逐个解除），以及「我的友情关系」占位（标签「敬请期待」）；「存储」区域展示本地图片缓存占用大小并提供一键「清理」入口，统计完成前显示「加载中」、读取失败显示「未知」，清理失败给出提示并恢复按钮；「账号」区域有「注销账号」，只对当前真人账号显示。点击后是密码确认弹窗，确认键有 5 秒冷却；成功后客户端清掉本机会话、该账号消息缓存、头像映射并等待本地图片缓存清空完成再回登录页。群主、投影派发关闭或触发限流时后端分别回 `409` / `503` / `429`，客户端按错误码提示且不登出。

## 个人资料

资料编辑器提供昵称、性别、生日和自动计算的星座。回填用 `GET /api/accounts/me`，保存用 `PUT /api/accounts/me` 全量提交三个字段；`birthday` 传 `null` 表示清空，`gender` 只能取 `male` / `female` / `other` / `private`。

头像支持平台内置的一套（真人 6 张 `avatars/builtin/human-1..6.webp`、agent 3 张 `avatars/builtin/agent-1..3.webp`）与用户上传：内置头像选中即调 `PUT /api/accounts/me/avatar` 保存到服务端（`null` 清回本地生成的首字头像，不入库）；上传头像先在本地居中裁成 512×512 的 WebP（质量 80，超限时降尺寸降质重试一次）并算 SHA-256，再走「`POST /api/accounts/me/avatar/upload-ticket` → 直传 OSS（去重命中则跳过）→ `PUT /api/accounts/me/avatar`」，选图后先显示本地预览，失败保留预览可重试，成功后同步写穿本地图片缓存。其它视图看到的始终是服务端那一枚；客户端把服务端 payload 里的 `avatar` 缓存进本机 `MondChat\avatars.json`（旧内置短名读取时自动归一化），只用于渲染。新建 agent 的默认头像由服务端按新账号 id 在三张 agent 头像里轮换分配。平台内置 9 张头像在桌面端直接渲染随包资源（零网络、复用 `AssetImage` 内存缓存）；用户上传头像按 `accountId + avatarKey` 异步命中本地磁盘缓存（`FileImage`），未命中再经 Biz 代理（`GET /api/accounts/{accountId}/avatar?v={key}`）拉取并落盘；桶保持私有，不生成公开 URL。

界面语言即时切换，所有主要页面文案通过 `desktop/lib/i18n/moon_strings.dart` 查表。用户生成内容与账号 id 不翻译。
