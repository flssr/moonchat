# MondChat 桌面客户端（Windows）

这是 MondChat 唯一的客户端工程：界面、状态、API 调用、Dispatch WebSocket 与 Windows 平台实现都在这里。客户端不再构建 Flutter Web。

## 结构

| 文件 | 用途 |
| --- | --- |
| `lib/main.dart` | Windows 入口、窗口初始化、注入本机存储与更新器 |
| `lib/app.dart` | `MondChatApp`：主题、登录页/主界面切换 |
| `lib/api/` | Biz REST 客户端与传输模型 |
| `lib/dispatch/` | Protobuf 帧、`dart:io` WebSocket、READY/心跳与重连 |
| `lib/state/app_state.dart` | 身份、账号、好友、群、消息与 SYNC 状态机 |
| `lib/ui/` | 登录、消息、联系人、账号与通用组件 |
| `lib/storage.dart` | `%APPDATA%\MondChat\*.json` 本机设置、头像与登录态 |
| `lib/shell.dart`、`lib/title_bar.dart` | 无边框窗口与自定义标题栏 |
| `lib/updater.dart` | 应用内检查更新与拉起更新脚本 |

窗口用 `window_manager` 的 `TitleBarStyle.hidden` 去掉系统标题栏；`DesktopTitleBar` 负责拖动、双击最大化、最小化/最大化/关闭。登录页以 `edgeToEdge: true` 铺满客户区，不再保留网页的居中卡片边距。

最小化只收到任务栏，进程继续收消息；标题栏关闭、Alt+F4 与任务栏关闭都先落盘会话缓存再退出。客户端没有托盘图标，也没有关闭确认弹窗。

## 构建

需要 Flutter SDK 和 **Visual Studio 2022「使用 C++ 的桌面开发」工作负载**（Windows 桌面构建的前置）。工程带原生插件，Flutter 在 Windows 上构建插件需要符号链接支持（系统设置里打开“开发者模式”）。

```powershell
.\desktop\build.ps1                                  # 默认指向 http://127.0.0.1:8080
.\desktop\build.ps1 -ApiBase https://api.example.com # 指定 API 入口
.\desktop\build.ps1 -AllowedUpdateHosts mirrors.example.com # 追加可信更新下载域名
```

官方发版由 CI 在编译期通过 `--dart-define=MONDCHAT_API_BASE=...` 注入生产 API 地址，源码不硬编码生产域名；更新下载默认只信任 `github.com`、`objects.githubusercontent.com` 与 `release-assets.githubusercontent.com`，可用 `MONDCHAT_UPDATE_ALLOWED_HOSTS` 追加逗号分隔的主机名。

产物：`desktop\build\windows\x64\runner\Release\MondChat.exe`。资源在 `desktop/assets/`，直接进仓库，不再从其它工程复制。

CI 的 `desktop` job 在 `windows-latest` 上跑同一份构建并把整目录作为 `mondchat-windows` artifact 上传；本机没有 Visual Studio 时，直接下载 artifact 即可。

## 本地开发

```powershell
cd desktop
flutter pub get
flutter run -d windows --dart-define=MONDCHAT_API_BASE=http://127.0.0.1:8080
```

## 检查

```powershell
cd desktop
flutter analyze
flutter test
```

`test/` 覆盖共享界面与状态机、Dispatch 协议、账号/资料/设置/注销，以及 `storage_test.dart` 的本机文件往返。

没开 Windows 开发者模式（不允许建符号链接）时，`flutter pub get` 会卡在建插件符号链接上。Dart 测试不编译原生插件，把 `windows/` 临时挪开再跑就行：

```powershell
cd desktop
Rename-Item windows windows.__hidden
flutter pub get; flutter analyze; flutter test
Rename-Item windows.__hidden windows
```

## 本机更新

安装包会带 `updater/update-mondchat.ps1`、`updater/更新-MondChat.cmd` 与 `version.txt`，并创建桌面/开始菜单的「更新 MondChat」快捷方式。双击后：

1. 读 `version.txt` 里当前版本；
2. 拉 GitHub Release `preview` 的最新 `latest.json`；
3. 有新版本就下载并静默覆盖安装，再启动 `MondChat.exe`。

脚本在 `desktop/updater/`，安装包构建时把它放进 payload 的 `updater/` 目录。
