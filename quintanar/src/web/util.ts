import {useEffect, useState} from 'react';
import type {WaveformData} from '../shared/types';

// ---- api -------------------------------------------------------------------

export class ApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

export const UNAUTHORIZED_EVENT = 'qm-unauthorized';

export async function api<T = unknown>(
	path: string,
	init?: {method?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string>},
): Promise<T> {
	const headers: Record<string, string> = {...(init?.headers ?? {})};
	let body: BodyInit | undefined = init?.body;
	if (init?.json !== undefined) {
		headers['Content-Type'] = 'application/json';
		body = JSON.stringify(init.json);
	}
	const res = await fetch(path, {
		method: init?.method ?? (body !== undefined ? 'POST' : 'GET'),
		headers,
		body,
		credentials: 'same-origin',
	});
	const type = res.headers.get('content-type') ?? '';
	const data: unknown = type.includes('json')
		? await res.json().catch(() => null)
		: await res.text().catch(() => '');
	if (!res.ok) {
		if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
		let msg = `HTTP ${res.status}`;
		if (typeof data === 'string' && data) msg = data.slice(0, 300);
		else if (data && typeof data === 'object') {
			const d = data as {error?: unknown; message?: unknown};
			if (typeof d.error === 'string') msg = d.error;
			else if (typeof d.message === 'string') msg = d.message;
		}
		throw new ApiError(res.status, msg);
	}
	return data as T;
}

// ---- storage -----------------------------------------------------------------

export const getName = (): string => {
	try {
		return localStorage.getItem('qm.name') ?? '';
	} catch {
		return '';
	}
};
export const setName = (n: string) => {
	try {
		localStorage.setItem('qm.name', n);
	} catch {
		// ignore
	}
};
export const getPassword = (): string => {
	try {
		return sessionStorage.getItem('qm.pw') ?? '';
	} catch {
		return '';
	}
};
export const setPassword = (p: string) => {
	try {
		sessionStorage.setItem('qm.pw', p);
	} catch {
		// ignore
	}
};

// ---- routing -------------------------------------------------------------------

export const navigate = (path: string, replace = false) => {
	if (replace) history.replaceState(null, '', path);
	else history.pushState(null, '', path);
	window.dispatchEvent(new PopStateEvent('popstate'));
};

export const usePath = (): string => {
	const [path, setPath] = useState(window.location.pathname);
	useEffect(() => {
		const on = () => setPath(window.location.pathname);
		window.addEventListener('popstate', on);
		return () => window.removeEventListener('popstate', on);
	}, []);
	return path;
};

// ---- misc ------------------------------------------------------------------------

export const genId = (prefix: string): string =>
	`${prefix}-${Math.random().toString(36).slice(2, 7)}`;

export const shortMessage = (s: string): string => s;

export const slugify = (s: string): string =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40);

export const assetKind = (name: string): 'image' | 'video' | 'audio' | 'other' => {
	const ext = name.split('.').pop()?.toLowerCase() ?? '';
	if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp'].includes(ext)) return 'image';
	if (['mp4', 'webm', 'mov', 'm4v', 'mkv'].includes(ext)) return 'video';
	if (['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'].includes(ext)) return 'audio';
	return 'other';
};

export const probeDuration = (url: string, kind: 'video' | 'audio'): Promise<number | null> =>
	new Promise((resolve) => {
		const el = document.createElement(kind);
		el.preload = 'metadata';
		const done = (v: number | null) => {
			el.removeAttribute('src');
			resolve(v);
		};
		el.onloadedmetadata = () =>
			done(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null);
		el.onerror = () => done(null);
		setTimeout(() => done(null), 8000);
		el.src = url;
	});

export const fmtFrames = (frame: number, fps: number): string => {
	const s = frame / Math.max(1, fps);
	const m = Math.floor(s / 60);
	const sec = (s % 60).toFixed(2).padStart(5, '0');
	return `${m}:${sec}`;
};

export const fmtSize = (bytes: number): string => {
	if (!Number.isFinite(bytes)) return '';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
};

export const fmtSeconds = (s: number): string => {
	const m = Math.floor(s / 60);
	return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

// Waveform peaks (assets/.wave) fetched once per url.
const waveCache = new Map<string, WaveformData>();
export const useWave = (url: string | undefined): WaveformData | null => {
	const [data, setData] = useState<WaveformData | null>(url ? waveCache.get(url) ?? null : null);
	useEffect(() => {
		if (!url) {
			setData(null);
			return;
		}
		const hit = waveCache.get(url);
		if (hit) {
			setData(hit);
			return;
		}
		let dead = false;
		api<WaveformData>(url)
			.then((w) => {
				if (w && Array.isArray(w.peaks) && w.peaks.length > 0) {
					waveCache.set(url, w);
					if (!dead) setData(w);
				}
			})
			.catch(() => undefined);
		return () => {
			dead = true;
		};
	}, [url]);
	return data;
};

export const short = (v: unknown): string => {
	let s: string;
	try {
		s = typeof v === 'string' ? v : JSON.stringify(v);
	} catch {
		s = String(v);
	}
	if (s === undefined) return '(none)';
	return s.length > 120 ? `${s.slice(0, 117)}...` : s;
};

export const download = (blob: Blob, name: string) => {
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 10000);
};
