# MondChat Windows in-place updater (UTF-8 BOM required for PowerShell 5.1).
#
# Supports two modes:
# 1) Standalone shortcut (`更新-MondChat.cmd`): fetches latest.json over HTTPS,
#    downloads the zip to a `.part` file, verifies size + SHA-256, and applies in-place.
# 2) Staged in-app apply (`-StagedZip` or `-StagedInstaller`): re-verifies SHA-256,
#    waits for parent PID exit, runs transactional backup + rollback on portable zips
#    (never touching `{app}\MondChat\` user data) or silent Inno Setup, and relaunches.

param(
    [string]$Feed = 'https://github.com/flssr/moonchat/releases/download/preview/latest.json',
    [string]$AllowedHosts = '',
    [string]$AppDir = '',
    [string]$StagedZip = '',
    [string]$StagedInstaller = '',
    [string]$ExpectedSha256 = '',
    [int]$ParentPid = 0,
    [string]$TargetVersion = '',
    [int]$TargetBuild = 0,
    [string]$TargetChannel = 'stable',
    [string]$ResultFile = '',
    [switch]$Force,
    [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -le 5) {
    # Isolate Windows PowerShell 5.1 from inherited PowerShell 7 PSModulePath entries
    # that shadow built-in Utility/Management/Archive modules with Core-only manifests.
    $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
}
$here = $PSScriptRoot
$appRaw = if (-not [string]::IsNullOrWhiteSpace($AppDir)) { $AppDir } else { Split-Path -Parent $here }
$app = [IO.Path]::GetFullPath($appRaw)
$updaterDir = Join-Path $app 'updater'
$exe = Join-Path $app 'MondChat.exe'
$versionFile = Join-Path $updaterDir 'version.txt'
$buildFile = Join-Path $updaterDir 'build.txt'
$channelFile = Join-Path $updaterDir 'channel.txt'
$logFile = Join-Path $updaterDir 'update.log'

function Write-UpdateLog([string]$text) {
    try {
        if (-not (Test-Path $updaterDir)) { New-Item -ItemType Directory -Force $updaterDir | Out-Null }
        Add-Content -Path $logFile -Value ("{0} [script] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text) -Encoding utf8
    } catch {
        # Logging failure must never block update apply or rollback.
    }
}

function Write-ApplyResult([string]$status, [string]$code, [string]$message) {
    if ([string]::IsNullOrWhiteSpace($ResultFile)) { return }
    try {
        $parent = Split-Path -Parent $ResultFile
        if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force $parent | Out-Null }
        $payload = @{ status = $status; code = $code; message = $message } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText($ResultFile, $payload, [Text.UTF8Encoding]::new($false))
    } catch {
        # Best-effort failure handoff to the next app launch.
    }
}

function Test-Sha256Hex([string]$value) {
    return (-not [string]::IsNullOrWhiteSpace($value)) -and ($value.Trim() -match '^[0-9a-fA-F]{64}$')
}

function Get-FileSha256Hex([string]$path) {
    # Use .NET SHA256 directly so hashing never depends on Get-FileHash module auto-loading.
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($path)
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant()
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

function Get-AllowedUpdateHostList {
    $hosts = @(
        'github.com',
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com'
    )
    if (-not [string]::IsNullOrWhiteSpace($AllowedHosts)) {
        foreach ($entry in $AllowedHosts.Split(',')) {
            $candidate = $entry.Trim().ToLowerInvariant()
            if ($candidate.Length -gt 0 -and $hosts -notcontains $candidate) {
                $hosts += $candidate
            }
        }
    }
    return $hosts
}

function Test-AllowedUpdateUrl([string]$url) {
    if ([string]::IsNullOrWhiteSpace($url)) { return $false }
    $uri = $null
    if (-not [Uri]::TryCreate($url, [UriKind]::Absolute, [ref]$uri)) { return $false }
    if ($uri.Scheme -ne 'https') { return $false }
    if ([string]::IsNullOrWhiteSpace($uri.Host)) { return $false }
    if (-not [string]::IsNullOrEmpty($uri.UserInfo)) { return $false }
    $allowedHosts = Get-AllowedUpdateHostList
    return $allowedHosts -contains $uri.Host.ToLowerInvariant()
}

function Invoke-AllowedWebRequest {
    param(
        [string]$Url,
        [string]$OutFile = ''
    )
    $redirectStatuses = @(301, 302, 303, 307, 308)
    $maxRedirects = 10
    $redirects = 0
    $current = $Url
    while ($true) {
        if (-not (Test-AllowedUpdateUrl $current)) {
            throw "拒绝不受信任的更新地址：$current"
        }
        $params = @{
            Uri = $current
            UseBasicParsing = $true
            MaximumRedirection = 0
            Headers = @{ 'User-Agent' = 'MondChat-Updater' }
        }
        if (-not [string]::IsNullOrWhiteSpace($OutFile)) {
            $params['OutFile'] = $OutFile
            $params['PassThru'] = $true
        }
        $response = $null
        $requestError = $null
        $status = 0
        $location = ''
        try {
            $response = Invoke-WebRequest @params -ErrorAction SilentlyContinue -ErrorVariable requestError
        } catch {
            $webResponse = $_.Exception.Response
            if ($null -eq $webResponse) { throw }
            $status = [int]$webResponse.StatusCode
            if ($redirectStatuses -notcontains $status) { throw }
            $location = [string]$webResponse.Headers['Location']
        }
        if ($null -ne $response) {
            $status = [int]$response.StatusCode
            if ($redirectStatuses -contains $status) {
                $location = [string]$response.Headers['Location']
            }
        } elseif ($status -eq 0) {
            if ($null -ne $requestError -and $requestError.Count -gt 0) { throw $requestError[0] }
            throw "更新地址请求失败：$current"
        }
        if ($redirectStatuses -notcontains $status) {
            return $response
        }
        if ([string]::IsNullOrWhiteSpace($location)) {
            throw "更新地址重定向缺少 Location：HTTP $status"
        }
        if ($redirects -ge $maxRedirects) {
            throw "更新地址重定向次数超过 $maxRedirects 次"
        }
        $next = [Uri]::new([Uri]$current, $location)
        $current = $next.AbsoluteUri
        if (-not (Test-AllowedUpdateUrl $current)) {
            throw "拒绝不受信任的更新重定向地址：$current"
        }
        $redirects += 1
    }
}

function Wait-MondChatExit {
    if ($ParentPid -gt 0) {
        for ($i = 0; $i -lt 60; $i++) {
            if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
            Start-Sleep -Milliseconds 250
        }
    }
    $running = Get-Process MondChat -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app*" }
    if ($running) {
        Write-Host '正在关闭运行中的 MondChat ...'
        $running | Stop-Process -Force -ErrorAction SilentlyContinue
    }
    for ($i = 0; $i -lt 40; $i++) {
        if (-not (Get-Process MondChat -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app*" })) { break }
        Start-Sleep -Milliseconds 250
    }
}

function Invoke-PortableApplyWithRollback([string]$zipPath, [string]$expectedHash, [string]$newVer, [int]$newBld, [string]$newCh) {
    if (-not (Test-Path $zipPath)) {
        Write-ApplyResult 'error' 'missing_artifact' "Staged zip missing: $zipPath"
        throw "Staged zip missing: $zipPath"
    }
    if (-not (Test-Sha256Hex $expectedHash)) {
        Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
        Write-ApplyResult 'error' 'hash_mismatch' 'Expected SHA-256 digest is missing or malformed'
        throw 'Expected SHA-256 digest is missing or malformed'
    }
    $actualHash = Get-FileSha256Hex $zipPath
    if ($actualHash -ne $expectedHash.Trim().ToLower()) {
        Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
        Write-UpdateLog "校验失败：$actualHash != $expectedHash"
        Write-ApplyResult 'error' 'hash_mismatch' "SHA-256 mismatch: got $actualHash"
        throw "SHA-256 校验失败：$actualHash != $expectedHash"
    }

    Wait-MondChatExit

    $work = Split-Path -Parent $zipPath
    $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $stage = Join-Path $work "unpack-$stamp"
    $backup = Join-Path $work "backup-$stamp"
    $excludeData = Join-Path $app 'MondChat'
    $excludeStaging = Join-Path $updaterDir 'staging'

    try {
        if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
        Expand-Archive -Path $zipPath -DestinationPath $stage -Force
        if (-not (Test-Path (Join-Path $stage 'MondChat.exe'))) {
            throw '解压产物缺少 MondChat.exe，已中止替换'
        }

        New-Item -ItemType Directory -Force $backup | Out-Null
        & robocopy $app $backup /E /R:3 /W:1 /NFL /NDL /NJH /NJS /XD $excludeData $excludeStaging | Out-Null
        if ($LASTEXITCODE -ge 8) {
            throw "创建回滚备份失败（robocopy 退出码 $LASTEXITCODE）"
        }

        # /E preserves user data under {app}\MondChat\ and never deletes excluded folders.
        & robocopy $stage $app /E /R:5 /W:1 /NFL /NDL /NJH /NJS /XD $excludeData $excludeStaging | Out-Null
        if ($LASTEXITCODE -ge 8) {
            throw "覆盖安装目录失败（robocopy 退出码 $LASTEXITCODE）"
        }

        if (-not (Test-Path $updaterDir)) { New-Item -ItemType Directory -Force $updaterDir | Out-Null }
        if (-not [string]::IsNullOrWhiteSpace($newVer)) { Set-Content -Path $versionFile -Value $newVer -Encoding utf8 }
        if ($newBld -gt 0) { Set-Content -Path $buildFile -Value $newBld -Encoding utf8 }
        if (-not [string]::IsNullOrWhiteSpace($newCh)) { Set-Content -Path $channelFile -Value $newCh -Encoding utf8 }

        Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
        Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue
        if ($ResultFile -and (Test-Path $ResultFile)) { Remove-Item $ResultFile -Force -ErrorAction SilentlyContinue }
        Write-UpdateLog "完成：$newVer (build $newBld)"
    } catch {
        $errMsg = $_.Exception.Message
        Write-UpdateLog "覆盖异常，开始回滚：$errMsg"
        if (Test-Path $backup) {
            & robocopy $backup $app /E /R:5 /W:1 /NFL /NDL /NJH /NJS /XD $excludeData $excludeStaging | Out-Null
            Write-UpdateLog "回滚完成（robocopy=$LASTEXITCODE）"
        }
        Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
        Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue
        Write-ApplyResult 'error' 'apply_failed' "更新失败已回滚：$errMsg"
        if (-not $NoLaunch -and (Test-Path $exe)) {
            Start-Process -FilePath $exe -WorkingDirectory $app
        }
        throw
    }
}

if (-not [string]::IsNullOrWhiteSpace($StagedInstaller)) {
    Write-UpdateLog "开始静默安装器更新：installer=$StagedInstaller version=$TargetVersion build=$TargetBuild"
    if (-not (Test-Path $StagedInstaller)) {
        Write-ApplyResult 'error' 'missing_artifact' "Staged installer missing: $StagedInstaller"
        exit 1
    }
    if (-not (Test-Sha256Hex $ExpectedSha256)) {
        Remove-Item $StagedInstaller -Force -ErrorAction SilentlyContinue
        Write-ApplyResult 'error' 'hash_mismatch' 'Expected SHA-256 digest is missing or malformed'
        exit 1
    }
    $actualHash = Get-FileSha256Hex $StagedInstaller
    if ($actualHash -ne $ExpectedSha256.Trim().ToLower()) {
        Remove-Item $StagedInstaller -Force -ErrorAction SilentlyContinue
        Write-UpdateLog "安装器校验失败：$actualHash != $ExpectedSha256"
        Write-ApplyResult 'error' 'hash_mismatch' "Installer SHA-256 mismatch: $actualHash"
        exit 1
    }

    Wait-MondChatExit
    $installerLog = Join-Path (Split-Path -Parent $StagedInstaller) 'installer.log'
    $proc = Start-Process -FilePath $StagedInstaller -ArgumentList @(
        '/VERYSILENT',
        '/SUPPRESSMSGBOXES',
        '/NORESTART',
        '/CLOSEAPPLICATIONS',
        '/FORCECLOSEAPPLICATIONS',
        "/DIR=$app",
        "/LOG=$installerLog"
    ) -Wait -PassThru
    Remove-Item $StagedInstaller -Force -ErrorAction SilentlyContinue
    if ($proc.ExitCode -ne 0) {
        Write-UpdateLog "静默安装器失败：exit=$($proc.ExitCode)"
        Write-ApplyResult 'error' 'installer_failed' "安装器退出码 $($proc.ExitCode)，已保留原版本"
        if (-not $NoLaunch -and (Test-Path $exe)) {
            Start-Process -FilePath $exe -WorkingDirectory $app
        }
        exit 1
    }
    if (-not (Test-Path $updaterDir)) { New-Item -ItemType Directory -Force $updaterDir | Out-Null }
    if (-not [string]::IsNullOrWhiteSpace($TargetChannel)) { Set-Content -Path $channelFile -Value $TargetChannel -Encoding utf8 }
    if ($ResultFile -and (Test-Path $ResultFile)) { Remove-Item $ResultFile -Force -ErrorAction SilentlyContinue }
    Write-UpdateLog "安装器更新完成：$TargetVersion (build $TargetBuild)"
    if (-not $NoLaunch -and (Test-Path $exe)) {
        Start-Process -FilePath $exe -WorkingDirectory $app
    }
    exit 0
}

if (-not [string]::IsNullOrWhiteSpace($StagedZip)) {
    Write-UpdateLog "开始已校验绿色包原地更新：zip=$StagedZip version=$TargetVersion build=$TargetBuild"
    try {
        Invoke-PortableApplyWithRollback $StagedZip $ExpectedSha256 $TargetVersion $TargetBuild $TargetChannel
    } catch {
        Write-Host "更新失败：$($_.Exception.Message)" -ForegroundColor Red
        exit 1
    }
    if (-not $NoLaunch -and (Test-Path $exe)) {
        Start-Process -FilePath $exe -WorkingDirectory $app
    }
    exit 0
}

# Standalone shortcut mode: check feed, download, verify SHA-256, then apply with rollback.
$currentVersion = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { '未知' }
$currentBuild = 0
if (Test-Path $buildFile) { [void][int]::TryParse((Get-Content $buildFile -Raw).Trim(), [ref]$currentBuild) }

Write-UpdateLog "开始：current=$currentVersion (build $currentBuild) feed=$Feed"
Write-Host "MondChat 当前版本：$currentVersion (build $currentBuild)" -ForegroundColor Cyan
Write-Host '正在检查更新 ...'

if (-not (Test-AllowedUpdateUrl $Feed)) {
    Write-UpdateLog "拒绝不受信任的清单地址：$Feed"
    Write-Host "检查更新失败：清单地址必须为白名单内的 HTTPS 地址 ($Feed)" -ForegroundColor Red
    exit 1
}

try {
    $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $sep = if ($Feed.Contains('?')) { '&' } else { '?' }
    $res = Invoke-AllowedWebRequest -Url "${Feed}${sep}t=${stamp}"
    $body = if ($res.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($res.Content) } else { [string]$res.Content }
    $latest = $body.TrimStart([char]0xFEFF) | ConvertFrom-Json
} catch {
    Write-UpdateLog "检查更新失败：$($_.Exception.Message)"
    Write-Host "检查更新失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

$newVersion = [string]$latest.version
$newBuild = [int]$latest.build
$downloadUrl = [string]$latest.url
$expectedHash = [string]$latest.sha256
$expectedSize = if ($null -ne $latest.size) { [int64]$latest.size } else { 0 }
Write-Host "线上版本：$newVersion (build $newBuild)"

if ($newBuild -le $currentBuild -and -not $Force) {
    Write-UpdateLog "已是最新：$currentBuild >= $newBuild"
    Write-Host '已经是最新版。' -ForegroundColor Green
    Start-Sleep -Seconds 2
    exit 0
}

if (-not (Test-AllowedUpdateUrl $downloadUrl)) {
    Write-UpdateLog "拒绝不受信任的下载地址：$downloadUrl"
    Write-Host "下载失败：下载地址必须为白名单内的 HTTPS 地址 ($downloadUrl)" -ForegroundColor Red
    exit 1
}
if (-not (Test-Sha256Hex $expectedHash)) {
    Write-UpdateLog '清单缺少有效 sha256，拒绝更新'
    Write-Host '更新失败：清单缺少有效的 SHA-256 校验值' -ForegroundColor Red
    exit 1
}

$work = Join-Path $updaterDir 'staging'
New-Item -ItemType Directory -Force $work | Out-Null
$part = Join-Path $work "MondChat-win-$newBuild.zip.part"
$zip = Join-Path $work "MondChat-win-$newBuild.zip"
if (Test-Path $part) { Remove-Item $part -Force -ErrorAction SilentlyContinue }
if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue }
Write-UpdateLog "下载：$downloadUrl → $part"
Write-Host "下载 $downloadUrl ..."
try {
    $null = Invoke-AllowedWebRequest -Url $downloadUrl -OutFile $part
    $actualSize = (Get-Item $part).Length
    if ($actualSize -le 0 -or ($expectedSize -gt 0 -and $actualSize -ne $expectedSize)) {
        throw "下载文件大小异常：实际 $actualSize 字节，期望 $expectedSize 字节"
    }
    Move-Item -Path $part -Destination $zip -Force
} catch {
    if (Test-Path $part) { Remove-Item $part -Force -ErrorAction SilentlyContinue }
    Write-UpdateLog "下载失败：$($_.Exception.Message)"
    Write-Host "下载失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

try {
    Invoke-PortableApplyWithRollback $zip $expectedHash $newVersion $newBuild $TargetChannel
} catch {
    Write-Host "更新失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

Write-Host "更新完成：$newVersion (build $newBuild)" -ForegroundColor Green
if (-not $NoLaunch -and (Test-Path $exe)) {
    Start-Process -FilePath $exe -WorkingDirectory $app
}
