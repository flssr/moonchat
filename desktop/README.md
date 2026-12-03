# MondChat 桌面客户端（Windows）

`frontend/app` 是共享的 Flutter 客户端（Web 入口）；这个工程只加 Windows 侧的平台实现，
界面、状态、API 调用、Dispatch WebSocket 仍然只有一份：

| 能力 | Web（`frontend/app`） | 桌面（这里） |
| --- | --- | --- |
| 本地设置 / 登录态 | `localStorage` | `%APPDATA%\MondChat\*.json`（`lib/storage.dart`） |
| Dispatch 通道 | 浏览器原生 WebSocket（`lib/dispatch/transport_web.dart`） | `dart:io` WebSocket（`lib/dispatch/transport_io.dart`） |
| 窗口 | 浏览器标签页 | 无边框窗口，自定义 32px 标题栏（`lib/title_bar.dart`） |

两端的帧编解码、READY/SYNC 状态机与重连都在共享包 `lib/dispatch/` 与 `AppState` 里；
桌面不再维护第二套 Turms 协议实现。消息发送、历史与已读走 Biz REST。

窗口由 `window_manager` 的 `TitleBarStyle.hidden` 去掉系统标题栏；`DesktopTitleBar` 负责
拖动、双击最大化、最小化/最大化/关闭。登录页传 `edgeToEdge: true`，表单与舞台铺满客户区，
不再保留 Web 的居中卡片边距。

## 构建

需要 Flutter SDK 与 **Visual Studio 2022「使用 C++ 的桌面开发」工作负载**（Windows 桌面构建的前置）。
工程带原生插件，Flutter 在 Windows 上构建插件需要符号链接支持（系统设置里打开“开发者模式”）。

```powershell
.\desktop\build.ps1                                  # 生产默认 https://api.mondchat.com
.\desktop\build.ps1 -ApiBase http://127.0.0.1:8080   # 本地 biz
```

产物：`desktop\build\windows\x64\runner\Release\MondChat.exe`。`assets/` 是构建前从
`frontend/app/assets` 复制出来的，不进 git。

CI 的 `desktop` job 在 `windows-latest` 上跑同一份构建并把整目录作为 `mondchat-windows`
artifact 上传；本机没有 Visual Studio 时，直接下载 artifact 即可。

## 本地开发

```powershell
cd desktop
flutter pub get
Copy-Item -Recurse ..\frontend\app\assets assets
flutter run -d windows --dart-define=MONDCHAT_API_BASE=http://127.0.0.1:8080
```

## 检查

```powershell
cd desktop
flutter analyze
flutter test
```

`test/storage_test.dart` 校验本机文件里的设置、头像与登录态往返；Dispatch 帧与客户端状态机由共享包
`frontend/app` 的 `test/dispatch_client_test.dart` 覆盖。

没开 Windows 开发者模式（不允许建符号链接）时，`flutter pub get` 会卡在建插件符号链接上。
纯 Dart 测试不编译原生插件，把 `windows/` 临时挪开再跑就行：

```powershell
cd desktop
Rename-Item windows windows.__hidden
flutter pub get; flutter analyze; flutter test
Rename-Item windows.__hidden windows
```

## 本机更新

安装包会带 `updater/update-mondchat.ps1`、`updater/更新-MondChat.cmd` 和 `version.txt`，并创建桌面/开始菜单的「更新 MondChat」快捷方式。双击后：

1. 读 `version.txt` 里当前版本；
2. 查 GitHub Release `preview` 的最新 `MondChat-Setup-*.exe`；
3. 有新版本就下载并静默覆盖安装，再启动 `MondChat.exe`。

脚本在 `desktop/updater/`，安装包构建时把它放进 payload 的 `updater/` 目录。

