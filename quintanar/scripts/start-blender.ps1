# Starts Blender (minimized GUI) with the blender-mcp add-on's server on 127.0.0.1:9876, log in
# %USERPROFILE%\QuintanarMotion\blender.log. Not a logon task (Blender is heavy); the blender_start MCP tool runs it.
# Blender must have a GUI: the add-on cannot serve commands in background mode (-b).
# Does nothing when the port already answers. Override the exe with BLENDER_EXE, the port with BLENDER_MCP_PORT.
$ErrorActionPreference = 'Continue'
$port = if ($env:BLENDER_MCP_PORT) { [int]$env:BLENDER_MCP_PORT } else { 9876 }
$logDir = Join-Path $env:USERPROFILE 'QuintanarMotion'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'blender.log'

function Test-Port {
  $c = New-Object System.Net.Sockets.TcpClient
  try { return $c.ConnectAsync('127.0.0.1', $port).Wait(500) -and $c.Connected } catch { return $false } finally { $c.Close() }
}
if (Test-Port) { exit 0 }

$exe = $env:BLENDER_EXE
if (-not $exe) {
  $found = Get-ChildItem 'C:\Program Files\Blender Foundation\Blender *\blender.exe' -ErrorAction SilentlyContinue | Sort-Object FullName | Select-Object -Last 1
  if ($found) { $exe = $found.FullName }
}
if (-not $exe -or -not (Test-Path $exe)) { "[$(Get-Date -Format s)] Blender not found" | Out-File -Append -Encoding utf8 $log; exit 1 }

"[$(Get-Date -Format s)] starting $exe" | Out-File -Append -Encoding utf8 $log
$startup = Join-Path $PSScriptRoot 'blender-startup.py'
$cmd = "`"$exe`" --python `"$startup`" >> `"$log`" 2>&1"
Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$cmd`"" -WindowStyle Minimized

for ($i = 0; $i -lt 60; $i++) { if (Test-Port) { exit 0 }; Start-Sleep -Milliseconds 500 }
"[$(Get-Date -Format s)] port $port did not open in 30 s" | Out-File -Append -Encoding utf8 $log
exit 1
