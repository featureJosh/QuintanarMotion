import crypto from 'node:crypto';
import type {IncomingMessage} from 'node:http';

export const COOKIE_NAME = 'qm_session';
export const ANONYMOUS = 'anonymous';

export type Identity = {authenticated: boolean; name: string};

const sha = (s: string) => crypto.createHash('sha256').update(s).digest();

export const passwordMatches = (given: string, password: string) => crypto.timingSafeEqual(sha(given), sha(password));

// Names become git authors and appear in the UI: keep them short and plain.
export const cleanName = (raw: unknown): string | null => {
	if (typeof raw !== 'string') return null;
	const name = raw.replace(/[\u0000-\u001f\u007f<>"\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
	if (!name || name.toLowerCase() === ANONYMOUS) return null;
	return name;
};

export const emailFor = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'user'}@quintanar`;

const sign = (password: string, payload: string) =>
	crypto.createHmac('sha256', `qm-session:${password}`).update(payload).digest('base64url');

// Stateless session: base64url(name).hmac. Changing the password logs everyone out.
export const makeSessionCookie = (password: string, name: string, secure: boolean) => {
	const payload = Buffer.from(name, 'utf8').toString('base64url');
	const value = `${payload}.${sign(password, payload)}`;
	return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure ? '; Secure' : ''}`;
};

export const clearSessionCookie = () => `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

const parseCookies = (header: string | undefined): Record<string, string> => {
	const out: Record<string, string> = {};
	if (!header) return out;
	for (const part of header.split(';')) {
		const i = part.indexOf('=');
		if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
	}
	return out;
};

const readSession = (password: string, value: string | undefined): string | null => {
	if (!value) return null;
	const [payload, mac] = value.split('.');
	if (!payload || !mac) return null;
	const expected = sign(password, payload);
	if (expected.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(mac))) return null;
	try {
		return cleanName(Buffer.from(payload, 'base64url').toString('utf8'));
	} catch {
		return null;
	}
};

// Auth: Bearer header, session cookie, or ?key=. Name: X-Quintanar-User header, ?user=, or the session cookie.
export const identify = (req: IncomingMessage, url: URL, password: string): Identity => {
	const cookieName = readSession(password, parseCookies(req.headers.cookie)[COOKIE_NAME]);
	let authenticated = cookieName !== null;
	const authz = req.headers.authorization;
	if (!authenticated && typeof authz === 'string' && /^bearer\s+/i.test(authz)) {
		authenticated = passwordMatches(authz.replace(/^bearer\s+/i, '').trim(), password);
	}
	const key = url.searchParams.get('key');
	if (!authenticated && key !== null) authenticated = passwordMatches(key, password);
	const headerName = req.headers['x-quintanar-user'];
	const name =
		cleanName(Array.isArray(headerName) ? headerName[0] : headerName) ??
		cleanName(url.searchParams.get('user')) ??
		cookieName ??
		ANONYMOUS;
	return {authenticated, name};
};

export const NAME_HELP =
	'Edits need your name. Pass it as the user query parameter (e.g. .../mcp?user=Alice), ' +
	'the X-Quintanar-User header, or log in from the browser with a name.';
