import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http, {type IncomingMessage, type ServerResponse} from 'node:http';
import path from 'node:path';
import type {ClientVersionInfo, ServerEvent, SessionInfo} from '../shared/types';
import {
	ANONYMOUS,
	NAME_HELP,
	cleanName,
	clearSessionCookie,
	identify,
	makeSessionCookie,
	passwordMatches,
	type Identity,
} from './auth';
import {APP_ROOT, APP_VERSION, loadConfig} from './config';
import {Bridges} from './bridges';
import {EventHub} from './events';
import {
	BRIDGE_VERSION,
	INSTALLER_VERSION,
	bridgeScript,
	installPs1,
	installSh,
	macPack,
	originOk,
	stubSkill,
	windowsPack,
	macSetupCommand,
	windowsSetupPs1,
	joinAiText,
} from './installers';
import {Invites, friendlyPage} from './invites';
import {handleMcp} from './mcp';
import {MediaService, derivedFileOk} from './media';
import {RenderService} from './render';
import {HttpError, Store, assetNameProblem, newId} from './store';
import {GUIDE_VERSION, aiInstructions, guideText, installLines, setupText} from './text';

const config = loadConfig();
const hub = new EventHub();
const store = new Store(config.dataDir, hub);
let boundPort = config.port;
const render = new RenderService(store, hub, () => boundPort, config.renderConcurrency);
const media = new MediaService(store, hub);
const bridges = new Bridges(store, hub, config.comfyUrl, config.blenderPort);
const invites = new Invites(path.join(path.dirname(config.dataDir), 'invites.json'));

const WEB_DIR = path.join(APP_ROOT, 'dist', 'web');
const MAX_JSON = 32 * 1024 * 1024;
const MAX_UPLOAD = 4 * 1024 * 1024 * 1024;
const MAX_IMPORT = 1024 * 1024 * 1024;

const MIME: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.map': 'application/json; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.md': 'text/markdown; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
	'.ico': 'image/x-icon',
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime',
	'.mkv': 'video/x-matroska',
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.ogg': 'audio/ogg',
	'.m4a': 'audio/mp4',
	'.aac': 'audio/aac',
	'.flac': 'audio/flac',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.otf': 'font/otf',
	'.wasm': 'application/wasm',
};
const mimeOf = (file: string) => MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

// ---- small helpers ---------------------------------------------------------

const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
	const data = JSON.stringify(body);
	res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers});
	res.end(data);
};

const sendText = (res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8') => {
	res.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store'});
	res.end(body);
};

const readBody = (req: IncomingMessage, limit: number): Promise<Buffer> =>
	new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on('data', (c: Buffer) => {
			size += c.length;
			if (size > limit) {
				reject(new HttpError(413, `Body too large (max ${Math.round(limit / 1024 / 1024)} MB)`));
				req.destroy();
				return;
			}
			chunks.push(c);
		});
		req.on('end', () => resolve(Buffer.concat(chunks)));
		req.on('error', reject);
	});

const readJsonBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
	const buf = await readBody(req, MAX_JSON);
	if (buf.length === 0) return {};
	try {
		const v = JSON.parse(buf.toString('utf8'));
		if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error();
		return v as Record<string, unknown>;
	} catch {
		throw new HttpError(400, 'Body must be a JSON object');
	}
};

// Streams the request body into a file (for big uploads).
const bodyToFile = (req: IncomingMessage, file: string, limit: number): Promise<number> =>
	new Promise((resolve, reject) => {
		const out = fs.createWriteStream(file);
		let size = 0;
		let failed = false;
		const fail = (e: Error) => {
			if (failed) return;
			failed = true;
			out.destroy();
			fs.rm(file, {force: true}, () => reject(e));
		};
		req.on('data', (c: Buffer) => {
			size += c.length;
			if (size > limit) {
				fail(new HttpError(413, 'File too large'));
				req.destroy();
			}
		});
		req.on('error', fail);
		out.on('error', fail);
		out.on('finish', () => {
			if (!failed) resolve(size);
		});
		req.pipe(out);
	});

// Serves a file with Range support.
const serveFile = async (req: IncomingMessage, res: ServerResponse, file: string, extraHeaders: Record<string, string> = {}) => {
	let st: fs.Stats;
	try {
		st = await fsp.stat(file);
		if (!st.isFile()) throw new Error();
	} catch {
		throw new HttpError(404, 'File not found');
	}
	const headers: Record<string, string> = {
		'Content-Type': mimeOf(file),
		'Accept-Ranges': 'bytes',
		'Last-Modified': st.mtime.toUTCString(),
		...extraHeaders,
	};
	const range = req.headers.range;
	const m = typeof range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
	if (m && st.size > 0) {
		let start = m[1] ? Number(m[1]) : NaN;
		let end = m[2] ? Number(m[2]) : st.size - 1;
		if (Number.isNaN(start)) {
			start = Math.max(0, st.size - end);
			end = st.size - 1;
		}
		end = Math.min(end, st.size - 1);
		if (start > end || start >= st.size) {
			res.writeHead(416, {'Content-Range': `bytes */${st.size}`, ...extraHeaders});
			res.end();
			return;
		}
		res.writeHead(206, {...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': String(end - start + 1)});
		if (req.method === 'HEAD') return void res.end();
		fs.createReadStream(file, {start, end}).pipe(res);
		return;
	}
	res.writeHead(200, {...headers, 'Content-Length': String(st.size)});
	if (req.method === 'HEAD') return void res.end();
	fs.createReadStream(file).pipe(res);
};

const originOf = (req: IncomingMessage) => {
	const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
	return `${proto}://${req.headers.host ?? `localhost:${boundPort}`}`;
};

const wantsHtml = (req: IncomingMessage) => (req.headers.accept ?? '').includes('text/html');

const NOT_BUILT = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>QuintanarMotion</title></head>
<body style="font-family:system-ui;background:#111;color:#eee;padding:2rem">
<h1>QuintanarMotion</h1><p>The web app is not built. Run <code>npm run build:web</code> in the quintanar folder (or start with <code>npm start</code>).</p>
<p>AIs can still connect: see <a style="color:#8cf" href="/setup.txt">/setup.txt</a>.</p></body></html>`;

const serveApp = async (req: IncomingMessage, res: ServerResponse) => {
	const index = path.join(WEB_DIR, 'index.html');
	if (!fs.existsSync(index)) return sendText(res, 200, NOT_BUILT, 'text/html; charset=utf-8');
	res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache'});
	res.end(await fsp.readFile(index));
};

const requireAuth = (id: Identity) => {
	if (!id.authenticated) {
		throw new HttpError(
			401,
			'Password required: send "Authorization: Bearer <password>", log in at POST /api/login, or add ?key=<password>.',
		);
	}
};
const requireName = (id: Identity) => {
	requireAuth(id);
	if (id.name === ANONYMOUS) throw new HttpError(403, NAME_HELP);
	return id.name;
};

// ---- routes ----------------------------------------------------------------

const handle = async (req: IncomingMessage, res: ServerResponse) => {
	const url = new URL(req.url ?? '/', 'http://localhost');
	let parts: string[];
	try {
		parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
	} catch {
		throw new HttpError(400, 'Bad URL');
	}
	const method = req.method ?? 'GET';
	let id = identify(req, url, config.password);
	// An invite token works as the key too (the one-click setup uses it); the name is always the invite's.
	const viaInvite = !id.authenticated ? invites.fromRequest(req, url) : null;
	if (viaInvite) id = {authenticated: true, name: viaInvite.name};
	const origin = originOf(req);
	const [p0, p1, p2, p3, p4] = parts;
	const html = (status: number, title: string, body: string) => sendText(res, status, friendlyPage(title, body), 'text/html; charset=utf-8');

	// Public
	if (parts.length === 0) {
		if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
		return wantsHtml(req) ? serveApp(req, res) : sendText(res, 200, setupText(origin));
	}
	if (p0 === 'health' && parts.length === 1) return sendJson(res, 200, {ok: true, version: APP_VERSION});
	if (p0 === 'skill.md' && parts.length === 1) return sendText(res, 200, guideText(origin), 'text/markdown; charset=utf-8');
	if (p0 === 'skill-stub.md' && parts.length === 1) return sendText(res, 200, stubSkill(origin), 'text/markdown; charset=utf-8');
	if ((p0 === 'install.ps1' || p0 === 'install.sh') && parts.length === 1) {
		if (!originOk(origin)) throw new HttpError(400, 'Bad Host header');
		const params = {
			origin,
			user: url.searchParams.get('user'),
			key: url.searchParams.get('key'),
			dry: ['1', 'true', 'yes'].includes(url.searchParams.get('dry') ?? ''),
		};
		return sendText(res, 200, p0 === 'install.ps1' ? installPs1(params) : installSh(params));
	}
	if (p0 === 'client-version' && parts.length === 1) {
		const info: ClientVersionInfo = {
			appVersion: APP_VERSION,
			installerVersion: INSTALLER_VERSION,
			guideVersion: GUIDE_VERSION,
			bridgeVersion: BRIDGE_VERSION,
			install: installLines(origin),
		};
		return sendJson(res, 200, info);
	}
	if (p0 === 'client' && p1 === 'bridge.mjs' && parts.length === 2) return sendText(res, 200, bridgeScript(), 'text/javascript; charset=utf-8');

	// Invite links: /join/<token> logs the browser in as the invite's name; /pack/<token>/<windows|mac>.zip is the
	// one-click setup with the server address, name and token baked in. The token is the only credential needed.
	if (p0 === 'join' && parts.length === 2) {
		const inv = invites.get(p1);
		if (!inv) return html(404, 'This link no longer works', 'Please ask the person who sent it to you for a new one.');
		// An AI fetching the link gets setup instructions instead of a login redirect.
		if (!wantsHtml(req) && originOk(origin)) return sendText(res, 200, joinAiText({origin, name: inv.name, token: inv.token}));
		const secure = req.headers['x-forwarded-proto'] === 'https';
		res.writeHead(302, {Location: '/', 'Set-Cookie': makeSessionCookie(config.password, inv.name, secure), 'Cache-Control': 'no-store'});
		return void res.end();
	}
	if (p0 === 'pack' && parts.length === 3 && ['windows.zip', 'mac.zip', 'setup.sh', 'setup.ps1'].includes(p2)) {
		const inv = invites.get(p1);
		if (!inv) return html(404, 'This link no longer works', 'Please ask the person who sent it to you for a new one.');
		if (!originOk(origin)) throw new HttpError(400, 'Bad Host header');
		const p = {origin, name: inv.name, token: inv.token};
		if (p2 === 'setup.sh') return sendText(res, 200, macSetupCommand(p), 'text/x-shellscript; charset=utf-8');
		if (p2 === 'setup.ps1') return sendText(res, 200, windowsSetupPs1(p), 'text/plain; charset=utf-8');
		const zip = p2 === 'windows.zip' ? windowsPack(p) : macPack(p);
		const file = p2 === 'windows.zip' ? 'QuintanarMotion setup - Windows.zip' : 'QuintanarMotion setup - Mac.zip';
		res.writeHead(200, {
			'Content-Type': 'application/zip',
			'Content-Disposition': `attachment; filename="${file}"`,
			'Content-Length': String(zip.byteLength),
			'Cache-Control': 'no-store',
		});
		return void res.end(Buffer.from(zip));
	}
	if (p0 === 'setup.txt' && parts.length === 1) return sendText(res, 200, setupText(origin));
	if (p0 === 'setup' && parts.length === 1) return wantsHtml(req) ? serveApp(req, res) : sendText(res, 200, setupText(origin));

	// Renderer asset path: /r/<token>/c/<slug>/assets/<file>, used by the headless browser only.
	if (p0 === 'r' && parts.length === 6 && p2 === 'c' && p4 === 'assets') {
		const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Range', 'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'};
		if (!passwordMatches(p1, render.token)) throw new HttpError(403, 'Forbidden');
		if (method === 'OPTIONS') {
			res.writeHead(204, {...cors, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS'});
			return void res.end();
		}
		const c = await store.need(p3);
		const file = store.assetPath(c, parts[5]);
		if (!file) throw new HttpError(404, 'File not found');
		return serveFile(req, res, file, cors);
	}

	// API
	if (p0 === 'api') {
		if (p1 === 'login' && parts.length === 2 && method === 'POST') {
			const body = await readJsonBody(req);
			if (typeof body.password !== 'string' || !passwordMatches(body.password, config.password)) {
				throw new HttpError(401, 'Wrong password');
			}
			const name = cleanName(body.name);
			if (!name) throw new HttpError(400, 'name is required (the name others see on your edits)');
			const secure = req.headers['x-forwarded-proto'] === 'https';
			return sendJson(res, 200, {ok: true, name}, {'Set-Cookie': makeSessionCookie(config.password, name, secure)});
		}
		if (p1 === 'logout' && parts.length === 2 && method === 'POST') {
			return sendJson(res, 200, {ok: true}, {'Set-Cookie': clearSessionCookie()});
		}
		if (p1 === 'me' && parts.length === 2) {
			const info: SessionInfo = {name: id.name, authenticated: id.authenticated};
			return sendJson(res, 200, info);
		}
		// Installer password check: 200 {ok, name} or 401.
		if (p1 === 'check' && parts.length === 2) {
			requireAuth(id);
			return sendJson(res, 200, {ok: true, name: id.name});
		}
		requireAuth(id);
		if (p1 === 'invites') {
			// Only password holders manage invites (not people who are in through an invite themselves).
			if (viaInvite) throw new HttpError(403, 'Only someone with the editor password can manage invites.');
			if (parts.length === 2 && method === 'GET') return sendJson(res, 200, invites.all());
			if (parts.length === 2 && method === 'POST') {
				const name = cleanName((await readJsonBody(req)).name);
				if (!name) throw new HttpError(400, 'name is required (the name the invited person edits as)');
				return sendJson(res, 201, invites.create(name));
			}
			if (parts.length === 3 && method === 'DELETE') {
				invites.revoke(p2);
				return sendJson(res, 200, {ok: true});
			}
		}
		if (p1 === 'bridges' && parts.length === 2 && method === 'GET') return sendJson(res, 200, await bridges.info());
		if (p1 === 'compositions' && parts.length === 2) {
			if (method === 'GET') return sendJson(res, 200, await store.list());
			if (method === 'POST') {
				const author = requireName(id);
				const b = await readJsonBody(req);
				const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
				const c = await store.create(String(b.slug ?? ''), author, {
					title: typeof b.title === 'string' ? b.title : undefined,
					width: num(b.width),
					height: num(b.height),
					fps: num(b.fps),
					durationInFrames: num(b.durationInFrames),
					background: typeof b.background === 'string' ? b.background : undefined,
				});
				return sendJson(res, 201, {doc: c.state.doc, rev: c.state.rev});
			}
		}
		if (p1 === 'renders' && parts.length === 2 && method === 'GET') return sendJson(res, 200, render.listJobs());
		if (p1 === 'import' && parts.length === 2 && method === 'POST') {
			const author = requireName(id);
			const data = await readBody(req, MAX_IMPORT);
			const slug = url.searchParams.get('slug') || null;
			const overwrite = ['1', 'true', 'yes'].includes(url.searchParams.get('overwrite') ?? '');
			const r = await store.importZip(slug, new Uint8Array(data), overwrite, author);
			return sendJson(res, r.created ? 201 : 200, r);
		}
		if (p1 === 'c' && p2) {
			const slug = p2;
			const rest = parts.slice(3);
			const r0 = rest[0];
			if (rest.length === 0) {
				if (method === 'GET') {
					const c = await store.need(slug);
					return sendJson(res, 200, {doc: c.state.doc, rev: c.state.rev});
				}
				if (method === 'DELETE') {
					await store.remove(slug);
					return sendJson(res, 200, {ok: true});
				}
			}
			if (r0 === 'ops' && rest.length === 1 && method === 'POST') {
				const author = requireName(id);
				const b = await readJsonBody(req);
				return sendJson(res, 200, await store.edit(slug, {baseRev: b.baseRev, ops: b.ops, message: b.message}, author));
			}
			if (r0 === 'events' && rest.length === 1 && method === 'GET') {
				const c = await store.need(slug);
				const initial: ServerEvent[] = [
					{type: 'doc', rev: c.state.rev, doc: c.state.doc, author: '', message: ''},
					{type: 'conflicts', conflicts: c.conflicts},
					{type: 'comments', comments: c.comments},
				];
				hub.open(slug, res, id.name, initial);
				return;
			}
			if (r0 === 'history' && method === 'GET') {
				if (rest.length === 1) return sendJson(res, 200, await store.history(slug));
				if (rest.length === 2) return sendJson(res, 200, {commit: rest[1], doc: await store.docAt(slug, rest[1])});
			}
			if (r0 === 'restore' && rest.length === 1 && method === 'POST') {
				const author = requireName(id);
				const b = await readJsonBody(req);
				if (typeof b.commit !== 'string') throw new HttpError(400, 'commit is required');
				return sendJson(res, 200, await store.restore(slug, b.commit, author));
			}
			if (r0 === 'comments') {
				if (rest.length === 1 && method === 'GET') return sendJson(res, 200, (await store.need(slug)).comments);
				if (rest.length === 1 && method === 'POST') {
					const author = requireName(id);
					return sendJson(res, 201, await store.addComment(slug, author, await readJsonBody(req)));
				}
				if (rest.length === 3 && method === 'POST' && rest[2] === 'reply') {
					const author = requireName(id);
					const b = await readJsonBody(req);
					return sendJson(res, 200, await store.replyComment(slug, rest[1], author, b.text));
				}
				if (rest.length === 3 && method === 'POST' && rest[2] === 'resolve') {
					const author = requireName(id);
					const b = await readJsonBody(req);
					return sendJson(res, 200, await store.resolveComment(slug, rest[1], author, b.resolved !== false));
				}
			}
			if (r0 === 'conflicts') {
				if (rest.length === 1 && method === 'GET') return sendJson(res, 200, (await store.need(slug)).conflicts);
				if (rest.length === 3 && rest[2] === 'resolve' && method === 'POST') {
					const author = requireName(id);
					const b = await readJsonBody(req);
					return sendJson(res, 200, await store.resolve(slug, rest[1], b.choice, b.value, author));
				}
			}
			if (r0 === 'assets' && rest.length === 1) {
				if (method === 'GET') return sendJson(res, 200, await media.list(slug));
				if (method === 'POST') {
					const author = requireName(id);
					const name = url.searchParams.get('name') ?? '';
					const problem = assetNameProblem(name);
					if (problem) throw new HttpError(400, problem);
					const c = await store.need(slug);
					const tmp = path.join(c.dir, 'assets', `${newId()}.upload.tmp`);
					await bodyToFile(req, tmp, MAX_UPLOAD);
					return sendJson(res, 201, await store.addAssetFile(slug, name, tmp, author));
				}
			}
			if (r0 === 'still' && rest.length === 1 && method === 'GET') {
				const frame = Number(url.searchParams.get('frame') ?? 0);
				const scale = Number(url.searchParams.get('scale') ?? 1);
				if (!Number.isFinite(frame)) throw new HttpError(400, 'frame must be a number');
				const png = await render.still(slug, frame, scale);
				res.writeHead(200, {'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'Content-Length': String(png.length)});
				return void res.end(png);
			}
			if (r0 === 'render' && rest.length === 1 && method === 'POST') {
				const author = requireName(id);
				const b = await readJsonBody(req);
				return sendJson(res, 202, await render.queueRender(slug, author, {normalize: b.normalize !== false}));
			}
			if (r0 === 'export' && rest.length === 1 && method === 'GET') {
				const zip = await store.exportZip(slug);
				res.writeHead(200, {
					'Content-Type': 'application/zip',
					'Content-Disposition': `attachment; filename="${slug}.qmotion"`,
					'Content-Length': String(zip.byteLength),
					'Cache-Control': 'no-store',
				});
				return void res.end(Buffer.from(zip));
			}
		}
		throw new HttpError(404, `No API route ${method} ${url.pathname}`);
	}

	// Authenticated files: /c/<slug>/assets/<file>, /c/<slug>/renders/<file>
	if (p0 === 'c' && parts.length === 4 && (p2 === 'assets' || p2 === 'renders')) {
		requireAuth(id);
		const c = await store.need(p1);
		if (assetNameProblem(p3)) throw new HttpError(404, 'File not found');
		const file = path.join(c.dir, p2, p3);
		const extra: Record<string, string> =
			p2 === 'renders' ? {'Content-Disposition': `attachment; filename="${p3}"`} : {'Cache-Control': 'private, max-age=60'};
		return serveFile(req, res, file, extra);
	}
	// Derived files of the FFmpeg pipeline: /c/<slug>/assets/.<meta|proxy|thumbs|wave>/<asset name><ext>
	if (p0 === 'c' && parts.length === 5 && p2 === 'assets' && p3?.startsWith('.')) {
		requireAuth(id);
		const c = await store.need(p1);
		const kind = p3.slice(1);
		if (!derivedFileOk(kind, p4)) throw new HttpError(404, 'File not found');
		return serveFile(req, res, path.join(c.dir, 'assets', p3, p4), {'Cache-Control': 'private, max-age=60'});
	}

	// MCP
	if ((p0 === 'mcp' && parts.length === 1) || (parts.length === 2 && p1 === 'mcp')) {
		requireAuth(id);
		const defaultSlug = parts.length === 2 ? p0 : null;
		if (defaultSlug && !(await store.get(defaultSlug))) throw new HttpError(404, `No composition "${defaultSlug}"`);
		let body: unknown = undefined;
		if (method === 'POST') {
			const buf = await readBody(req, MAX_JSON);
			try {
				body = JSON.parse(buf.toString('utf8'));
			} catch {
				return sendJson(res, 400, {jsonrpc: '2.0', error: {code: -32700, message: 'Parse error'}, id: null});
			}
		}
		return handleMcp(req, res, body, {store, render, media, bridges, id, defaultSlug, origin});
	}

	// Static web app files
	if (method === 'GET' || method === 'HEAD') {
		const rel = parts.join('/');
		const file = path.resolve(WEB_DIR, rel);
		if (file.startsWith(WEB_DIR + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
			return serveFile(req, res, file, {'Cache-Control': 'no-cache'});
		}
		// /:slug -> app (browser) or instructions (AI)
		if (parts.length === 1) {
			return wantsHtml(req) ? serveApp(req, res) : sendText(res, 200, aiInstructions(origin, p0));
		}
	}
	throw new HttpError(404, 'Not found');
};

const server = http.createServer((req, res) => {
	handle(req, res).catch((e: unknown) => {
		const status = e instanceof HttpError ? e.status : 500;
		const message = e instanceof Error ? e.message : String(e);
		if (status >= 500) console.error(`[quintanar] ${req.method} ${(req.url ?? '').split('?')[0]}: ${e instanceof Error ? e.stack : message}`);
		if (res.headersSent) {
			res.end();
			return;
		}
		sendJson(res, status, {error: message});
	});
});
server.requestTimeout = 0;
server.headersTimeout = 60000;

server.on('error', (e: NodeJS.ErrnoException) => {
	if (e.code === 'EADDRINUSE') console.error(`[quintanar] Port ${config.port} is already in use.`);
	else console.error('[quintanar] Server error:', e);
	process.exit(1);
});

server.listen(config.port, config.host, () => {
	const addr = server.address();
	if (addr && typeof addr === 'object') boundPort = addr.port;
	console.log(`[quintanar] QuintanarMotion ${APP_VERSION} on http://${config.host}:${boundPort}`);
	console.log(`[quintanar] Data: ${config.dataDir}`);
	if (!fs.existsSync(path.join(WEB_DIR, 'index.html'))) console.log('[quintanar] Web app not built (dist/web missing).');
});

let stopping = false;
const shutdown = async () => {
	if (stopping) return;
	stopping = true;
	console.log('[quintanar] Shutting down...');
	hub.shutdown();
	server.close();
	server.closeAllConnections();
	await render.shutdown();
	process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
