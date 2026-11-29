<#
  Start opex when you sign in to Windows (WSL2 + Docker Engine inside the distro).

  Registers a per-user Task Scheduler task "opex autostart" that starts the WSL distro at
  logon and keeps it running (a hidden `sleep infinity`), so WSL's idle shutdown never
  stops Docker. Docker starts with the distro (systemd) and the container comes back by
  itself (restart: unless-stopped). No admin rights or .wslconfig changes needed.

  Usage:   powershell -ExecutionPolicy Bypass -File tools\windows\install-autostart.ps1 [-Distro Ubuntu]
  Remove:  powershell -ExecutionPolicy Bypass -File tools\windows\install-autostart.ps1 -Uninstall
#>
param(
  [string]$Distro = 'Ubuntu',
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$name = 'opex autostart'

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "Removed '$name'."
  return
}

$wsl = Join-Path $env:WINDIR 'System32\wsl.exe'
$conhost = Join-Path $env:WINDIR 'System32\conhost.exe'
# conhost --headless runs wsl.exe without a console window.
$action = New-ScheduledTaskAction -Execute $conhost -Argument "--headless `"$wsl`" -d $Distro --exec sleep infinity"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description 'Keeps the WSL distro running so Docker and opex stay up.' -Force | Out-Null
Start-ScheduledTask -TaskName $name
Write-Output "Registered and started '$name' (distro: $Distro)."
