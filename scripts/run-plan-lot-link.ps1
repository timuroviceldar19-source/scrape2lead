param(
  [int]$RecentDays = 30,
  [string]$LogPath = 'runs/plan-lot-link-scheduler.log',
  [string]$ReportPath = 'runs/plan-lot-link-last-report.json',
  [switch]$NoComments,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$log = if ([System.IO.Path]::IsPathRooted($LogPath)) { $LogPath } else { Join-Path $root $LogPath }
$report = if ([System.IO.Path]::IsPathRooted($ReportPath)) { $ReportPath } else { Join-Path $root $ReportPath }
New-Item -ItemType Directory -Path (Split-Path -Parent $log) -Force | Out-Null
New-Item -ItemType Directory -Path (Split-Path -Parent $report) -Force | Out-Null

$caCert = Join-Path $root 'certs\rapidssl-tls-rsa-ca-g1.crt'
if (Test-Path -LiteralPath $caCert) {
  $env:NODE_EXTRA_CA_CERTS = $caCert
}

$cliArgs = @(
  'run', 'bitrix:link-gz-plan-lots', '--',
  $(if ($DryRun) { '--dry-run' } else { '--execute' }),
  $(if ($NoComments) { '--no-comments' } else { '--with-comments' }),
  '--only-recent-days', "$RecentDays",
  '--report', $report
)

$startStamp = (Get-Date).ToString('o')
Add-Content -LiteralPath $log -Value "$startStamp scheduler plan-lot-link start mode=$(if ($DryRun) { 'dry-run' } else { 'execute' }) recentDays=$RecentDays comments=$(if ($NoComments) { 'off' } else { 'on' })" -Encoding utf8

# npm writes notices/warnings to stderr even on success. Under 'Stop' PowerShell
# turns those into NativeCommandError, so collect stderr as plain text instead.
$ErrorActionPreference = 'Continue'
& npm.cmd @cliArgs 2>&1 |
  ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { $_ } } |
  Out-File -LiteralPath $log -Append -Encoding utf8
$code = $LASTEXITCODE
$ErrorActionPreference = 'Stop'

$endStamp = (Get-Date).ToString('o')
$status = if ($code -eq 0) { 'ok' } else { 'failed' }
Add-Content -LiteralPath $log -Value "$endStamp scheduler plan-lot-link status=$status exit=$code recentDays=$RecentDays" -Encoding utf8

# Self-heal newly rotated or malformed zakup.gov.kz URLs on recent deals (last 45 days).
$repairReport = Join-Path $root 'runs\zakup-link-repair-last-report.json'
$repairDays = [Math]::Max($RecentDays, 45)
$repairArgs = @(
  'run', 'bitrix:repair-zakup-links', '--',
  $(if ($DryRun) { '--dry-run' } else { '--execute' }),
  '--only-recent-days', "$repairDays",
  '--report', $repairReport
)
$repairStart = (Get-Date).ToString('o')
Add-Content -LiteralPath $log -Value "$repairStart scheduler zakup-link-repair start mode=$(if ($DryRun) { 'dry-run' } else { 'execute' }) recentDays=$repairDays" -Encoding utf8
$ErrorActionPreference = 'Continue'
& npm.cmd @repairArgs 2>&1 |
  ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { $_ } } |
  Out-File -LiteralPath $log -Append -Encoding utf8
$repairCode = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
$repairEnd = (Get-Date).ToString('o')
$repairStatus = if ($repairCode -eq 0) { 'ok' } else { 'failed' }
Add-Content -LiteralPath $log -Value "$repairEnd scheduler zakup-link-repair status=$repairStatus exit=$repairCode recentDays=$repairDays" -Encoding utf8

if ($code -ne 0) { exit $code }
exit $repairCode
