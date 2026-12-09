# Starts the QuintanarMotion host server (build web app, then serve) with a log.
# Used by the "QuintanarMotion Server" logon task; safe to run by hand.
$ErrorActionPreference = 'Continue'
$app = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $env:USERPROFILE 'QuintanarMotion'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'server.log'
Set-Location $app
"[$(Get-Date -Format s)] starting" | Out-File -Append -Encoding utf8 $log
& node scripts/build-web.mjs 2>&1 | Out-File -Append -Encoding utf8 $log
& npx tsx src/server/main.ts 2>&1 | Out-File -Append -Encoding utf8 $log
"[$(Get-Date -Format s)] exited with $LASTEXITCODE" | Out-File -Append -Encoding utf8 $log
