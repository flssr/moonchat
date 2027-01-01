# Downloads what third-party.json lists, in exactly those versions, and checks it before anything is used.
# Without options: the components the call program can't run without. -Characters: the nine characters, for personal and
# non-commercial use. -Samples: a model that only the check of imported characters needs.
param([switch]$Characters, [switch]$Samples)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # drawing it takes longer than the download
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = $PSScriptRoot
$list = Get-Content (Join-Path $root 'third-party.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$wanted = @(if ($Characters) { $list.characters }) + @(if ($Samples) { $list.samples })
if (-not $wanted) { $wanted = $list.components }

# GitHub may pack the same commit differently one day, so for those the files are checked instead of the archive.
function Get-ContentHash([string]$folder) {
  $start = (Resolve-Path $folder).ProviderPath.Length + 1
  $names = [string[]]@(Get-ChildItem $folder -Recurse -File | ForEach-Object { $_.FullName.Substring($start).Replace('\', '/') })
  [Array]::Sort($names, [StringComparer]::Ordinal)
  $lines = $names | ForEach-Object { "$_ $((Get-FileHash -LiteralPath (Join-Path $folder $_) -Algorithm SHA256).Hash.ToLower())`n" }
  $sha = [Security.Cryptography.SHA256]::Create()
  return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(-join $lines))).Replace('-', '').ToLower()
}

function Assert-Same([string]$name, [string]$expected, [string]$found) {
  if ($expected -cne $found) { throw "$name 的内容和清单里的校验值不一致，没有使用它。得到的是 $found" }
}

$work = Join-Path $root '.fetch'
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
foreach ($one in $wanted) {
  Write-Host "$($one.name) $($one.version)"
  Write-Host "  许可：$($one.license)"
  Write-Host "  来源：$($one.home)"
  $parts = Join-Path $work 'parts'
  $ready = Join-Path $work 'ready'
  [void](New-Item $parts, $ready -ItemType Directory -Force)
  $file = Join-Path $work 'download'
  Invoke-WebRequest $one.url -OutFile $file -UseBasicParsing
  if ($one.sha512) {
    $sha = [Security.Cryptography.SHA512]::Create()
    $stream = [IO.File]::OpenRead($file)
    try { $found = [Convert]::ToBase64String($sha.ComputeHash($stream)) } finally { $stream.Dispose() }
    Assert-Same $one.name $one.sha512 $found
  }
  if ($one.sha256) { Assert-Same $one.name $one.sha256 (Get-FileHash $file -Algorithm SHA256).Hash.ToLower() }
  if ($one.url -like '*.tgz') {
    & "$env:SystemRoot\System32\tar.exe" -xzf $file -C $parts
    if ($LASTEXITCODE) { throw "$($one.name) 解压失败" }
  } elseif ($one.url -notlike '*.vrm') { [IO.Compression.ZipFile]::ExtractToDirectory($file, $parts) }
  foreach ($entry in $one.files.PSObject.Properties) {
    $from = if ($entry.Name -eq '.') { $file } else { (Resolve-Path (Join-Path $parts $entry.Name)).ProviderPath }
    $to = Join-Path $ready $entry.Value
    [void](New-Item (Split-Path $to -Parent) -ItemType Directory -Force)
    Move-Item -LiteralPath $from $to
  }
  if ($one.content) { Assert-Same $one.name $one.content (Get-ContentHash $ready) }
  foreach ($entry in $one.files.PSObject.Properties) {
    $to = Join-Path (Join-Path $root $one.to) $entry.Value
    [void](New-Item (Split-Path $to -Parent) -ItemType Directory -Force)
    if (Test-Path $to) { Remove-Item $to -Recurse -Force }
    Move-Item -LiteralPath (Join-Path $ready $entry.Value) $to
  }
  Remove-Item $work -Recurse -Force
}
if ($Characters) {
  Write-Host '角色是非官方同人作品，限个人、非商业用途，请保留署名；DeepSeek 娘按 CC BY-NC-SA 4.0 分享。详见 characters 里各自的 LICENSE.md。'
}
Write-Host '完成。'
