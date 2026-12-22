# Installs Shed from this folder: checks the tools it needs, starts it, and starts it again at each sign-in.
#   powershell -ExecutionPolicy Bypass -File install.ps1              install or update
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall   remove the background service
# Options: -Port 4400, -Laya on|off (the local AI model; needs about 2 GB of free memory), -NoOpen
param([int]$Port = 4378, [ValidateSet('auto', 'on', 'off')][string]$Laya = 'auto', [switch]$Uninstall, [switch]$NoOpen)
$ErrorActionPreference = 'Stop'
$App = $PSScriptRoot
$Data = Join-Path $App '.jev-data'
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$Service = Join-Path $App 'server\service.js'

function Stop-Install($message) { Write-Host "Shed: $message" -ForegroundColor Red; exit 1 }
function Update-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path }
function Need($command, $package, $name) {
  if (Get-Command $command -ErrorAction SilentlyContinue) { return }
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Stop-Install "$name is missing. Install it, then run this again." }
  Write-Host "  Installing $name with winget..."
  winget install --id $package --exact --silent --accept-package-agreements --accept-source-agreements | Out-Null
  Update-Path
  if (-not (Get-Command $command -ErrorAction SilentlyContinue)) { Stop-Install "$name was installed, but this window cannot find it yet. Open a new window and run this again." }
}

if ($Uninstall) {
  Remove-ItemProperty -Path $RunKey -Name 'Shed' -ErrorAction SilentlyContinue
  if (Get-Command node -ErrorAction SilentlyContinue) { node $Service stop }
  Write-Host "Shed is stopped and no longer starts at sign-in. Delete $App to remove everything."
  exit 0
}

Write-Host 'Installing Shed'
Need 'git' 'Git.Git' 'Git'
Need 'node' 'OpenJS.NodeJS.LTS' 'Node.js'
if ([int](node -p 'process.versions.node.split(`.`)[0]') -lt 20) { Stop-Install 'Node.js 20 or newer is needed. Run: winget upgrade OpenJS.NodeJS.LTS' }
if (-not (Test-Path (Join-Path ${env:ProgramFiles(x86)} 'cloudflared\cloudflared.exe'))) { Need 'cloudflared' 'Cloudflare.cloudflared' 'cloudflared' }

$found = 'claude', 'codex', 'gemini', 'opencode', 'pi', 'agy', 'kimi' | Where-Object { Get-Command $_ -ErrorAction SilentlyContinue }
if ($found) { Write-Host "  Found agents: $($found -join ', ')" } else { Write-Host '  No coding agents found yet. Install Claude Code or Codex and Shed picks them up.' }

$node = (Get-Command node).Source
& $node $Service stop
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { Stop-Install "Port $Port is in use. Stop what uses it, or run this again with -Port 4400." }

Push-Location $App
try { npm ci --omit=dev --no-audit --no-fund --loglevel=error; if ($LASTEXITCODE -ne 0) { Stop-Install 'npm could not install the packages Shed needs.' } } finally { Pop-Location }

$memory = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
$useLaya = $Laya -eq 'on' -or ($Laya -eq 'auto' -and $memory -ge 12)
New-Item -ItemType Directory -Force $Data | Out-Null
# Only this account, administrators and Windows itself may read the password hash, device keys and transcripts here.
icacls $Data /inheritance:r /grant:r "$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value | ForEach-Object { "*$_" }):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
$settings = @{ env = @{ PORT = "$Port"; SHED_LAYA = $(if ($useLaya) { '1' } else { '0' }) } } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $Data 'service.json'), $settings)

$start = "Start-Process -WindowStyle Hidden -FilePath '$($node -replace "'", "''")' -ArgumentList '`"$($Service -replace "'", "''")`"' -WorkingDirectory '$($App -replace "'", "''")'"
# Windows allows 260 characters for a Run entry, so the command itself is in a file. The BOM keeps any letter in the path readable.
$startFile = Join-Path $Data 'start.ps1'
[IO.File]::WriteAllText($startFile, $start, (New-Object Text.UTF8Encoding $true))
$entry = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startFile`""
if ($entry.Length -gt 260) { Stop-Install "The path of this folder is too long to start Shed at sign-in. Move it to a shorter path, for example $env:USERPROFILE\shed." }
if (-not (Test-Path $RunKey)) { New-Item $RunKey | Out-Null }
Set-ItemProperty -Path $RunKey -Name 'Shed' -Value $entry
Invoke-Expression $start

Write-Host '  Starting...'
$ready = $false
for ($i = 0; $i -lt 60 -and -not $ready; $i++) {
  try { Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$Port/api/auth/status" | Out-Null; $ready = $true } catch { Start-Sleep 1 }
}
if (-not $ready) { Stop-Install "Shed did not start. See $Data\server.log" }

Write-Host "Shed is running at http://localhost:$Port" -ForegroundColor Green
Write-Host '  1. Set a password in the browser window that opens.'
Write-Host '  2. Scan the QR code with your phone and add Shed to your Home Screen.'
if ($useLaya) { Write-Host '  The first start downloads the Laya model (about 1.7 GB) in the background.' }
else { Write-Host "  The Laya model is off (this PC has $memory GB of memory). Shed matches by words instead. Turn it on with -Laya on." }
if (-not $NoOpen) { Start-Process "http://localhost:$Port" }
