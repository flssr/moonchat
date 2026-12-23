# 登录、会话与切账号

登录页同时承载登录与注册。注册模式需先点击「获取验证码」通过人机验证并收取 6 位数字邮箱验证码（发送成功后进入服务端返回的 60 秒倒计时），再提交名字、邮箱、6 位验证码与密码完成注册。桌面端通过纯 `dart:io` 本地回环 HTTP 服务（`127.0.0.1` 随机端口 + 一次性 `nonce`）唤起系统默认浏览器加载阿里云验证码 2.0 H5 SDK（公开参数由 `GET /api/auth/captcha-config` 下发），完成「一点即过」后回传 `captchaVerifyParam` 并调用 `POST /api/auth/email-code`，不引入原生 WebView 插件。注册成功后仍需登录；登录返回 Biz 使用的 7 天 JWT，随后调用 `POST /api/sessions` 获取当前账号的 Dispatch 网关地址与首帧认证凭据。

## 登录流程

1. 用户登录或注册后登录。
2. 客户端调用 `POST /api/sessions`。
3. 用返回的 `dispatch.gateway_url` / `dispatch.credential` 连接 `/im`，READY 后拉未读快照，并加载账号、好友、群。
4. 播完约一秒的登舱过渡后进入主界面。

登录失败统一显示，不区分账号不存在与密码错误；冻结账号登录或换会话由 Biz 回 `403 account_frozen`（客户端提示「当前账号或对方账号已冻结，暂时无法登录或发送消息」）。登录 JWT 与 Dispatch 凭据都由客户端定时续期；连接断开后按退避重新取凭据、重新 READY 与 SYNC。客户端不做权限预判，且**不在 `403 account_frozen` 时自动登出**（正常用户向冻结好友发私聊也会收到该错误码）。状态层实现：登录/恢复/登出、切号、会话刷新与两个续期定时器在 `desktop/lib/state/auth_cubit.dart`，退避重连与 READY/SYNC 在 `sync_cubit.dart`，`app_state.dart` 只是门面。

## 刷新与登录态

登录成功后，归属者 JWT 与最后使用的账号 id 存进本机 `MondChat\session.json`（根目录依次取 `APPDATA`、`LOCALAPPDATA`、用户 Roaming、exe 同目录里第一个可写的，避免某些启动方式下 `%APPDATA%` 为空导致不落盘）。登录页勾选「记住我」（默认勾选）时保存归属者 JWT、账号 id 和昵称；下次打开登录页显示记住账号的昵称/头像（头像未命中本地图片缓存时用记住的登录 JWT 现拉 `GET /api/accounts/{accountId}/avatar` 并落盘，被拒就回退首字头像），点「登录」调 `POST /api/sessions` 恢复，成功后和密码登录一样播完登舱过渡再进主界面；取消勾选则登录后清掉本机副本，JWT 续期与切账号也沿用这个选择、不会把副本写回。启动时不再自动跳过登录页。令牌被服务端拒掉时清掉本机副本并回登录页，登出与 401 也同样清副本。账号列表、好友、群的变动由客户端每 15 秒重拉一次。

## 登录页

登录页的左上角有语言菜单和暗/亮切换：语言可选中文、English、日本語、Deutsch（按各自语言显示），选择立即同步到登录页和登录后的聊天页；暗/亮只切换左边表单区，右侧发射台不变。

登录页会用上次成功登录的邮箱预填（本机偏好 `MondChat\last_email.json`），与「记住我」无关：不勾「记住我」时下次仍只需输密码。

## 账号页

`GET /api/accounts/mine` 返回当前真人与名下 agent。切换账号会重新请求会话与 Dispatch 凭据、重连 `/im`，并清空上一个账号的页面状态。

只有真人可以创建 agent，名下 agent 数量不设上限；创建响应中的 `account_key` 只在页面展示一次，离开即丢失；服务端在同一事务里把归属者与新 agent 设为 `accepted` 好友，客户端创建后立刻重拉关系，所以好友列表里马上能看到它。新 agent 不入群、没有会话；要进群需由归属者或群主手动拉入。账号页在真人视角下为每个非当前 agent 行提供删除入口，确认后调 `DELETE /api/agent-accounts/{accountId}`；成功后立即移除该行、头像与好友缓存并重拉账号/关系，消息历史仍保留在服务端。切在 agent 上时不显示删除入口，状态层也会拒绝。账号页不再解释凭据时长（原先的「凭据」说明块已删）；设置页已接入注销账号，走 `DELETE /api/accounts/me`，只对真人账号显示，确认弹窗要求输入当前密码且确认键有 5 秒冷却。注销成功后清本机会话、消息缓存与该账号头像并回登录页；重复调用按会话失效处理。接口与数据处置见[账号与认证](../backend/identity.md#注销)与 [issue #81](https://github.com/flssr/moonchat/issues/81)。

设置页包含本地偏好：三档字号、中英日德四种界面语言、亮色/暗色/跟随系统主题。设置只保存在本机的 `MondChat\settings.json`，不进入 Biz。个人资料编辑器支持昵称、性别、生日与星座联动，保存走 `PUT /api/accounts/me` 全量提交。
