<#
.SYNOPSIS
  DEVELOPMENT ONLY. Provision an IMS beacon over USB serial, without typing or pasting into a console.
  Needs the developer firmware (pio run -e esp32dev-serial -t upload): a normal 0.2.0 build refuses 'set' and
  'settime' over USB. Rooms are set up from the dashboard instead: Gates > Sync, over Bluetooth (docs/03 section 6).

.DESCRIPTION
  Sends the same commands as docs/03-beacon-firmware.md section 6 and checks each reply.
  Close any other serial console first (esptool-js: click Stop / Disconnect), or the COM port is busy.

.EXAMPLE
  # Bench test, no Wi-Fi: room 1, a random test key, clock set from this PC (lost when the board restarts)
  powershell -ExecutionPolicy Bypass -File provision-beacon.ps1 -Room 1 -SetTime

.EXAMPLE
  # With Wi-Fi for NTP time; asks for the password without showing it
  powershell -ExecutionPolicy Bypass -File provision-beacon.ps1 -Room 1 -Ssid "IMS-BEACON"

.EXAMPLE
  # Real room: the key from the server's room registry (Secrets Manager)
  powershell -ExecutionPolicy Bypass -File provision-beacon.ps1 -Room 4660 -Key <64 hex> -Ssid "IMS-BEACON"
#>
param(
  [Parameter(Mandatory = $true)][ValidateRange(0, 65535)][int]$Room,
  [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$Key,  # omit: keep the board's key, or generate a test key if it has none
  [string]$Ssid,
  [string]$Port,                                       # e.g. COM5; omit to auto-detect a CP210x / CH340 board
  [switch]$SetTime,                                    # bench test without Wi-Fi
  [switch]$NewTestKey                                  # replace the board's key with a fresh random test key
)

$ErrorActionPreference = 'Stop'

function Find-BeaconPort {
  $devices = Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '(CP210x|CH340|CH343|CH910|USB-SERIAL|USB Serial).*\((COM\d+)\)' }
  $found = @($devices | ForEach-Object { if ($_.Name -match '\((COM\d+)\)') { $Matches[1] } })
  if ($found.Count -eq 0) { throw 'No ESP32 USB-serial port found. Is the board plugged in and is the CP210x/CH340 driver installed?' }
  if ($found.Count -gt 1) { throw "More than one serial board found ($($found -join ', ')). Pass -Port COMx." }
  return $found[0]
}

function Send-Command([System.IO.Ports.SerialPort]$sp, [string]$command, [string]$label) {
  $sp.DiscardInBuffer()
  $sp.Write($command + "`r")
  $deadline = (Get-Date).AddSeconds(4)
  $buffer = ''
  $reply = $null
  while ((Get-Date) -lt $deadline) {
    $buffer += $sp.ReadExisting()
    if ($buffer -match '(?m)^(ok.*?|error: .*?)\r?$') { $reply = $Matches[1]; break }
    Start-Sleep -Milliseconds 50
  }
  if (-not $reply) { $reply = 'no reply' }
  Write-Host ('  {0,-34} {1}' -f $label, $reply)
  if ($reply -notlike 'ok*') { throw "The beacon did not accept '$label': $reply" }
}

function Read-For([System.IO.Ports.SerialPort]$sp, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  $text = ''
  while ((Get-Date) -lt $deadline) { $text += $sp.ReadExisting(); Start-Sleep -Milliseconds 100 }
  return $text
}

if (-not $Port) { $Port = Find-BeaconPort }
Write-Host "Beacon on $Port"

$sp = New-Object System.IO.Ports.SerialPort $Port, 115200, 'None', 8, 'One'
$sp.DtrEnable = $false   # do not pull the board into reset or download mode
$sp.RtsEnable = $false
try { $sp.Open() } catch { throw "$Port is busy. Click Stop / Disconnect in the esptool-js page and close other serial monitors, then try again." }

try {
  Start-Sleep -Milliseconds 300
  $sp.DiscardInBuffer()

  # Does the board already have a key?
  $sp.Write("show`r")
  $before = Read-For $sp 1
  if ($before -notmatch 'fw=') { throw 'No reply from the beacon firmware. Press the board''s EN button and try again.' }
  $hasKey = $before -match 'key=set'

  Write-Host 'Sending settings:'
  Send-Command $sp "set room $Room" "set room $Room"

  if ($Key) {
    Send-Command $sp "set key $Key" 'set key (from -Key)'
  } elseif ($NewTestKey -or -not $hasKey) {
    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $testKey = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    Send-Command $sp "set key $testKey" 'set key (new random test key)'
    $testKey = $null
    Write-Host '    Test key: kept only on the board, never shown. Fine for mock mode; real rooms use -Key.'
  } else {
    Write-Host '  key                                kept (the board already has one)'
  }

  $needsReboot = $false
  if ($Ssid) {
    $secure = Read-Host "  Wi-Fi password for '$Ssid'" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $pass = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    Send-Command $sp "set ssid $Ssid" "set ssid $Ssid"
    Send-Command $sp "set pass $pass" 'set pass ********'
    $pass = $null
    $needsReboot = $true
  }

  if ($needsReboot) {
    Write-Host 'Rebooting the beacon to connect to Wi-Fi (watching for 25 s)...'
    $sp.DiscardInBuffer()
    $sp.Write("reboot`r")
    $log = Read-For $sp 25
    ($log -split "`r?`n") | Where-Object { $_ -match '^(IMS beacon|state:|wifi:|ntp:|\[.*advertising|waiting|error)' } | ForEach-Object { Write-Host "  $_" }
  }

  if ($SetTime) {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Send-Command $sp "settime $now" "settime $now (this PC's clock)"
    Start-Sleep -Milliseconds 600
  }

  $sp.DiscardInBuffer()
  $sp.Write("show`r")
  $after = Read-For $sp 1
  Write-Host 'Beacon now reports:'
  ($after -split "`r?`n") | Where-Object { $_ -match '^(fw=|time=)' } | ForEach-Object { Write-Host "  $_" }
  if ($after -match 'state=ADVERTISING') {
    Write-Host 'Broadcasting. Open the app (Detection-only mode), start detection and hold the phone near the board.'
  }
} finally {
  $sp.Close()
}
