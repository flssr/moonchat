param(
    [Parameter(Mandatory = $true)][string]$PayloadDir,
    [string]$OutputDir = (Join-Path $PSScriptRoot '..\..\dist'),
    [string]$Version = '1.0.0',
    [string]$DisplayVersion = '',
    [string]$OutputBaseFilename = '',
    # 更新用的构建序号，和线上 latest.json 对齐；本地打包留 0。
    [int]$Build = 0,
    [string]$Iscc,
    [string]$Csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($DisplayVersion)) { $DisplayVersion = $Version }
if ([string]::IsNullOrWhiteSpace($OutputBaseFilename)) { $OutputBaseFilename = "MondChat-Setup-$Version" }
New-Item -ItemType Directory -Force $OutputDir | Out-Null
New-Item -ItemType Directory -Force (Join-Path $root 'redist') | Out-Null

if (-not (Test-Path (Join-Path $PayloadDir 'MondChat.exe'))) {
    throw "PayloadDir 里没有 MondChat.exe：$PayloadDir（先用 CI 的 mondchat-windows 产物解压）"
}

# 启动过 app 的本机会把设置/会话写进 exe 同目录的 MondChat\（APPDATA 不可写时才会走这里）；
# 这种私有数据绝不能进安装包。
if (Test-Path (Join-Path $PayloadDir 'MondChat')) {
    throw "PayloadDir 里混进了本机数据目录：$(Join-Path $PayloadDir 'MondChat')（先挪走再打包）"
}

# 「更新 MondChat」靠安装目录里的 {app}\updater\：脚本 + 版本戳跟着产物走。
$updater = Join-Path $PayloadDir 'updater'
New-Item -ItemType Directory -Force $updater | Out-Null
Copy-Item (Join-Path (Split-Path -Parent $root) 'updater\*') $updater -Force
Set-Content (Join-Path $updater 'version.txt') $DisplayVersion -Encoding utf8
Set-Content (Join-Path $updater 'build.txt') $Build -Encoding utf8

if (-not $Iscc) {
    $candidates = @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "${env:ProgramFiles(x86)}\Inno Setup 7\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 7\ISCC.exe"
    )
    $Iscc = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $Iscc) {
        throw '找不到 ISCC.exe：装一个 Inno Setup，或用 -Iscc 指路径'
    }
}

# VC++ 运行库随身带，体验用户不装 vc_redist 也能跑
foreach ($dll in 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll') {
    $sysDll = Join-Path $env:WINDIR "System32\$dll"
    if (Test-Path $sysDll) {
        Copy-Item $sysDll (Join-Path $root 'redist') -Force
    }
}

# 自定义卸载程序（带 logo、再想想 / 残忍离开）
& $Csc /nologo /target:winexe /optimize+ `
    "/out:$(Join-Path $root 'uninstaller\uninstall.exe')" `
    "/win32icon:$(Join-Path $root 'uninstaller\app_icon.ico')" `
    "/resource:$(Join-Path $root 'uninstaller\logo.png'),logo" `
    "/resource:$(Join-Path $root 'uninstaller\app_icon.ico'),appicon" `
    /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
    "$root\uninstaller\Uninstall.cs"
if ($LASTEXITCODE -ne 0) { throw '卸载程序编译失败' }

& $Iscc `
    "/DPayloadDir=$PayloadDir" `
    "/DOutputDir=$OutputDir" `
    "/DMyAppVersion=$Version" `
    "/DMyAppVerName=MondChat $DisplayVersion" `
    "/DOutputBaseFilename=$OutputBaseFilename" `
    "$root\setup.iss"
if ($LASTEXITCODE -ne 0) { throw '安装包编译失败' }

$out = Join-Path $OutputDir "$OutputBaseFilename.exe"
"安装包：$out ($([math]::Round((Get-Item $out).Length / 1MB, 1)) MB)"
