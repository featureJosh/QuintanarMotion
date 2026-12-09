import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {
	AnyServerEvent,
	AssetEntry,
	BridgeJob,
	Comment,
	CompositionDoc,
	Conflict,
	EditResult,
	Op,
	RenderJobInfo,
} from '../shared/types';
import type {LocalBundle} from './bundle';
import {applyOpsLocal} from './localdoc';
import {api, genId, getName} from './util';

// An asset as the web app sees it: always name + url; the rest comes from the
// server's FFmpeg pipeline (cloud mode only).
export type AssetInfo = {name: string; url: string} & Partial<Omit<AssetEntry, 'name' | 'url'>>;

export type Store = {
	mode: 'cloud' | 'local';
	slug: string | null;
	ready: boolean;
	error: string | null;
	connected: boolean;
	doc: CompositionDoc | null;
	rev: number;
	conflicts: Conflict[];
	comments: Comment[];
	users: string[];
	jobs: RenderJobInfo[];
	bridgeJobs: BridgeJob[];
	assets: AssetInfo[];
	assetBase: string;
	// Local mode only: raw asset bytes for saving.
	localAssets: Record<string, Uint8Array>;
	edit: (ops: Op[], message: string) => Promise<EditResult | null>;
	uploadAsset: (file: File) => Promise<string>;
	refreshAssets: () => Promise<void>;
	addComment: (text: string, itemId?: string, frame?: number) => Promise<void>;
	replyComment: (id: string, text: string) => Promise<void>;
	resolveComment: (id: string) => Promise<void>;
	resolveConflict: (id: string, choice: 'current' | 'proposed') => Promise<void>;
	startRender: (normalize?: boolean) => Promise<void>;
};

const toAssets = (list: unknown, assetBase: string): AssetInfo[] => {
	const arr = Array.isArray(list)
		? list
		: list && typeof list === 'object' && Array.isArray((list as {assets?: unknown}).assets)
			? (list as {assets: unknown[]}).assets
			: [];
	const out: AssetInfo[] = [];
	for (const a of arr) {
		if (typeof a === 'string') {
			out.push({name: a, url: `${assetBase}/${encodeURIComponent(a)}`});
		} else if (a && typeof a === 'object') {
			const o = a as Partial<AssetEntry> & {file?: string};
			const name = o.name ?? o.file;
			if (typeof name !== 'string') continue;
			out.push({...o, name, url: typeof o.url === 'string' ? o.url : `${assetBase}/${encodeURIComponent(name)}`});
		}
	}
	return out;
};

// ---- cloud ------------------------------------------------------------------------

export const useCloudStore = (slug: string): Store => {
	const [doc, setDoc] = useState<CompositionDoc | null>(null);
	const [rev, setRev] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const [connected, setConnected] = useState(false);
	const [conflicts, setConflicts] = useState<Conflict[]>([]);
	const [comments, setComments] = useState<Comment[]>([]);
	const [users, setUsers] = useState<string[]>([]);
	const [jobs, setJobs] = useState<RenderJobInfo[]>([]);
	const [bridgeJobs, setBridgeJobs] = useState<BridgeJob[]>([]);
	const [assets, setAssets] = useState<AssetInfo[]>([]);
	const revRef = useRef(0);
	const base = `/api/c/${encodeURIComponent(slug)}`;
	const assetBase = `/c/${encodeURIComponent(slug)}/assets`;

	const applyDoc = useCallback((d: CompositionDoc, r: number) => {
		if (r >= revRef.current) {
			revRef.current = r;
			setRev(r);
			setDoc(d);
		}
	}, []);

	const refreshAssets = useCallback(async () => {
		try {
			const list = await api<unknown>(`${base}/assets`);
			setAssets(toAssets(list, assetBase));
		} catch {
			// ignore
		}
	}, [base, assetBase]);

	const refetch = useCallback(async () => {
		const r = await api<{doc: CompositionDoc; rev: number}>(base);
		applyDoc(r.doc, r.rev);
	}, [base, applyDoc]);

	useEffect(() => {
		let closed = false;
		revRef.current = 0;
		setDoc(null);
		setError(null);
		refetch().catch((e: Error) => !closed && setError(e.message));
		api<Comment[]>(`${base}/comments`).then((c) => !closed && Array.isArray(c) && setComments(c)).catch(() => undefined);
		api<Conflict[]>(`${base}/conflicts`).then((c) => !closed && Array.isArray(c) && setConflicts(c)).catch(() => undefined);
		setBridgeJobs([]);
		api<RenderJobInfo[]>('/api/renders')
			.then((j) => !closed && Array.isArray(j) && setJobs(j.filter((x) => x.slug === slug)))
			.catch(() => undefined);
		refreshAssets();

		const es = new EventSource(`${base}/events`);
		es.onopen = () => setConnected(true);
		es.onerror = () => setConnected(false);
		es.onmessage = (m) => {
			let ev: AnyServerEvent;
			try {
				ev = JSON.parse(m.data) as AnyServerEvent;
			} catch {
				return;
			}
			switch (ev.type) {
				case 'doc':
					applyDoc(ev.doc, ev.rev);
					break;
				case 'conflicts':
					setConflicts(ev.conflicts);
					break;
				case 'comments':
					setComments(ev.comments);
					break;
				case 'presence':
					setUsers(ev.users);
					break;
				case 'render':
					if (ev.job.slug === slug) {
						setJobs((prev) => {
							const rest = prev.filter((j) => j.id !== ev.job.id);
							return [ev.job as RenderJobInfo, ...rest];
						});
					}
					break;
				case 'assets':
					setAssets(toAssets(ev.assets, assetBase));
					break;
				case 'bridge':
					if (!ev.job.slug || ev.job.slug === slug) {
						setBridgeJobs((prev) => {
							const rest = prev.filter((j) => j.id !== ev.job.id);
							return [ev.job, ...rest].slice(0, 30);
						});
					}
					break;
			}
		};
		return () => {
			closed = true;
			es.close();
		};
	}, [slug, base, assetBase, refetch, applyDoc, refreshAssets]);

	const edit = useCallback(
		async (ops: Op[], message: string) => {
			if (ops.length === 0) return null;
			const result = await api<EditResult>(`${base}/ops`, {
				json: {baseRev: revRef.current, ops, message},
			});
			// Safety net in case the event stream is slow or disconnected.
			if (result && typeof result.rev === 'number' && result.rev > revRef.current) {
				setTimeout(() => {
					if (revRef.current < result.rev) refetch().catch(() => undefined);
				}, 800);
			}
			return result;
		},
		[base, refetch],
	);

	const uploadAsset = useCallback(
		async (file: File) => {
			await api(`${base}/assets?name=${encodeURIComponent(file.name)}`, {
				method: 'POST',
				body: file,
				headers: {'Content-Type': file.type || 'application/octet-stream'},
			});
			await refreshAssets();
			return file.name;
		},
		[base, refreshAssets],
	);

	const addComment = useCallback(
		async (text: string, itemId?: string, frame?: number) => {
			await api(`${base}/comments`, {json: {text, itemId, frame}});
			api<Comment[]>(`${base}/comments`).then((c) => Array.isArray(c) && setComments(c)).catch(() => undefined);
		},
		[base],
	);
	const replyComment = useCallback(
		async (id: string, text: string) => {
			await api(`${base}/comments/${encodeURIComponent(id)}/reply`, {json: {text}});
			api<Comment[]>(`${base}/comments`).then((c) => Array.isArray(c) && setComments(c)).catch(() => undefined);
		},
		[base],
	);
	const resolveComment = useCallback(
		async (id: string) => {
			await api(`${base}/comments/${encodeURIComponent(id)}/resolve`, {json: {}});
			api<Comment[]>(`${base}/comments`).then((c) => Array.isArray(c) && setComments(c)).catch(() => undefined);
		},
		[base],
	);
	const resolveConflict = useCallback(
		async (id: string, choice: 'current' | 'proposed') => {
			await api(`${base}/conflicts/${encodeURIComponent(id)}/resolve`, {json: {choice}});
			api<Conflict[]>(`${base}/conflicts`).then((c) => Array.isArray(c) && setConflicts(c)).catch(() => undefined);
			refetch().catch(() => undefined);
		},
		[base, refetch],
	);
	const startRender = useCallback(async (normalize = true) => {
		const job = await api<RenderJobInfo>(`${base}/render`, {json: {normalize}});
		if (job && job.id) setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
	}, [base]);

	return {
		mode: 'cloud',
		slug,
		ready: doc !== null,
		error,
		connected,
		doc,
		rev,
		conflicts,
		comments,
		users,
		jobs,
		bridgeJobs,
		assets,
		assetBase,
		localAssets: {},
		edit,
		uploadAsset,
		refreshAssets,
		addComment,
		replyComment,
		resolveComment,
		resolveConflict,
		startRender,
	};
};

// ---- local -------------------------------------------------------------------------

const mimeOf = (name: string): string => {
	const ext = name.split('.').pop()?.toLowerCase() ?? '';
	const map: Record<string, string> = {
		png: 'image/png',
		jpg: 'image/jpeg',
		jpeg: 'image/jpeg',
		gif: 'image/gif',
		webp: 'image/webp',
		svg: 'image/svg+xml',
		mp4: 'video/mp4',
		webm: 'video/webm',
		mov: 'video/quicktime',
		mp3: 'audio/mpeg',
		wav: 'audio/wav',
		ogg: 'audio/ogg',
		m4a: 'audio/mp4',
	};
	return map[ext] ?? 'application/octet-stream';
};

export const useLocalStore = (bundle: LocalBundle): Store => {
	const [doc, setDoc] = useState<CompositionDoc>(bundle.doc);
	const [rev, setRev] = useState(0);
	const [comments, setComments] = useState<Comment[]>(bundle.comments);
	const [rawAssets, setRawAssets] = useState<Record<string, Uint8Array>>(bundle.assets);
	const urls = useRef<Map<string, string>>(new Map());
	const [, bump] = useState(0);

	const urlFor = useCallback(
		(name: string): string => {
			let u = urls.current.get(name);
			if (!u) {
				u = URL.createObjectURL(new Blob([rawAssets[name] as BlobPart], {type: mimeOf(name)}));
				urls.current.set(name, u);
			}
			return u;
		},
		[rawAssets],
	);

	useEffect(() => {
		const map = urls.current;
		return () => {
			for (const u of map.values()) URL.revokeObjectURL(u);
			map.clear();
		};
	}, []);

	const assets = useMemo(
		() => Object.keys(rawAssets).map((name) => ({name, url: urlFor(name)})),
		[rawAssets, urlFor],
	);

	const edit = useCallback(
		async (ops: Op[]) => {
			if (ops.length === 0) return null;
			const next = applyOpsLocal(doc, ops);
			setDoc(next);
			setRev((r) => r + 1);
			return {rev: rev + 1, applied: ops.length, conflicts: []};
		},
		[doc, rev],
	);

	const uploadAsset = useCallback(
		async (file: File) => {
			let name = file.name;
			let n = 1;
			while (rawAssets[name]) {
				const dot = file.name.lastIndexOf('.');
				const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
				const ext = dot > 0 ? file.name.slice(dot) : '';
				name = `${stem}-${n++}${ext}`;
			}
			const bytes = new Uint8Array(await file.arrayBuffer());
			setRawAssets((prev) => ({...prev, [name]: bytes}));
			return name;
		},
		[rawAssets],
	);

	const noop = useCallback(async () => {
		bump((x) => x + 1);
	}, []);

	const me = getName() || 'You';
	const addComment = useCallback(
		async (text: string, itemId?: string, frame?: number) => {
			setComments((prev) => [
				...prev,
				{id: genId('c'), author: me, text, createdAt: new Date().toISOString(), itemId, frame, replies: []},
			]);
		},
		[me],
	);
	const replyComment = useCallback(
		async (id: string, text: string) => {
			setComments((prev) =>
				prev.map((c) =>
					c.id === id
						? {...c, replies: [...(c.replies ?? []), {author: me, text, createdAt: new Date().toISOString()}]}
						: c,
				),
			);
		},
		[me],
	);
	const resolveComment = useCallback(async (id: string) => {
		setComments((prev) => prev.map((c) => (c.id === id ? {...c, resolved: true} : c)));
	}, []);

	return {
		mode: 'local',
		slug: null,
		ready: true,
		error: null,
		connected: true,
		doc,
		rev,
		conflicts: [],
		comments,
		users: [],
		jobs: [],
		bridgeJobs: [],
		assets,
		assetBase: '',
		localAssets: rawAssets,
		edit,
		uploadAsset,
		refreshAssets: noop,
		addComment,
		replyComment,
		resolveComment,
		resolveConflict: async () => undefined,
		startRender: async () => undefined,
	};
};
