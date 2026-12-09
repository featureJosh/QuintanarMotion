#!/usr/bin/env node
// QuintanarMotion connector for Claude Desktop (and any app that runs local stdio MCP servers).
// Served by the QuintanarMotion server at /client/bridge.mjs; contains no secrets. Node 18 or later, no dependencies.
//
//   node bridge.mjs                              stdio MCP <-> <origin>/mcp over HTTP (what Claude Desktop runs)
//   node bridge.mjs --check                      initialize + tools/list once, prints the result (exit 1 on failure)
//   node bridge.mjs --install-desktop <file>...  adds/replaces the "quintanar" server in Claude Desktop config files
//   node bridge.mjs --version                    prints this file's version (hash)
//
// Settings: --origin/--user/--key or env QM_ORIGIN, QM_USER, QM_KEY. --dry-run (or QM_DRY_RUN=1) with --install-desktop
// prints what it would write. In MCP mode stdout carries only JSON-RPC (one message per line); logs go to stderr.
// At start it compares its version with <origin>/client-version and, when the server has a newer bridge, replaces this
// file for the next start.

import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const argv = process.argv.slice(2);
const opt = (n) => {
	const i = argv.indexOf(`--${n}`);
	return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
};
const ORIGIN = (opt('origin') ?? process.env.QM_ORIGIN ?? '').trim().replace(/\/+$/, '');
const USER = (opt('user') ?? process.env.QM_USER ?? '').trim();
const KEY = (opt('key') ?? process.env.QM_KEY ?? '').trim();
const DRY = argv.includes('--dry-run') || process.env.QM_DRY_RUN === '1';

const log = (...a) => process.stderr.write(`[quintanar-bridge] ${a.join(' ')}\n`);
const versionOf = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 10);
const ownVersion = () => {
	try {
		return versionOf(fs.readFileSync(SELF, 'utf8'));
	} catch {
		return '';
	}
};

// ---- self-update -------------------------------------------------------------------------------

const selfUpdate = async () => {
	if (!ORIGIN || process.env.QM_NO_SELF_UPDATE === '1') return;
	try {
		const info = await (await fetch(`${ORIGIN}/client-version`, {signal: AbortSignal.timeout(15000)})).json();
		const want = info && typeof info.bridgeVersion === 'string' ? info.bridgeVersion : '';
		if (!want || want === ownVersion()) return;
		const res = await fetch(`${ORIGIN}/client/bridge.mjs`, {signal: AbortSignal.timeout(30000)});
		if (!res.ok) return;
		const text = await res.text();
		if (versionOf(text) !== want) return; // changed in between: try again next start
		const tmp = `${SELF}.new`;
		fs.writeFileSync(tmp, text);
		fs.renameSync(tmp, SELF);
		log(`updated to ${want}; the new version is used from the next start`);
	} catch (e) {
		log(`update check skipped: ${e instanceof Error ? e.message : e}`);
	}
};

// ---- HTTP <-> JSON-RPC -------------------------------------------------------------------------

let protocolVersion = null;

const isRequest = (m) => m && typeof m === 'object' && !Array.isArray(m) && typeof m.method === 'string' && m.id !== undefined && m.id !== null;

// Sends one JSON-RPC error reply per request in msg (a message or a batch); notifications get none.
const replyError = (msg, emit, message, code = -32000) => {
	for (const m of Array.isArray(msg) ? msg : [msg]) {
		if (isRequest(m)) emit({jsonrpc: '2.0', id: m.id, error: {code, message}});
	}
};

const unreachable = (e) => {
	const c = e && e.cause ? e.cause : e;
	const code = c && c.code ? String(c.code) : '';
	if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') {
		return 'QuintanarMotion took too long to answer. Try again in a moment.';
	}
	return `QuintanarMotion server not reachable at ${ORIGIN || '(no address set)'}${code ? ` (${code})` : ''}. Check that this computer is online; if it is, ask the person who set this up whether the QuintanarMotion server is running.`;
};

const forward = (obj, msg, emit) => {
	if (!obj || typeof obj !== 'object') return;
	for (const r of Array.isArray(obj) ? obj : [obj]) {
		if (!r || typeof r !== 'object') continue;
		// A transport-level error has id null; give it the id of the (single) request so the app can match it.
		if ((r.id === null || r.id === undefined) && r.error && isRequest(msg)) r.id = msg.id;
		if (r.result && typeof r.result.protocolVersion === 'string' && isRequest(msg) && msg.method === 'initialize') {
			protocolVersion = r.result.protocolVersion;
		}
		emit(r);
	}
};

// Reads a text/event-stream body and forwards every `data:` event as one message.
const readSse = async (res, msg, emit) => {
	const reader = res.body.getReader();
	const dec = new TextDecoder();
	let buf = '';
	let data = [];
	const dispatch = () => {
		if (data.length === 0) return;
		const text = data.join('\n');
		data = [];
		try {
			forward(JSON.parse(text), msg, emit);
		} catch {
			log('ignored a non-JSON event');
		}
	};
	for (;;) {
		const {value, done} = await reader.read();
		buf += done ? dec.decode() : dec.decode(value, {stream: true});
		let i;
		while ((i = buf.search(/\r?\n/)) >= 0) {
			const line = buf.slice(0, i);
			buf = buf.slice(buf[i] === '\r' ? i + 2 : i + 1);
			if (line === '') dispatch();
			else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
		}
		if (done) break;
	}
	if (buf.startsWith('data:')) data.push(buf.slice(5).replace(/^ /, ''));
	dispatch();
};

const send = async (line, emit) => {
	let msg;
	try {
		msg = JSON.parse(line);
	} catch {
		emit({jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Parse error'}});
		return;
	}
	if (!ORIGIN || !KEY) {
		replyError(msg, emit, 'QuintanarMotion is not set up on this computer (no server address or key). Run the setup file again.');
		return;
	}
	const headers = {
		'Content-Type': 'application/json',
		Accept: 'application/json, text/event-stream',
		Authorization: `Bearer ${KEY}`,
	};
	if (protocolVersion) headers['MCP-Protocol-Version'] = protocolVersion;
	let res;
	try {
		res = await fetch(`${ORIGIN}/mcp?user=${encodeURIComponent(USER)}`, {method: 'POST', headers, body: line});
	} catch (e) {
		log(`POST failed: ${e instanceof Error ? e.message : e}`);
		replyError(msg, emit, unreachable(e));
		return;
	}
	try {
		if (res.status === 202 || res.status === 204) {
			await res.body?.cancel();
			return;
		}
		const type = (res.headers.get('content-type') ?? '').toLowerCase();
		if (res.ok && type.includes('text/event-stream')) {
			await readSse(res, msg, emit);
			return;
		}
		const text = await res.text();
		let body = null;
		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			body = null;
		}
		const rpc = body && (Array.isArray(body) || body.jsonrpc === '2.0');
		if (rpc) {
			forward(body, msg, emit);
			return;
		}
		if (res.status === 401 || res.status === 403) {
			replyError(msg, emit, 'QuintanarMotion did not accept the key of this computer (the invite may have been turned off). Ask for a new setup file.');
			return;
		}
		const detail = body && typeof body.error === 'string' ? body.error : text.slice(0, 200);
		replyError(msg, emit, `QuintanarMotion server error (HTTP ${res.status})${detail ? `: ${detail}` : ''}`);
	} catch (e) {
		log(`reading the reply failed: ${e instanceof Error ? e.message : e}`);
		replyError(msg, emit, unreachable(e));
	}
};

// ---- modes -------------------------------------------------------------------------------------

const installDesktop = () => {
	const files = argv.flatMap((a, i) => (a === '--install-desktop' && argv[i + 1] && !argv[i + 1].startsWith('--') ? [argv[i + 1]] : []));
	if (!ORIGIN || !USER || !KEY) {
		console.log('Missing server address, name or key.');
		return 1;
	}
	const entry = {command: process.execPath, args: [SELF], env: {QM_ORIGIN: ORIGIN, QM_USER: USER, QM_KEY: KEY}};
	let failed = 0;
	for (const file of files) {
		try {
			let cfg = {};
			const exists = fs.existsSync(file);
			let broken = false;
			if (exists) {
				const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
				try {
					const v = raw.trim() ? JSON.parse(raw) : {};
					if (v && typeof v === 'object' && !Array.isArray(v)) cfg = v;
					else broken = true;
				} catch {
					broken = true;
				}
			}
			if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object' || Array.isArray(cfg.mcpServers)) cfg.mcpServers = {};
			cfg.mcpServers.quintanar = entry;
			const backup = broken ? `${file}.broken.bak` : `${file}.bak`;
			if (DRY) {
				const shown = JSON.stringify({...entry, env: {...entry.env, QM_KEY: '***'}});
				console.log(`[dry-run] would ${exists ? 'update' : 'create'} ${file}${exists && (broken || !fs.existsSync(backup)) ? ` (backup ${backup})` : ''}: mcpServers.quintanar = ${shown}`);
				continue;
			}
			fs.mkdirSync(path.dirname(file), {recursive: true});
			if (exists && (broken || !fs.existsSync(backup))) fs.copyFileSync(file, backup);
			const tmp = `${file}.quintanar.tmp`;
			fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n');
			fs.renameSync(tmp, file);
			console.log(`Claude settings updated: ${file}`);
		} catch (e) {
			failed++;
			console.log(`Could not update ${file}: ${e instanceof Error ? e.message : e}`);
		}
	}
	return failed > 0 && failed === files.length ? 1 : 0;
};

const check = async () => {
	const got = [];
	const emit = (m) => got.push(m);
	await send(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'quintanar-bridge-check', version: '1'}}}), emit);
	const init = got.find((m) => m.id === 1);
	if (!init || init.error) {
		console.log(init?.error?.message ?? 'No answer from QuintanarMotion.');
		return 1;
	}
	await send(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}), emit);
	await send(JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}}), emit);
	const tools = got.find((m) => m.id === 2);
	if (!tools || tools.error || !Array.isArray(tools.result?.tools)) {
		console.log(tools?.error?.message ?? 'QuintanarMotion did not list its tools.');
		return 1;
	}
	console.log(`Connected to QuintanarMotion as ${USER || '(no name)'}: ${tools.result.tools.length} tools.`);
	return 0;
};

const serve = () => {
	selfUpdate();
	process.stdout.on('error', () => process.exit(0));
	const emit = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
	const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
	rl.on('line', (line) => {
		if (!line.trim()) return;
		send(line, emit).catch((e) => log(`unexpected: ${e instanceof Error ? e.stack : e}`));
	});
	log(`ready: ${ORIGIN || '(no origin)'} as ${USER || '(no name)'} (bridge ${ownVersion()})`);
};

if (argv.includes('--version')) console.log(ownVersion());
else if (argv.includes('--install-desktop')) process.exitCode = installDesktop();
else if (argv.includes('--check')) process.exitCode = await check();
else serve();
