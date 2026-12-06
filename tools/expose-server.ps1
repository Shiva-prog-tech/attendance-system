<#
.SYNOPSIS
  Lets phones on the same Wi-Fi reach the IMS Attendance POC server that runs inside WSL.

.DESCRIPTION
  WSL2 (default NAT networking) gives Linux a private address that phones cannot see. This script
    1. forwards port 4000 on Windows to the server inside WSL (netsh portproxy, as in Microsoft's WSL docs),
    2. allows port 4000 in Windows Firewall (Private networks),
    3. offers to set your Wi-Fi to Private if Windows treats it as Public (Public blocks phones),
    4. prints the Server address to type into the phone app, and checks that it answers.
  Run it in PowerShell opened with "Run as administrator". Run it again after a restart: the WSL address can change.
  The dashboard's Settings page shows whether each step is in place.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File expose-server.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File expose-server.ps1 -AllowPublic   # also allow on Public networks
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File expose-server.ps1 -Remove        # undo everything
#>
param(
  [int]$Port = 4000,
  [switch]$AllowPublic,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$ruleName = "IMS Attendance POC (TCP $Port)"

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host "Open PowerShell with 'Run as administrator' and run this again." -ForegroundColor Red
  exit 1
}

if ($Remove) {
  netsh interface portproxy delete v4tov4 listenport=$Port listenaddress=0.0.0.0 | Out-Null
  Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Write-Host "Removed the port forward and the firewall rule for port $Port." -ForegroundColor Green
  exit 0
}

# This computer's address on the local network: a private address (192.168.x, 10.x, 172.16-31.x) on a real
# adapter, preferring the one with a router (default gateway). VPN and virtual adapters are skipped:
# phones cannot reach those.
$gatewayIfs = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty InterfaceIndex)
$lan = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object {
    $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' -and
    $_.InterfaceAlias -notmatch 'vEthernet|WSL|Loopback|VirtualBox|VMware|Bluetooth|Docker' -and
    $_.AddressState -eq 'Preferred'
  } |
  Sort-Object @{ Expression = { if ($gatewayIfs -contains $_.InterfaceIndex) { 0 } else { 1 } } }, @{ Expression = { if ($_.InterfaceAlias -match 'Wi-?Fi|WLAN|Wireless') { 0 } else { 1 } } })
if ($lan.Count -eq 0) { throw 'This computer has no Wi-Fi or Ethernet address. Connect to the same Wi-Fi as the phone first.' }
$main = $lan[0]

# The server's address inside WSL.
$wslIp = (wsl.exe hostname -I) -split '\s+' | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1
if (-not $wslIp) { throw "Could not read the WSL address. Is WSL running? Try 'wsl hostname -I'." }

# 1. Port forward
if ($lan.IPAddress -contains $wslIp) {
  Write-Host "WSL uses mirrored networking: no port forward needed." -ForegroundColor Green
} else {
  netsh interface portproxy delete v4tov4 listenport=$Port listenaddress=0.0.0.0 | Out-Null
  netsh interface portproxy add v4tov4 listenport=$Port listenaddress=0.0.0.0 connectport=$Port connectaddress=$wslIp | Out-Null
  Write-Host "1. Forwarding Windows port $Port -> WSL $wslIp`:$Port" -ForegroundColor Green
}

# 2. Network type: Windows blocks incoming connections on Public networks.
$profileInfo = Get-NetConnectionProfile -InterfaceIndex $main.InterfaceIndex -ErrorAction SilentlyContinue
if ($profileInfo -and $profileInfo.NetworkCategory -eq 'Public' -and -not $AllowPublic) {
  Write-Host ""
  Write-Host "Windows treats '$($profileInfo.Name)' ($($main.InterfaceAlias)) as a Public network, which blocks phones." -ForegroundColor Yellow
  $answer = Read-Host "Set it to Private? Do this only for your home or office Wi-Fi, not a cafe or airport. [Y/n]"
  if ($answer -eq '' -or $answer -match '^[Yy]') {
    Set-NetConnectionProfile -InterfaceIndex $main.InterfaceIndex -NetworkCategory Private
    Write-Host "2. '$($profileInfo.Name)' is now a Private network." -ForegroundColor Green
  } else {
    Write-Host "2. Left as Public. Phones stay blocked; run again with -AllowPublic to allow port $Port on Public networks too." -ForegroundColor Yellow
  }
} else {
  Write-Host "2. Network type: $(if ($profileInfo) { $profileInfo.NetworkCategory } else { 'unknown' })" -ForegroundColor Green
}

# 3. Firewall rule (created, or updated if it exists)
$profiles = if ($AllowPublic) { @('Domain', 'Private', 'Public') } else { @('Domain', 'Private') }
$existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if ($existing) {
  $existing | Set-NetFirewallRule -Enabled True -Profile $profiles
} else {
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile $profiles | Out-Null
}
Write-Host "3. Firewall: TCP $Port allowed on $($profiles -join ', ') networks" -ForegroundColor Green

Write-Host ""
Write-Host "In the phone app, type this as the Server address:" -ForegroundColor Cyan
Write-Host ("    {0}" -f $main.IPAddress) -ForegroundColor White
Write-Host ("  (full form: http://{0}:{1}/api/v1/beacon; {2})" -f $main.IPAddress, $Port, $main.InterfaceAlias)

try {
  $health = Invoke-RestMethod -Uri ("http://{0}:{1}/api/health" -f $main.IPAddress, $Port) -TimeoutSec 5
  Write-Host ""
  Write-Host ("Check: the server answers on {0} (database {1})." -f $main.IPAddress, $health.data.db) -ForegroundColor Green
} catch {
  Write-Host ""
  Write-Host "Check failed: nothing answered on port $Port. Start the server in WSL first (cd server; npm run dev), then run this again." -ForegroundColor Yellow
}
Write-Host ""
Write-Host ("Test from the phone: open http://{0}:{1} in the phone's browser (Chrome)." -f $main.IPAddress, $Port)
Write-Host "If the IMS Attendance sign-in page appears, the app will connect too."
Write-Host "If it does not: the phone must be on the same Wi-Fi (not mobile data). Some office Wi-Fi blocks devices from"
Write-Host "seeing each other; then turn on the phone's hotspot, connect this computer to it, and run this script again."
