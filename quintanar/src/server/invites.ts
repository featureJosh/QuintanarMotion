import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {IncomingMessage} from 'node:http';
import {HttpError} from './store';

// Personal invite links. Each invite is a random token bound to a name, stored in <dataDir>/../invites.json.
// The token is the whole credential of that person: /join/<token> logs the browser in, /pack/<token>/... downloads the
// one-click setup, and the setup uses the token as the MCP key (Bearer). Revoking an invite turns all of that off
// (browsers that already joined keep their session cookie until the password changes).

export type Invite = {token: string; name: string; createdAt: string};

export const TOKEN_RE = /^[A-Za-z0-9]{32}$/;

export class Invites {
	private list: Invite[] = [];

	constructor(private file: string) {
		try {
			const v: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
			if (Array.isArray(v)) {
				this.list = v.filter(
					(i): i is Invite =>
						!!i && typeof i.token === 'string' && TOKEN_RE.test(i.token) && typeof i.name === 'string' && typeof i.createdAt === 'string',
				);
			}
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`[quintanar] Cannot read ${file}: ${(e as Error).message}`);
		}
	}

	private save() {
		fs.mkdirSync(path.dirname(this.file), {recursive: true});
		const tmp = `${this.file}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(this.list, null, 2) + '\n');
		fs.renameSync(tmp, this.file);
	}

	all = (): Invite[] => [...this.list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

	get = (token: string | undefined | null): Invite | null => {
		if (!token || !TOKEN_RE.test(token)) return null;
		return this.list.find((i) => i.token.length === token.length && crypto.timingSafeEqual(Buffer.from(i.token), Buffer.from(token))) ?? null;
	};

	create = (name: string): Invite => {
		const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
		const bytes = crypto.randomBytes(32);
		let token = '';
		for (const b of bytes) token += alphabet[b % alphabet.length];
		const invite: Invite = {token, name, createdAt: new Date().toISOString()};
		this.list.push(invite);
		this.save();
		return invite;
	};

	revoke = (token: string) => {
		const before = this.list.length;
		this.list = this.list.filter((i) => i.token !== token);
		if (this.list.length === before) throw new HttpError(404, 'No such invite');
		this.save();
	};

	// An invite token used as the key: "Authorization: Bearer <token>" or ?key=<token>.
	fromRequest = (req: IncomingMessage, url: URL): Invite | null => {
		const authz = req.headers.authorization;
		if (typeof authz === 'string' && /^bearer\s+/i.test(authz)) {
			const hit = this.get(authz.replace(/^bearer\s+/i, '').trim());
			if (hit) return hit;
		}
		return this.get(url.searchParams.get('key'));
	};
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const friendlyPage = (title: string, body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} - QuintanarMotion</title></head>
<body style="font-family:system-ui,sans-serif;background:#111;color:#eee;display:flex;align-items:center;justify-content:center;min-height:90vh;margin:0">
<div style="max-width:32rem;padding:2rem;text-align:center"><h1 style="font-size:1.6rem">${esc(title)}</h1>
<p style="font-size:1.15rem;line-height:1.5">${esc(body)}</p></div></body></html>`;
