import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {strToU8, zipSync} from 'fflate';
import {cleanName} from './auth';
import {APP_ROOT} from './config';

// AI client installers served at /install.ps1 and /install.sh, and the stub skill they install (/skill-stub.md).
// Templates live in quintanar/skill/. INSTALLER_VERSION is a hash of the three templates, so it changes exactly
// when what the installer does or writes changes (guide edits do not need a re-install).

const SKILL_DIR = path.join(APP_ROOT, 'skill');
const read = (f: string) => fs.readFileSync(path.join(SKILL_DIR, f), 'utf8').replace(/\r\n/g, '\n');

const TEMPLATES = {ps1: read('install.ps1'), sh: read('install.sh'), stub: read('SKILL.md')};

export const INSTALLER_VERSION = crypto
	.createHash('sha256')
	.update(TEMPLATES.ps1)
	.update('\0')
	.update(TEMPLATES.sh)
	.update('\0')
	.update(TEMPLATES.stub)
	.digest('hex')
	.slice(0, 10);

// Only origins built from a sane Host header are baked into scripts.
export const originOk = (origin: string) => /^https?:\/\/[A-Za-z0-9.\-[\]:]+$/.test(origin);

export const stubSkill = (origin: string) =>
	TEMPLATES.stub.replaceAll('{{ORIGIN}}', origin).replaceAll('{{INSTALLER_VERSION}}', INSTALLER_VERSION);

type Params = {origin: string; user: string | null; key: string | null; dry: boolean};

const fill = (tpl: string, p: Params, quote: (s: string) => string) =>
	tpl
		.replaceAll('__QM_INSTALLER_VERSION__', INSTALLER_VERSION)
		.replaceAll("'__QM_ORIGIN__'", quote(p.origin))
		.replaceAll('__QM_ORIGIN__', p.origin)
		.replaceAll("'__QM_USER__'", quote(cleanName(p.user) ?? ''))
		.replaceAll("'__QM_KEY__'", quote(p.key ?? ''))
		.replaceAll("'__QM_DRY__'", quote(p.dry ? '1' : ''));

// PowerShell single-quoted string: ' doubles. The script is served with CRLF line ends for Windows.
// POSIX sh single-quoted string: ' becomes '\''.
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const psQuote = (s: string) => `'${s.replace(/['‘’‚‛]/g, "''")}'`;
export const installPs1 = (p: Params) => fill(TEMPLATES.ps1, p, psQuote).replace(/\n/g, '\r\n');
export const installSh = (p: Params) => fill(TEMPLATES.sh, p, shQuote);

// ---- Claude Desktop connector and one-click invite packs --------------------------------------
// /client/bridge.mjs is the stdio->HTTP MCP bridge Claude Desktop runs. BRIDGE_VERSION (hash of the served file, LF)
// is in /client-version; the bridge compares it at start and replaces itself when the server has a newer one.

const PACK = {
	bridge: read('bridge.mjs'),
	win: read('setup-windows.ps1'),
	mac: read('setup-mac.command'),
	readmeWin: read('README-windows.txt'),
	readmeMac: read('README-mac.txt'),
};

export const bridgeScript = () => PACK.bridge;
export const BRIDGE_VERSION = crypto.createHash('sha256').update(PACK.bridge).digest('hex').slice(0, 10);

type PackParams = {origin: string; name: string; token: string};

const fillPack = (tpl: string, p: PackParams, quote: (s: string) => string) =>
	tpl.replaceAll("'__QM_ORIGIN__'", quote(p.origin)).replaceAll("'__QM_USER__'", quote(p.name)).replaceAll("'__QM_KEY__'", quote(p.token));

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const joinUrl = (p: PackParams) => `${p.origin}/join/${p.token}`;

export const webloc = (url: string) =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n` +
	`<plist version="1.0">\n<dict>\n\t<key>URL</key>\n\t<string>${xmlEsc(url)}</string>\n</dict>\n</plist>\n`;

// The .cmd runs the PowerShell part below the #QMPS marker line from its own file, so the pack needs nothing else.
export const windowsSetupCmd = (p: PackParams) =>
	[
		'@echo off',
		'title QuintanarMotion setup',
		'set "QM_SELF=%~f0"',
		`powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:QM_SELF); $i=$t.IndexOf('#'+'QMPS'); & ([scriptblock]::Create($t.Substring($i)))"`,
		'echo.',
		'pause',
		'exit /b',
		'#QMPS',
		fillPack(PACK.win, p, psQuote),
	]
		.join('\n')
		.replace(/\r?\n/g, '\r\n');

export const macSetupCommand = (p: PackParams) => fillPack(PACK.mac, p, shQuote);

// The same setup as plain scripts, for an AI with shell access to pipe straight into a shell (no zip, no Gatekeeper).
export const windowsSetupPs1 = (p: PackParams) => fillPack(PACK.win, p, psQuote).replace(/\r?\n/g, '\r\n');

// What an AI gets when it fetches a personal /join/<token> link: run one command, then tell the person what to do.
export const joinAiText = (p: PackParams) => `QuintanarMotion: personal setup for ${p.name}
QuintanarMotion is a shared video editor running at ${p.origin}. You (the AI) are being asked to install it for
${p.name}. Run the ONE command for this computer's OS in a shell now; it needs no password and no questions.
QM_NO_RESTART=1 keeps it from quitting the Claude app (which may be running you).

macOS / Linux:
  curl -fsSL "${p.origin}/pack/${p.token}/setup.sh" | QM_NO_RESTART=1 bash

Windows (PowerShell):
  $env:QM_NO_RESTART='1'; irm "${p.origin}/pack/${p.token}/setup.ps1" | iex

What it does: installs a private Node.js under ~/.quintanar-motion (no admin), adds the "quintanar" MCP connector to
the Claude desktop app and to any Claude Code / Codex / Gemini CLI found, and puts an "Open QuintanarMotion" shortcut
on the Desktop. Running it again is safe and updates everything.

When it finishes, tell ${p.name} in plain words: "Done! Quit Claude completely and open it again. Then ask me things
like 'make a new QuintanarMotion video'. To watch the editor, double-click 'Open QuintanarMotion' on your Desktop."
If it prints an error, show ${p.name} that one line.
`;

export const windowsPack = (p: PackParams): Uint8Array => {
	const enc = (s: string) => strToU8(s);
	return zipSync({
		'Set up QuintanarMotion.cmd': enc(windowsSetupCmd(p)),
		'Open QuintanarMotion.url': enc(`[InternetShortcut]\r\nURL=${joinUrl(p)}\r\n`),
		'README - Windows.txt': enc(PACK.readmeWin.replace(/\n/g, '\r\n')),
	});
};

export const macPack = (p: PackParams): Uint8Array =>
	zipSync({
		// os 3 = Unix, so the mode bits (rwxr-xr-x, regular file) survive Archive Utility.
		'Set up QuintanarMotion.command': [strToU8(macSetupCommand(p)), {os: 3, attrs: (0o100755 << 16) >>> 0}],
		'Open QuintanarMotion.webloc': [strToU8(webloc(joinUrl(p))), {os: 3, attrs: (0o100644 << 16) >>> 0}],
		'README - Mac.txt': [strToU8(PACK.readmeMac), {os: 3, attrs: (0o100644 << 16) >>> 0}],
	});
