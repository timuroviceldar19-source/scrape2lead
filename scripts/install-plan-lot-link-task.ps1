param(
  [string]$TaskName = 'Scrape2Lead Hourly Plan-Lot Link',
  [int]$MinuteOfHour = 15,
  [int]$RecentDays = 30,
  [string]$LogPath = 'runs/plan-lot-link-scheduler.log',
  [string]$ReportPath = 'runs/plan-lot-link-last-report.json',
  [string]$Description = 'Hourly incremental Bitrix24 Plan <-> Lot linking (single-writer Windows host)'
)
$ErrorActionPreference = 'Stop'
if ($MinuteOfHour -lt 0 -or $MinuteOfHour -gt 59) {
  throw "MinuteOfHour must be between 0 and 59, got $MinuteOfHour"
}

$runner = Join-Path $PSScriptRoot 'run-plan-lot-link.ps1'
if (-not (Test-Path -LiteralPath $runner)) {
  throw "Runner not found: $runner"
}

$now = Get-Date
$startAt = Get-Date -Year $now.Year -Month $now.Month -Day $now.Day -Hour $now.Hour -Minute $MinuteOfHour -Second 0
if ($startAt -le $now) {
  $startAt = $startAt.AddHours(1)
}

$arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`" -RecentDays $RecentDays -LogPath `"$LogPath`" -ReportPath `"$ReportPath`""
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory (Split-Path -Parent $PSScriptRoot)
$trigger = New-ScheduledTaskTrigger -Once -At $startAt -RepetitionInterval (New-TimeSpan -Hours 1)
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 45)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description $Description `
  -Force | Out-Null

Get-ScheduledTask -TaskName $TaskName | Select-Object TaskName, State
Get-ScheduledTaskInfo -TaskName $TaskName | Select-Object TaskName, NextRunTime, LastRunTime, LastTaskResult
