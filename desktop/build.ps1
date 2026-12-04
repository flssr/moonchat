# 构建 Windows 客户端（MondChat.exe）。需要 Flutter SDK 与 Visual Studio 2022
# 的「使用 C++ 的桌面开发」工作负载；没有这些的机器用 CI 的 desktop job 产物。
#
# 用法：
#   .\desktop\build.ps1
#   .\desktop\build.ps1 -ApiBase http://127.0.0.1:8080
param(
    [string]$ApiBase = 'https://api.mondchat.com',
    # 更新用的构建序号；CI 传 GITHUB_RUN_NUMBER，本地构建留 0 即可（下次发布会自动补上）。
    [int]$Build = 0
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

# frontend/app 是共享包，资源必须复制进桌面包内（见 pubspec.yaml 的 assets）。
$assets = Join-Path $PSScriptRoot 'assets'
Remove-Item -Recurse -Force $assets -ErrorAction SilentlyContinue
Copy-Item -Recurse (Join-Path $repo 'frontend\app\assets') $assets

Push-Location $PSScriptRoot
try {
    flutter build windows --release --dart-define=MONDCHAT_API_BASE=$ApiBase
} finally {
    Pop-Location
}

# 产物目录自带更新脚本与版本戳：整份 Release 目录就是可直接替换的绿色包。
$release = Join-Path $PSScriptRoot 'build\windows\x64\runner\Release'
$updater = Join-Path $release 'updater'
New-Item -ItemType Directory -Force $updater | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'updater\*') $updater -Force
$version = ((Select-String -Path (Join-Path $PSScriptRoot 'pubspec.yaml') -Pattern '^version:\s*(\S+)').Matches[0].Groups[1].Value) -split '\+'
Set-Content (Join-Path $updater 'version.txt') $version[0] -Encoding utf8
Set-Content (Join-Path $updater 'build.txt') $Build -Encoding utf8

Write-Host "产物：$(Join-Path $release 'MondChat.exe')"
