# 一键更新本机 MondChat。
#
# 从 GitHub Release 的 `preview` 标签取 latest.json，下载整份绿色包
# （MondChat-win.zip ≈ Release 目录），校验 sha256 后原地覆盖，再重启。
# 更新由 CI 在每次 main 构建后自动发布，不再打包安装器：
#   https://github.com/flssr/moonchat/releases/download/preview/latest.json
#
# 覆盖只做“新增/替换”，从不删除 {app}\MondChat\（账号缓存、会话、设置）。

param(
    [string]$Feed = 'https://github.com/flssr/moonchat/releases/download/preview/latest.json',
    [switch]$Force,
    [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$app = Split-Path -Parent $here
$exe = Join-Path $app 'MondChat.exe'
$versionFile = Join-Path $here 'version.txt'
$buildFile = Join-Path $here 'build.txt'
$logFile = Join-Path $here 'update.log'

# 和桌面壳共用同一个日志：app 记「拉起更新器」，脚本记「下载/校验/覆盖」的结果。
function Write-UpdateLog([string]$text) {
    try {
        Add-Content -Path $logFile -Value ("{0} [script] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text) -Encoding utf8
    } catch {
        # 日志写不进去不影响更新。
    }
}

Write-UpdateLog "开始：current=/ feed="

$currentVersion = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { '未知' }
$currentBuild = 0
if (Test-Path $buildFile) { [void][int]::TryParse((Get-Content $buildFile -Raw).Trim(), [ref]$currentBuild) }

Write-UpdateLog "开始：current=$currentVersion (build $currentBuild) feed=$Feed"

Write-Host "MondChat 当前版本：$currentVersion (build $currentBuild)" -ForegroundColor Cyan
Write-Host '正在检查更新 ...'

# Release 资产按 octet-stream 下发：PS 5.1 的 Invoke-WebRequest 会给出 byte[]，
# 必须自己按 UTF-8 解码再解析，不能指望它自动反序列化。
try {
    $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $res = Invoke-WebRequest -Uri "$Feed`?t=$stamp" -UseBasicParsing -Headers @{ 'User-Agent' = 'MondChat-Updater' }
    $body = if ($res.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($res.Content) } else { [string]$res.Content }
    $latest = $body.TrimStart([char]0xFEFF) | ConvertFrom-Json
} catch {
    Write-UpdateLog "检查更新失败：$($_.Exception.Message)"
    Write-Host "检查更新失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

$newVersion = [string]$latest.version
$newBuild = [int]$latest.build
Write-Host "线上版本：$newVersion (build $newBuild)"

if ($newBuild -le $currentBuild -and -not $Force) {
    Write-UpdateLog "已是最新：$currentBuild >= $newBuild"
    Write-Host '已经是最新版。' -ForegroundColor Green
    Start-Sleep -Seconds 2
    exit 0
}

# 下载到安装目录自己的 staging：从应用里拉起的 powershell 写系统 TEMP 可能被拒
# （UnauthorizedAccessException），安装目录则一定可写（update.log 就写在这）。
$work = Join-Path $here 'staging'
New-Item -ItemType Directory -Force $work | Out-Null
$zip = Join-Path $work "MondChat-win-$newBuild.zip"
if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue }
Write-UpdateLog "下载：$($latest.url) → $zip"
Write-Host "下载 $($latest.url) ..."
try {
    Invoke-WebRequest -Uri $latest.url -OutFile $zip -UseBasicParsing
} catch {
    Write-UpdateLog "下载失败：$($_.Exception.Message)"
    Write-Host "下载失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
if ($latest.sha256 -and $hash -ne $latest.sha256.ToLower()) {
    Remove-Item $zip -Force
    Write-UpdateLog "校验失败：$hash != $($latest.sha256)"
    Write-Host "校验失败：下载件 sha256 是 $hash，期望 $($latest.sha256)" -ForegroundColor Red
    exit 1
}

# 只关同目录的那个实例；别误杀用户从别处启动的副本。
# 从设置里点「更新」时是 app 自己拉起本脚本再退出，所以要等它真的退出再覆盖文件。
$running = Get-Process MondChat -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app*" }
if ($running) {
    Write-Host '关闭正在运行的 MondChat ...'
    $running | Stop-Process -Force
}
for ($i = 0; $i -lt 40; $i++) {
    if (-not (Get-Process MondChat -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app*" })) { break }
    Start-Sleep -Milliseconds 250
}

$stage = Join-Path $work "unpack-$newBuild"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
Expand-Archive -Path $zip -DestinationPath $stage -Force

# /E 而不是 /MIR：产物里没有的文件一律不删，私有数据目录因此完全不受影响。
& robocopy $stage $app /E /R:3 /W:2 /NFL /NDL /NJH /NJS /XD (Join-Path $app 'MondChat') | Out-Null
if ($LASTEXITCODE -ge 8) {
    Write-UpdateLog "覆盖失败：robocopy $LASTEXITCODE"
    Write-Host "覆盖失败：robocopy 退出码 $LASTEXITCODE（新的 MondChat.exe 可能仍被占用）" -ForegroundColor Red
    exit 1
}

# 绿色包里带的是构建时写好的版本戳；万一缺失，按线上值补齐。
if (-not (Test-Path $versionFile)) { Set-Content -Path $versionFile -Value $newVersion -Encoding utf8 }
if (-not (Test-Path $buildFile)) { Set-Content -Path $buildFile -Value $newBuild -Encoding utf8 }

Remove-Item $zip -Force
Remove-Item $stage -Recurse -Force

Write-UpdateLog "完成：$newVersion (build $newBuild)"
Write-Host "更新完成：$newVersion (build $newBuild)" -ForegroundColor Green
if (-not $NoLaunch -and (Test-Path $exe)) {
    Start-Process -FilePath $exe -WorkingDirectory $app
}
