# QuintanarMotion AI client setup for Windows. Served by the QuintanarMotion server; re-run it to update.
#   irm "__QM_ORIGIN__/install.ps1?user=<YourName>" | iex
# Dry run (prints what it would do, changes nothing):
#   $env:QM_DRY_RUN=1; irm "__QM_ORIGIN__/install.ps1?user=<YourName>" | iex
#   & ([scriptblock]::Create((irm "__QM_ORIGIN__/install.ps1?user=<YourName>"))) -DryRun
# For every AI CLI on PATH (claude, codex, gemini) it replaces old QuintanarMotion MCP registrations with one named
# "quintanar", installs a small skill that tells the AI to load the live guide from the server, and writes
# ~/.quintanar-motion/client.json. Windows PowerShell 5.1 or later.
param([switch]$DryRun, [string]$User = '', [string]$Key = '')

& {
	$ErrorActionPreference = 'Stop'
	$QmOrigin = '__QM_ORIGIN__'
	$QmVersion = '__QM_INSTALLER_VERSION__'
	$Dry = [bool]$DryRun
	if ('__QM_DRY__' -eq '1' -or $env:QM_DRY_RUN -eq '1' -or $env:DRY_RUN -eq '1') { $Dry = $true }
	$Name = $User
	if (-not $Name) { $Name = '__QM_USER__' }
	$Pw = $Key
	if (-not $Pw) { $Pw = '__QM_KEY__' }
	if (-not $Pw -and $env:QM_KEY) { $Pw = $env:QM_KEY }
	# Home folder for skills and the marker file (QM_HOME overrides, e.g. for tests).
	$QmHome = $env:QM_HOME
	if (-not $QmHome) { $QmHome = $HOME }
	$DryNote = ''
	if ($Dry) { $DryNote = ' (dry run)' }

	function Say([string]$m) { Write-Host "[quintanar] $m" }
	function Hide([string]$s) {
		if (-not $Pw) { return $s }
		return $s.Replace([uri]::EscapeDataString($Pw), '***').Replace($Pw, '***')
	}
	# Windows command-line quoting (CommandLineToArgvW rules).
	function Quote-Arg([string]$a) {
		if ($a -eq '') { return '""' }
		if ($a -notmatch '[\s"&|<>^%()!]') { return $a }
		$e = $a -replace '(\\*)"', '$1$1\"'
		$e = $e -replace '(\\+)$', '$1$1'
		return '"' + $e + '"'
	}
	# Runs a CLI with exact arguments. npm shims (.cmd) go through cmd.exe with every argument quoted, so "&" in URLs is safe.
	function Invoke-Cli([string]$Exe, [string[]]$CliArgs, [switch]$Change) {
		$line = ($CliArgs | ForEach-Object { Quote-Arg $_ }) -join ' '
		$shown = Hide ("{0} {1}" -f [IO.Path]::GetFileNameWithoutExtension($Exe), $line)
		if ($Change -and $Dry) {
			Say "[dry-run] would run: $shown"
			return @{Code = 0; Out = ''}
		}
		$psi = New-Object System.Diagnostics.ProcessStartInfo
		if ($Exe -match '\.(cmd|bat)$') {
			$psi.FileName = $env:ComSpec
			$psi.Arguments = '/d /s /c "' + '"' + $Exe + '" ' + $line + '"'
		} else {
			$psi.FileName = $Exe
			$psi.Arguments = $line
		}
		$psi.UseShellExecute = $false
		$psi.RedirectStandardOutput = $true
		$psi.RedirectStandardError = $true
		$psi.CreateNoWindow = $true
		$p = [System.Diagnostics.Process]::Start($psi)
		$o = $p.StandardOutput.ReadToEndAsync()
		$e = $p.StandardError.ReadToEndAsync()
		$p.WaitForExit()
		return @{Code = $p.ExitCode; Out = ($o.Result + $e.Result)}
	}
	function Find-Cli([string]$n) {
		$c = Get-Command $n -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
		if ($c) { return $c.Source }
		return $null
	}
	# Old registrations to replace: exactly "quintanar", plus "quintanar-<slug>" ones pointing at this server.
	function Old-Names([string]$listing) {
		$names = @('quintanar')
		foreach ($l in ($listing -split "`r?`n")) {
			$m = [regex]::Match($l, '^\s*(?:\S+\s+)?(quintanar(?:-[a-z0-9-]+)?):\s+(\S+)')
			if ($m.Success -and ($m.Groups[1].Value -eq 'quintanar' -or $m.Groups[2].Value.StartsWith($QmOrigin + '/'))) { $names += $m.Groups[1].Value }
		}
		return @($names | Select-Object -Unique)
	}
	function Write-Text([string]$path, [string]$text) {
		if ($Dry) {
			Say "[dry-run] would write $path"
			return
		}
		$dir = Split-Path -Parent $path
		if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
		[IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
	}

	if ($Dry) { Say 'Dry run: nothing will be changed.' }
	Say "QuintanarMotion at $QmOrigin"
	if (-not $Name) { $Name = Read-Host 'Your name (shown on your edits)' }
	if (-not $Pw) {
		$sec = Read-Host 'QuintanarMotion password' -AsSecureString
		$Pw = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
	}
	if (-not $Pw) { Say 'No password given. Nothing was changed.'; return }

	try {
		$r = Invoke-WebRequest -UseBasicParsing -Uri ("$QmOrigin/api/check?user=" + [uri]::EscapeDataString($Name)) -Headers @{Authorization = "Bearer $Pw"}
		$check = $r.Content | ConvertFrom-Json
	} catch {
		$code = 0
		if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
		if ($code -eq 401) { Say 'Wrong password. Nothing was changed.'; return }
		Say "Cannot reach $QmOrigin ($($_.Exception.Message)). Nothing was changed."
		return
	}
	if (-not $check.name -or $check.name -eq 'anonymous') { Say 'A name is required (letters, digits, spaces). Nothing was changed.'; return }
	$Name = [string]$check.name
	Say "Password OK. Your name: $Name"

	$stub = (Invoke-WebRequest -UseBasicParsing -Uri "$QmOrigin/skill-stub.md").Content
	if ($stub -is [byte[]]) { $stub = [Text.Encoding]::UTF8.GetString($stub) }
	$McpUrl = "$QmOrigin/mcp?user=" + [uri]::EscapeDataString($Name)
	$Auth = "Authorization: Bearer $Pw"
	$done = @()

	$claude = Find-Cli 'claude'
	if ($claude) {
		Say "Claude Code: $claude"
		$listing = (Invoke-Cli $claude @('mcp', 'list')).Out
		foreach ($n in (Old-Names $listing)) {
			foreach ($s in @('user', 'local')) { Invoke-Cli $claude @('mcp', 'remove', $n, '-s', $s) -Change | Out-Null }
		}
		$r = Invoke-Cli $claude @('mcp', 'add', '-s', 'user', '-t', 'http', 'quintanar', $McpUrl, '--header', $Auth) -Change
		if ($r.Code -ne 0) { Say ("Claude Code: registering failed: " + (Hide $r.Out)) } else { Say ('Claude Code: MCP server "quintanar" registered (user scope)' + $DryNote); $done += 'claude' }
		$cdir = $env:CLAUDE_CONFIG_DIR
		if (-not $cdir) { $cdir = Join-Path $QmHome '.claude' }
		Write-Text (Join-Path $cdir 'skills\quintanar-motion\SKILL.md') $stub
	}

	$codex = Find-Cli 'codex'
	if ($codex) {
		Say "Codex CLI: $codex"
		$names = @('quintanar')
		try {
			$j = (Invoke-Cli $codex @('mcp', 'list', '--json')).Out | ConvertFrom-Json
			foreach ($s in @($j)) {
				$sn = [string]$s.name
				if ($sn -match '^quintanar(-[a-z0-9-]+)?$' -and (($s | ConvertTo-Json -Depth 6 -Compress) -match [regex]::Escape($QmOrigin + '/'))) { $names += $sn }
			}
		} catch { }
		foreach ($n in ($names | Select-Object -Unique)) { Invoke-Cli $codex @('mcp', 'remove', $n) -Change | Out-Null }
		$r = Invoke-Cli $codex @('mcp', 'add', 'quintanar', '--url', ($McpUrl + '&key=' + [uri]::EscapeDataString($Pw))) -Change
		if ($r.Code -ne 0) { Say ("Codex CLI: registering failed: " + (Hide $r.Out)) } else { Say ('Codex CLI: MCP server "quintanar" registered' + $DryNote); $done += 'codex' }
		$xdir = $env:CODEX_HOME
		if (-not $xdir) { $xdir = Join-Path $QmHome '.codex' }
		Write-Text (Join-Path $xdir 'skills\quintanar-motion\SKILL.md') $stub
	}

	$gemini = Find-Cli 'gemini'
	if ($gemini) {
		Say "Gemini CLI: $gemini"
		$listing = (Invoke-Cli $gemini @('mcp', 'list')).Out
		foreach ($n in (Old-Names $listing)) {
			foreach ($s in @('user', 'project')) { Invoke-Cli $gemini @('mcp', 'remove', '-s', $s, $n) -Change | Out-Null }
		}
		$r = Invoke-Cli $gemini @('mcp', 'add', '-s', 'user', '-t', 'http', 'quintanar', $McpUrl, '-H', $Auth) -Change
		if ($r.Code -ne 0) { Say ("Gemini CLI: registering failed: " + (Hide $r.Out)) } else { Say ('Gemini CLI: MCP server "quintanar" registered (user scope)' + $DryNote); $done += 'gemini' }
		Write-Text (Join-Path $QmHome '.gemini\skills\quintanar-motion\SKILL.md') $stub
	}

	if (-not ($claude -or $codex -or $gemini)) {
		Say 'No AI CLI found on PATH (claude, codex, gemini). Install one, then run this line again.'
		return
	}
	$marker = [ordered]@{origin = $QmOrigin; user = $Name; installedVersion = $QmVersion; clients = $done; installedAt = (Get-Date).ToUniversalTime().ToString('o')}
	Write-Text (Join-Path $QmHome '.quintanar-motion\client.json') ($marker | ConvertTo-Json)
	Say 'Done. Restart your AI CLI. Run this line again any time to update; the guide itself always comes live from the server.'
}
