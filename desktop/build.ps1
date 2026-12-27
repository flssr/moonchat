# 构建 Windows 客户端（MondChat.exe）。需要 Flutter SDK 与 Visual Studio 2022
# 的「使用 C++ 的桌面开发」工作负载；没有这些的机器用 CI 的 desktop job 产物。
#
# Usage:
#   .\desktop\build.ps1
#   .\desktop\build.ps1 -ApiBase https://api.example.com
#   .\desktop\build.ps1 -AllowedUpdateHosts mirrors.example.com
param(
    [string]$ApiBase = 'http://127.0.0.1:8080',
    # Extra comma-separated hosts trusted for update downloads; defaults to MONDCHAT_UPDATE_ALLOWED_HOSTS.
    [string]$AllowedUpdateHosts = $env:MONDCHAT_UPDATE_ALLOWED_HOSTS,
    # Update build number; CI passes GITHUB_RUN_NUMBER, local builds can leave 0.
    [int]$Build = 0
)

$ErrorActionPreference = 'Stop'

$dartDefines = @("--dart-define=MONDCHAT_API_BASE=$ApiBase")
if (-not [string]::IsNullOrWhiteSpace($AllowedUpdateHosts)) {
    $dartDefines += "--dart-define=MONDCHAT_UPDATE_ALLOWED_HOSTS=$AllowedUpdateHosts"
}

Push-Location $PSScriptRoot
try {
    flutter build windows --release @dartDefines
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
