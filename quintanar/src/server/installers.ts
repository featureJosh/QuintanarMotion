import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
export const installPs1 = (p: Params) => fill(TEMPLATES.ps1, p, (s) => `'${s.replace(/['‘’‚‛]/g, "''")}'`).replace(/\n/g, '\r\n');

// POSIX sh single-quoted string: ' becomes '\''.
export const installSh = (p: Params) => fill(TEMPLATES.sh, p, (s) => `'${s.replace(/'/g, `'\\''`)}'`);
