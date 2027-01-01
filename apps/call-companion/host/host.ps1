# Opens the call page in WebView2. The keys stay in this process and Windows Credential Manager.
# -Auto checks everything against local stand-ins for OpenAI, Volcano speech and Doubao with made-up keys, and writes ..\results.
# -Auto -Part bare checks it without any character. -Auto -Part faces draws every expression of every character instead, into ..\results\faces. -Auto -Part import imports
# characters. -Part memory needs the Jadekaninchen stand-in of host\memory-check.mjs, which starts it. -Part keys checks the keys and the delays of Doubao. All parts can run at the same time.
# -Voice calls without pictures. -Agent and -User are the MondChat account ids of the AI to call and of the user: the clients pass them. It then calls at once.
# -Ring lets the AI call the user: a small window that connects to nothing until the user answers.
# For the page about calls in Jadekaninchen: -Query writes the settings of this AI and what there is to choose as JSON,
# -Save reads changes as JSON first, and -Open shows the settings or one dialog instead of calling.
param([switch]$Auto, [ValidateSet('', 'faces', 'import', 'memory', 'keys', 'start', 'calls', 'dial', 'ring', 'goodbye', 'voice', 'bare')][string]$Part = '', [ValidateRange(0, [long]::MaxValue)][long]$Agent = 0, [ValidateRange(0, [long]::MaxValue)][long]$User = 0,
  [switch]$Voice, [switch]$Query, [switch]$Save, [switch]$Ring, [ValidateSet('', 'setup', 'import', 'rvc', 'voice-test', 'design', 'key-openai', 'key-speech', 'key-doubao')][string]$Open = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
function Get-Source { $args | ForEach-Object { Join-Path $PSScriptRoot "$_.cs" } }
$tools = 'CredentialStore', 'KeyRing', 'KeyDialog', 'LiveSessions', 'VoiceDialog', 'VolcanoVoices', 'VoiceSettings', 'CallSounds', 'OwnCharacters', 'SettingsStore', 'CallTools'
$dialog = $Open -eq 'design' -or $Open -like 'key-*'
if ($Query -or $Save -or $dialog) {
  if (-not $Agent) { throw '-Agent is missing' }
  Add-Type -Namespace Native -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);'
  [void][Native.Dpi]::SetProcessDpiAwarenessContext([IntPtr](-4))
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Net.Http, System.Web.Extensions, System.IO.Compression -Path (Get-Source @tools)
  $check = if ($Auto) { $Part } else { [NullString]::Value }
  $calls = New-Object CallTools $root, $Agent, $check
  if ($dialog) {
    [System.Windows.Forms.Application]::EnableVisualStyles()
    if ($Open -eq 'design') { $calls.DesignVoice() } else { $calls.AskForKey($Open.Substring(4)) }
    exit
  }
  # The console's own encoding would lose the Chinese names.
  $utf8 = New-Object Text.UTF8Encoding $false
  $answer = if ($Save) { $calls.Save((New-Object IO.StreamReader ([Console]::OpenStandardInput()), $utf8).ReadToEnd()) } else { $calls.Query() }
  $bytes = $utf8.GetBytes($answer)
  $out = [Console]::OpenStandardOutput()
  $out.Write($bytes, 0, $bytes.Length)
  $out.Flush()
  exit
}
# The AI calls the user. Jadekaninchen sends who and why as JSON, and reads what the user did, one word a line.
if ($Ring) {
  Add-Type -Namespace Native -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);'
  [void][Native.Dpi]::SetProcessDpiAwarenessContext([IntPtr](-4))
  $ask = (New-Object IO.StreamReader ([Console]::OpenStandardInput()), (New-Object Text.UTF8Encoding $false)).ReadToEnd()
  $parts = 'System.Windows.Forms', 'System.Drawing', 'PresentationCore', 'WindowsBase', 'System.Xaml'
  Add-Type -AssemblyName ($parts + 'System.Web.Extensions')
  Add-Type -ReferencedAssemblies ($parts + 'System.Web.Extensions') -Path (Get-Source 'Opening' 'Presence' 'CallSounds' 'RingTone' 'RingWindow')
  $ask = (New-Object Web.Script.Serialization.JavaScriptSerializer).Deserialize($ask, [Collections.Generic.Dictionary[string, object]])
  $why = [Presence]::WhyNot($Auto.IsPresent)
  if ($Auto -and $why -ne 'in-call') { $why = $ask['pretend'] } # whatever the user is doing while it is checked
  if ($why) { [Console]::Out.WriteLine($why); exit }
  [System.Windows.Forms.Application]::EnableVisualStyles()
  [System.Windows.Forms.Application]::Run((New-Object RingWindow $PSCommandPath, $root, $Agent, $User, $ask, $Auto.IsPresent))
  exit
}
# A second start for the same AI only hands its wish to the window that is open. The order is that of HostWindow.Wishes.
$signals = @()
$call = if ($Voice -and -not $Open) { 'voice' } else { $Open }
if ($Agent) {
  $first = $false
  $name = "Local\Mondchat-video-call$(if ($Auto) { '-check' })-$Agent"
  $signals = @(New-Object Threading.EventWaitHandle $false, 'AutoReset', $name, ([ref]$first))
  foreach ($wish in 'setup', 'import', 'rvc', 'voice-test', 'voice') { $signals += New-Object Threading.EventWaitHandle $false, 'AutoReset', "$name-$wish" }
  $here = New-Object Threading.EventWaitHandle $false, 'AutoReset', "$name-here"
  $signals += $here
  if (-not $first) {
    # Windows lets only the program the user just used hand over the foreground.
    Add-Type -Namespace Native -Name Front -MemberDefinition '[DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int process);'
    [void][Native.Front]::AllowSetForegroundWindow(-1)
    $asked = $signals[[Math]::Max(0, [array]::IndexOf(('', 'setup', 'import', 'rvc', 'voice-test', 'voice'), $call))]
    [void]$here.Reset()
    [void]$asked.Set()
    # A window that is only just starting answers within this time too.
    if ($here.WaitOne(8000)) { exit }
    $others = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object {
        $_.ProcessId -ne $PID -and $_.CommandLine -match "host\.ps1.* -Agent $Agent( |$)" -and ($_.CommandLine -match ' -Auto') -eq $Auto.IsPresent -and $_.CommandLine -notmatch ' -(Save|Query|Ring)| -Open (design|key-)' } | ForEach-Object { [int]$_.ProcessId })
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -ReferencedAssemblies System.Windows.Forms -Path (Get-Source 'StuckWindow')
    if (-not [StuckWindow]::Replace($others, -not $Auto)) { exit }
    [void]$asked.Reset()
  }
}
# After a page shares the screen, Windows may mark msedgewebview2.exe as HIGHDPIAWARE. WebView2 then
# fails with 0x8007139F in any window that isn't per-monitor DPI aware.
Add-Type -Namespace Native -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);'
[void][Native.Dpi]::SetProcessDpiAwarenessContext([IntPtr](-4))
$lib = Join-Path $root 'lib'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Net.Http
# Nothing of others is in the repository, so a fresh copy has to fetch it once.
$needed = 'lib\Microsoft.Web.WebView2.Core.dll', 'lib\Microsoft.Web.WebView2.WinForms.dll', 'lib\WebView2Loader.dll', 'web\vendor\livliv-player\dist\index.js', 'web\vendor\three\build\three.module.js', 'web\vendor\three-vrm\three-vrm.module.min.js'
if (@($needed | Where-Object { -not (Test-Path (Join-Path $root $_)) })) {
  $text = "通话程序还缺少第三方组件。请先运行一次：`n$(Join-Path $root 'fetch.cmd')"
  if ($Auto) { throw $text }
  [void][System.Windows.Forms.MessageBox]::Show($text, 'Mondchat 视频通话', 'OK', 'Warning')
  exit 1
}
if ($Auto -and $Part -ne 'bare' -and -not (Test-Path (Join-Path $root 'characters\claude\rig.json'))) { throw '这项检查要用角色。请先运行 fetch-characters.cmd' }
# The native loader is found through PATH.
$env:PATH = "$lib;$env:PATH"
$core = Join-Path $lib 'Microsoft.Web.WebView2.Core.dll'
$forms = Join-Path $lib 'Microsoft.Web.WebView2.WinForms.dll'
[void][Reflection.Assembly]::LoadFrom($core)
[void][Reflection.Assembly]::LoadFrom($forms)
$window = 'Opening', 'Presence', 'VolcanoSpeech', 'VolcanoProblem', 'VolcanoStandIn', 'DoubaoCall', 'DoubaoStandIn', 'RealtimeService', 'RealtimeCall', 'RealtimeStandIn', 'RealtimeChecks', 'VoiceChanger', 'VoiceChangerStandIn', 'JadekaninchenLink', 'CallNote', 'Companion', 'Direct', 'Balance', 'Spending', 'HostWindow', 'HostChecks', 'MemoryChecks', 'KeyChecks', 'DialChecks', 'SpendingChecks'
Add-Type -ReferencedAssemblies $core, $forms, System.Windows.Forms, System.Drawing, System.Net.Http, System.Web.Extensions, System.IO.Compression -Path (Get-Source @tools @window)
[System.Windows.Forms.Application]::EnableVisualStyles()
[System.Windows.Forms.Application]::Run((New-Object HostWindow $root, $Auto.IsPresent, $Part, $Agent, $User, ([Threading.EventWaitHandle[]]$signals), $call))
