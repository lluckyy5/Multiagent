# Runs Shed on a PC nobody signs in to, from the moment Windows starts. Agents then run in the background, without windows.
#   shed-boot.ps1 status         what is set up
#   shed-boot.ps1 install        start with Windows, never sleep on mains power (as administrator)
#   shed-boot.ps1 uninstall      back to starting at sign-in (as administrator, then run install.ps1)
#   shed-boot.ps1 auto-lock      lock the screen right after an automatic sign-in
#   shed-boot.ps1 no-auto-lock   stop doing that
param([ValidateSet('status', 'install', 'uninstall', 'auto-lock', 'no-auto-lock')][string]$Command = 'status')
$ErrorActionPreference = 'Stop'
$App = Split-Path $PSScriptRoot
$Service = Join-Path $App 'server\service.js'
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$Task = 'Shed'

function Need-Admin {
  $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host 'Run this in a PowerShell window opened as administrator.' -ForegroundColor Red; exit 1 }
}
function Has($name) { [bool](Get-ItemProperty -Path $RunKey -Name $name -ErrorAction SilentlyContinue) }
function Show-Status {
  $status = Join-Path $App '.jev-data\remote-status.json'
  $remote = if (Test-Path $status) { Get-Content $status -Raw | ConvertFrom-Json }
  $url = 'not running'
  if ($remote.url) { $url = "$($remote.url) [$($remote.mode)]" }
  Write-Host "Starts with Windows:  $([bool](Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue))"
  Write-Host "Starts at sign-in:    $(Has 'Shed')"
  Write-Host "Locks after sign-in:  $(Has 'ShedLock')"
  Write-Host "Remote address:       $url"
}

switch ($Command) {
  'status' { Show-Status }
  'install' {
    Need-Admin
    $node = (Get-Command node).Source
    & $node $Service stop
    Remove-ItemProperty -Path $RunKey -Name 'Shed' -ErrorAction SilentlyContinue # both would want the same port
    $action = New-ScheduledTaskAction -Execute $node -Argument "`"$Service`" --headless" -WorkingDirectory $App
    $user = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType S4U
    $options = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $Task -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $user -Settings $options -Force | Out-Null
    Start-ScheduledTask -TaskName $Task
    powercfg /change standby-timeout-ac 0
    Show-Status
  }
  'uninstall' {
    Need-Admin
    Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $Task -Confirm:$false -ErrorAction SilentlyContinue
    node $Service stop
    Write-Host 'Shed no longer starts with Windows. Run install.ps1 to start it at sign-in.'
  }
  'auto-lock' { Set-ItemProperty -Path $RunKey -Name 'ShedLock' -Value 'rundll32.exe user32.dll,LockWorkStation'; Show-Status }
  'no-auto-lock' { Remove-ItemProperty -Path $RunKey -Name 'ShedLock' -ErrorAction SilentlyContinue; Show-Status }
}
