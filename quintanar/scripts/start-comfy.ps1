# Starts ComfyUI (portable AMD build) on 127.0.0.1:8188 in a hidden window, log in %USERPROFILE%\QuintanarMotion\comfy.log.
# Used by the "QuintanarMotion ComfyUI" logon task; safe to run by hand (does nothing when ComfyUI already answers).
# Override the install folder with the COMFY_HOME env var (the folder that holds python_embeded and ComfyUI).
$ErrorActionPreference = 'Continue'
$home_ = if ($env:COMFY_HOME) { $env:COMFY_HOME } else { Join-Path $env:USERPROFILE 'ComfyUI\ComfyUI_windows_portable' }
$logDir = Join-Path $env:USERPROFILE 'QuintanarMotion'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'comfy.log'

try {
  Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 'http://127.0.0.1:8188/system_stats' | Out-Null
  exit 0
} catch {}

$py = Join-Path $home_ 'python_embeded\python.exe'
if (-not (Test-Path $py)) { "[$(Get-Date -Format s)] $py not found" | Out-File -Append -Encoding utf8 $log; exit 1 }

# ComfyUI turns MIOpen off on AMD, which makes the 3D convolutions of the video VAEs (Wan, LTX) take minutes on the CPU;
# with MIOpen on they take milliseconds after a one-time kernel build.
$env:COMFYUI_ENABLE_MIOPEN = '1'
$env:MIOPEN_FIND_MODE = 'FAST'
# --fp16-vae: the video VAEs default to bf16, whose 3D convolutions are ~7x slower than fp16 on this GPU (gfx1200).
"[$(Get-Date -Format s)] starting ComfyUI" | Out-File -Append -Encoding utf8 $log
$cmd = "`"$py`" -s ComfyUI\main.py --windows-standalone-build --listen 127.0.0.1 --port 8188 --fp16-vae >> `"$log`" 2>&1"
Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$cmd`"" -WorkingDirectory $home_ -WindowStyle Hidden
