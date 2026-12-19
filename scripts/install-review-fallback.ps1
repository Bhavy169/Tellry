# Run once from PowerShell 7 as the signed-in maintainer. No administrator
# rights, stored password, external scheduler or checkout at runtime.
#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Remove)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Windows Task Scheduler is required.' }
$name = 'Tellry - Chrome Web Store review fallback'
$description = 'Checks for delayed Tellry review runs on jayjay181818/Tellry. Managed by install-review-fallback.ps1.'
$directory = Join-Path $env:LOCALAPPDATA 'Tellry\ReviewMonitor'
$file = 'cws-review-fallback.mjs'
$target = Join-Path $directory $file
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$existing = Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
if ($existing -and ($existing.Description -ne $description -or $existing.Actions.WorkingDirectory -ne $directory)) {
    throw "A different scheduled task already uses $name."
}

if ($Remove) {
    if ($existing) { Unregister-ScheduledTask -TaskPath '\' -TaskName $name -Confirm:$false }
    if ((Test-Path -LiteralPath $target) -and
        (Get-FileHash -LiteralPath $target).Hash -eq (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $file)).Hash) {
        Remove-Item -LiteralPath $target
    }
    return
}

$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$gh = (Get-Command gh.exe -CommandType Application | Select-Object -First 1).Source
$pwsh = Join-Path $PSHOME 'pwsh.exe'
$source = Join-Path $PSScriptRoot $file
# Check connectivity and the existing gh sign-in without starting a workflow.
& $node $source
if ($LASTEXITCODE) { throw 'Review monitor preflight failed.' }

if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory | Out-Null }
if ((Test-Path -LiteralPath $target) -and -not $existing -and
    (Get-FileHash -LiteralPath $target).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
    throw "Another file already exists at $target."
}
Copy-Item -LiteralPath $source -Destination $target
if ((Get-FileHash -LiteralPath $target).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
    throw 'Installed script verification failed.'
}

# Escape single quotes in application paths. The working directory contains a
# fixed copy so switching branches or pulling a PR cannot change the task.
$command = "& '$($node.Replace("'", "''"))' '.\$file' --dispatch '$($gh.Replace("'", "''"))'; exit " + '$LASTEXITCODE'
$action = New-ScheduledTaskAction -Execute $pwsh -WorkingDirectory $directory -Argument (
    '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "' + $command + '"')
$interval = New-TimeSpan -Minutes 15
$trigger = New-ScheduledTaskTrigger -Once -At ((Get-Date) + $interval) -RepetitionInterval $interval
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (
    New-TimeSpan -Minutes 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description $description -Force:([bool]$existing) | Out-Null
Get-ScheduledTaskInfo -TaskName $name -TaskPath '\' | Select-Object TaskName, NextRunTime
