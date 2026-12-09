# QuintanarMotion one-click setup for Windows (Claude Desktop). The server wraps this script in
# "Set up QuintanarMotion.cmd" inside the invite pack, with the server address, name and invite key baked in.
# Windows PowerShell 5.1 or later; no admin rights needed.
#
# 1. Checks the server and the invite.  2. Uses Node.js 18+ from PATH or ~/.quintanar-motion/node, else downloads the
# official portable Node LTS there.  3. Downloads the connector to ~/.quintanar-motion/bridge.mjs.  4. Closes Claude if
# it is open, adds the "quintanar" server to every Claude Desktop config file.  5. Sets up AI CLIs if any are installed.
# 6. Puts "Open QuintanarMotion" on the Desktop.  7. Starts Claude again.
# Test switches (env): QM_DRY_RUN=1 prints every action and changes nothing; QM_NO_RESTART=1 never stops/starts Claude;
# QM_SKIP_CLI=1 skips the CLI setup; QM_PRIVATE_NODE=1 ignores Node on PATH; QM_DESKTOP=<folder> for the shortcut.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$QmOrigin = '__QM_ORIGIN__'
$QmUser = '__QM_USER__'
$QmKey = '__QM_KEY__'
$Dry = $env:QM_DRY_RUN -eq '1'
$NoRestart = $env:QM_NO_RESTART -eq '1'
$Step = 'starting'

function Say([string]$m) { Write-Host $m }
function Dry([string]$m) { Write-Host "[dry-run] would $m" -ForegroundColor DarkGray }
function Write-Utf8([string]$path, [string]$text) {
	$dir = Split-Path -Parent $path
	if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
	[IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}
function Node-Major([string]$exe) {
	try {
		$v = & $exe -v 2>$null
		if ("$v" -match '^v(\d+)\.') { return [int]$Matches[1] }
	} catch { }
	return 0
}

try {
	try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
	$QmDir = Join-Path $env:USERPROFILE '.quintanar-motion'

	Say ''
	Say '  QuintanarMotion setup'
	Say '  ---------------------'
	Say "  Setting up QuintanarMotion for $QmUser. This takes a minute or two."
	Say '  Please leave this window open until it says "All set".'
	Say ''
	if ($Dry) { Say '[dry-run] Nothing will be changed.' }

	# 1. Server and invite
	$Step = 'checking the connection to the QuintanarMotion server'
	Say '- Checking the connection...'
	try {
		Invoke-WebRequest -UseBasicParsing -Uri "$QmOrigin/api/check" -Headers @{Authorization = "Bearer $QmKey"} | Out-Null
	} catch {
		$code = 0
		if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
		if ($code -eq 401) {
			Say ''
			Write-Host '  This setup file no longer works. Please ask the person who sent it for a new one.' -ForegroundColor Yellow
			return
		}
		throw "the server at $QmOrigin is not reachable ($($_.Exception.Message))"
	}

	# 2. What is installed
	$Step = 'looking for the Claude app'
	$appId = $null
	try {
		$sa = Get-StartApps | Where-Object { $_.Name -eq 'Claude' } | Select-Object -First 1
		if ($sa) { $appId = [string]$sa.AppID }
	} catch { }
	$squirrel = Join-Path $env:LOCALAPPDATA 'AnthropicClaude\claude.exe'
	# Claude Desktop config files: the classic %APPDATA%\Claude one (always), the per-install data folders of newer
	# versions (%LOCALAPPDATA%\Claude-Data\*), and the Store app's redirected copy of %APPDATA%\Claude.
	$targets = @(Join-Path $env:APPDATA 'Claude\claude_desktop_config.json')
	$dataRoot = Join-Path $env:LOCALAPPDATA 'Claude-Data'
	if (Test-Path -LiteralPath $dataRoot) {
		foreach ($d in (Get-ChildItem -LiteralPath $dataRoot -Directory -ErrorAction SilentlyContinue)) { $targets += (Join-Path $d.FullName 'claude_desktop_config.json') }
	}
	$pkgRoot = Join-Path $env:LOCALAPPDATA 'Packages'
	if (Test-Path -LiteralPath $pkgRoot) {
		foreach ($d in (Get-ChildItem -LiteralPath $pkgRoot -Directory -Filter 'Claude_*' -ErrorAction SilentlyContinue)) {
			$r = Join-Path $d.FullName 'LocalCache\Roaming\Claude'
			if (Test-Path -LiteralPath $r) { $targets += (Join-Path $r 'claude_desktop_config.json') }
		}
	}
	$hasDesktop = [bool]$appId -or (Test-Path -LiteralPath $squirrel) -or ($targets.Count -gt 1) -or (Test-Path -LiteralPath (Join-Path $env:APPDATA 'Claude'))
	$clis = @('claude', 'codex', 'gemini') | Where-Object { Get-Command $_ -CommandType Application -ErrorAction SilentlyContinue }
	if (-not $hasDesktop -and -not $clis) {
		Say ''
		Write-Host '  The Claude app is not installed on this computer yet.' -ForegroundColor Yellow
		Say '  Install it from https://claude.ai/download and sign in, then double-click "Set up QuintanarMotion" again.'
		return
	}

	# 3. Node.js
	$Step = 'getting Node.js'
	$node = $null
	$priv = Join-Path $QmDir 'node\node.exe'
	if ((Test-Path -LiteralPath $priv) -and ((Node-Major $priv) -ge 18)) { $node = $priv }
	if (-not $node -and $env:QM_PRIVATE_NODE -ne '1') {
		$c = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
		if ($c -and ((Node-Major $c.Source) -ge 18)) { $node = $c.Source }
	}
	if ($node) {
		Say "- Node.js is ready ($node)."
	} else {
		$arch = 'x64'
		if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { $arch = 'arm64' }
		$tab = (Invoke-WebRequest -UseBasicParsing -Uri 'https://nodejs.org/dist/index.tab').Content
		if ($tab -is [byte[]]) { $tab = [Text.Encoding]::UTF8.GetString($tab) }
		$ver = $null
		foreach ($l in ($tab -split "`n" | Select-Object -Skip 1)) {
			$f = $l.TrimEnd("`r").Split("`t")
			if ($f.Count -ge 10 -and $f[9] -ne '-' -and (",$($f[2])," -like "*,win-$arch-zip,*")) { $ver = $f[0]; break }
		}
		if (-not $ver) { throw 'no Node.js LTS download was found for this computer' }
		$url = "https://nodejs.org/dist/$ver/node-$ver-win-$arch.zip"
		$node = $priv
		if ($Dry) {
			Dry "download $url into $(Join-Path $QmDir 'node')"
		} else {
			Say "- Downloading Node.js $ver (about 35 MB)..."
			$tmp = Join-Path $QmDir 'node-download'
			if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
			New-Item -ItemType Directory -Path $tmp -Force | Out-Null
			$zip = Join-Path $tmp 'node.zip'
			Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
			Add-Type -AssemblyName System.IO.Compression.FileSystem
			[IO.Compression.ZipFile]::ExtractToDirectory($zip, (Join-Path $tmp 'x'))
			$inner = Get-ChildItem -LiteralPath (Join-Path $tmp 'x') -Directory | Select-Object -First 1
			$dest = Join-Path $QmDir 'node'
			if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
			Move-Item -LiteralPath $inner.FullName -Destination $dest
			Remove-Item -LiteralPath $tmp -Recurse -Force
			if ((Node-Major $node) -lt 18) { throw 'Node.js was downloaded but does not start' }
			Say "- Node.js $ver installed in $dest."
		}
	}

	# 4. The connector
	$Step = 'downloading the QuintanarMotion connector'
	$bridge = Join-Path $QmDir 'bridge.mjs'
	if ($Dry) {
		Dry "download $QmOrigin/client/bridge.mjs to $bridge"
	} else {
		if (-not (Test-Path -LiteralPath $QmDir)) { New-Item -ItemType Directory -Path $QmDir -Force | Out-Null }
		Invoke-WebRequest -UseBasicParsing -Uri "$QmOrigin/client/bridge.mjs" -OutFile "$bridge.download"
		Move-Item -LiteralPath "$bridge.download" -Destination $bridge -Force
		Say '- Connector downloaded.'
	}

	# 5. Claude must be closed while its settings change (it rewrites the file while it runs).
	$Step = 'closing Claude'
	$wasRunning = $false
	$procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
		$p = $null
		try { $p = $_.Path } catch { }
		$p -and ([IO.Path]::GetFileName($p) -ieq 'claude.exe') -and ($p -like '*\WindowsApps\Claude_*' -or $p -like '*\AnthropicClaude\*')
	})
	if ($procs.Count -gt 0) {
		$wasRunning = $true
		if ($NoRestart -or $Dry) {
			Dry 'close Claude (it is open) and open it again at the end'
		} else {
			Say '- Claude is open: closing it for a moment (it opens again by itself)...'
			$procs | Stop-Process -Force -ErrorAction SilentlyContinue
			Start-Sleep -Seconds 3
		}
	}

	# 6. Claude Desktop settings
	$Step = 'adding QuintanarMotion to the Claude app settings'
	$env:QM_ORIGIN = $QmOrigin
	$env:QM_USER = $QmUser
	$env:QM_KEY = $QmKey
	$targets = @($targets | Select-Object -Unique)
	if ($Dry) {
		foreach ($t in $targets) { Dry "add the quintanar server ($node `"$bridge`") to $t" }
	} else {
		$bargs = @($bridge)
		foreach ($t in $targets) { $bargs += @('--install-desktop', $t) }
		# Native stderr lines (e.g. Node warnings) must not count as errors here.
		$ErrorActionPreference = 'Continue'
		$out = @(& $node @bargs 2>&1 | ForEach-Object { "$_" })
		$code = $LASTEXITCODE
		$ErrorActionPreference = 'Stop'
		foreach ($l in $out) { Say "  $l" }
		if ($code -ne 0) { throw 'the Claude settings file could not be written' }
		$Step = 'testing the connection'
		$ErrorActionPreference = 'Continue'
		$out = @(& $node $bridge --check 2>$null | ForEach-Object { "$_" })
		$code = $LASTEXITCODE
		$ErrorActionPreference = 'Stop'
		if ($code -ne 0) { throw "the connector could not talk to QuintanarMotion ($($out -join ' '))" }
		Say "- $($out[-1])"
	}

	# 7. AI command-line tools (optional)
	if ($clis -and $env:QM_SKIP_CLI -ne '1') {
		$Step = 'setting up the AI command-line tools'
		Say "- Also setting up: $($clis -join ', ')"
		try {
			$s = (Invoke-WebRequest -UseBasicParsing -Uri "$QmOrigin/install.ps1").Content
			if ($s -is [byte[]]) { $s = [Text.Encoding]::UTF8.GetString($s) }
			& ([scriptblock]::Create($s)) -User $QmUser -Key $QmKey -DryRun:$Dry
		} catch {
			Say '  (The command-line tools could not be set up. The Claude app is not affected.)'
		}
	}

	# 8. Desktop shortcut
	$Step = 'putting the shortcut on the Desktop'
	$desk = $env:QM_DESKTOP
	if (-not $desk) { $desk = [Environment]::GetFolderPath('Desktop') }
	$lnk = Join-Path $desk 'Open QuintanarMotion.url'
	$joinUrl = "$QmOrigin/join/$QmKey"
	if ($Dry) {
		Dry "create $lnk -> $QmOrigin/join/***"
	} else {
		Write-Utf8 $lnk "[InternetShortcut]`r`nURL=$joinUrl`r`n"
		Say '- "Open QuintanarMotion" is on your Desktop.'
	}

	# 9. Open Claude again
	$Step = 'opening Claude again'
	$restarted = $false
	if ($wasRunning -and -not $NoRestart -and -not $Dry) {
		try {
			if ($appId) { Start-Process -FilePath 'explorer.exe' -ArgumentList "shell:AppsFolder\$appId" }
			elseif (Test-Path -LiteralPath $squirrel) { Start-Process -FilePath $squirrel }
			elseif ($procs[0].Path) { Start-Process -FilePath $procs[0].Path }
			$restarted = $true
		} catch { }
	}

	Say ''
	Write-Host '  ==============================================================' -ForegroundColor Green
	Write-Host '   All set!' -ForegroundColor Green
	Write-Host '' -ForegroundColor Green
	if ($restarted) {
		Write-Host '   Claude is opening again. In Claude, ask:' -ForegroundColor Green
	} elseif ($wasRunning) {
		Write-Host '   Close Claude completely and open it again. Then ask:' -ForegroundColor Green
	} elseif ($hasDesktop) {
		Write-Host '   Open Claude and ask:' -ForegroundColor Green
	} else {
		Write-Host '   Install the Claude app from claude.ai/download, open it and ask:' -ForegroundColor Green
	}
	Write-Host '     "Show me my QuintanarMotion videos"' -ForegroundColor Green
	Write-Host '' -ForegroundColor Green
	Write-Host '   To open the editor, double-click "Open QuintanarMotion" on your Desktop.' -ForegroundColor Green
	Write-Host '  ==============================================================' -ForegroundColor Green
	Say ''
	Say '  You can close this window now.'
} catch {
	$why = $_.Exception.Message
	Say ''
	Write-Host '  Sorry, the setup did not finish.' -ForegroundColor Red
	Write-Host "  Please tell the person who sent you this file: `"Setup stopped while $Step`: $why`"" -ForegroundColor Red
}
