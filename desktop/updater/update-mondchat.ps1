# 一键更新本机 MondChat。
# 从 GitHub Release 的 `preview` 标签下载最新的 MondChat-Setup-*.exe，
# 静默覆盖安装后再启动。由安装包放进 {app}\updater\，并创建桌面/开始菜单快捷方式。
param(
    [string]$Repo = 'flssr/moonchat',
    [string]$Tag = 'preview',
    [switch]$Force,
    [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$appDir = Split-Path -Parent $here
$versionFile = Join-Path $here 'version.txt'
$current = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { '0.0.0' }

Write-Host "MondChat 当前版本：$current" -ForegroundColor Cyan
Write-Host '正在检查 GitHub Release ...'

try {
    $release = Invoke-RestMethod `
        -Uri "https://api.github.com/repos/$Repo/releases/tags/$Tag" `
        -Headers @{ 'User-Agent' = 'MondChat-Updater' }
} catch {
    Write-Host "检查更新失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

$asset = $release.assets |
    Where-Object { $_.name -like 'MondChat-Setup-*.exe' } |
    Sort-Object updated_at -Descending |
    Select-Object -First 1
if (-not $asset) {
    Write-Host "Release '$Tag' 里没有 MondChat-Setup-*.exe" -ForegroundColor Red
    exit 1
}

$newVersion = $asset.name -replace '^MondChat-Setup-', '' -replace '\.exe$', ''
Write-Host "最新版本：$newVersion"
if ($newVersion -eq $current -and -not $Force) {
    Write-Host '已经是最新版。' -ForegroundColor Green
    Start-Sleep -Seconds 2
    exit 0
}

$target = Join-Path $env:TEMP $asset.name
Write-Host "下载 $($asset.name) ..."
Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $target -UseBasicParsing
Write-Host '下载完成，开始安装（窗口会自动关闭）...'

$process = Start-Process -FilePath $target `
    -ArgumentList '/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES' `
    -Wait -PassThru
if ($process.ExitCode -ne 0) {
    Write-Host "安装失败，退出码 $($process.ExitCode)。安装包：$target" -ForegroundColor Red
    exit 1
}

$exe = Join-Path $appDir 'MondChat.exe'
if (-not $NoLaunch -and (Test-Path $exe)) {
    Start-Process -FilePath $exe
}
Write-Host '更新完成。' -ForegroundColor Green
