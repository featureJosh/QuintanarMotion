import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import {DocRenderer} from '../remotion/Renderer';
import type {Comment, CompositionDoc, Conflict, Item, Op, RendererProps} from '../shared/types';
import {writeBundle} from './bundle';
import {
	CommentsPanel,
	ConnectPanel,
	HistoryPanel,
	PropertiesPanel,
	RendersPanel,
	SettingsPanel,
} from './Panels';
import type {AssetInfo, Store} from './store';
import {Timeline} from './Timeline';
import {
	ApiError,
	api,
	assetKind,
	download,
	genId,
	getName,
	navigate,
	probeDuration,
	short,
	slugify,
} from './util';

type Tab = 'props' | 'comments' | 'history' | 'renders' | 'ai' | 'settings';

// ---- asset picker --------------------------------------------------------------------

const AssetPicker: React.FC<{
	kind: 'image' | 'video' | 'audio';
	assets: AssetInfo[];
	upload: (f: File) => Promise<string>;
	onPick: (name: string) => void;
	onClose: () => void;
	onError: (m: string) => void;
}> = ({kind, assets, upload, onPick, onClose, onError}) => {
	const [busy, setBusy] = useState(false);
	const list = assets.filter((a) => assetKind(a.name) === kind);
	const accept = kind === 'image' ? 'image/*' : kind === 'video' ? 'video/*' : 'audio/*';
	return (
		<div className="modal-back" onMouseDown={onClose}>
			<div className="modal" onMouseDown={(e) => e.stopPropagation()}>
				<h3>Choose {kind}</h3>
				{list.length === 0 && <div className="muted">No {kind} files uploaded yet.</div>}
				<div className="asset-list">
					{list.map((a) => (
						<button key={a.name} className="asset" onClick={() => onPick(a.name)}>
							{kind === 'image' && <img src={a.url} alt="" />}
							<span>{a.name}</span>
						</button>
					))}
				</div>
				<label className="upload">
					<input
						type="file"
						accept={accept}
						disabled={busy}
						onChange={async (e) => {
							const f = e.target.files?.[0];
							if (!f) return;
							setBusy(true);
							try {
								onPick(await upload(f));
							} catch (err) {
								onError((err as Error).message);
							} finally {
								setBusy(false);
							}
						}}
					/>
					{busy ? 'Uploading...' : `Upload a ${kind} file`}
				</label>
				<button onClick={onClose}>Cancel</button>
			</div>
		</div>
	);
};

// ---- conflicts banner ------------------------------------------------------------------

const ConflictBanner: React.FC<{
	conflicts: Conflict[];
	onResolve: (id: string, choice: 'current' | 'proposed') => void;
}> = ({conflicts, onResolve}) => {
	if (conflicts.length === 0) return null;
	return (
		<div className="conflicts">
			<div className="conflicts-title">
				{conflicts.length} conflict{conflicts.length === 1 ? '' : 's'} need a decision
			</div>
			{conflicts.map((c) => (
				<div className="conflict" key={c.id}>
					<div className="path">{c.path.join(' / ')}</div>
					<div className="sides">
						<div>
							<div className="muted small-text">Current ({c.current.author})</div>
							<code>{short(c.current.value)}</code>
						</div>
						<div>
							<div className="muted small-text">Proposed ({c.proposed.author})</div>
							<code>{c.proposed.deleted ? '(delete)' : short(c.proposed.value)}</code>
						</div>
					</div>
					{c.message && <div className="muted small-text">"{c.message}"</div>}
					<div className="row">
						<button onClick={() => onResolve(c.id, 'current')}>Keep current</button>
						<button className="primary" onClick={() => onResolve(c.id, 'proposed')}>Take proposed</button>
					</div>
				</div>
			))}
		</div>
	);
};

// ---- local save helpers -------------------------------------------------------------------

let savedHandle: {createWritable: () => Promise<{write: (b: Blob) => Promise<void>; close: () => Promise<void>}>} | null = null;

const bundleBlob = (store: Store): Blob => {
	const bytes = writeBundle(store.doc as CompositionDoc, store.comments, store.localAssets);
	return new Blob([bytes as BlobPart], {type: 'application/zip'});
};

// ---- editor ----------------------------------------------------------------------------------

export const Editor: React.FC<{store: Store; localFileName?: string}> = ({store, localFileName}) => {
	const {doc: liveDoc} = store;
	const isLocal = store.mode === 'local';
	const playerRef = useRef<PlayerRef>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [frame, setFrame] = useState(0);
	const [tab, setTab] = useState<Tab>('props');
	const [histDoc, setHistDoc] = useState<CompositionDoc | null>(null);
	const [histCommit, setHistCommit] = useState<string | null>(null);
	const [toast, setToast] = useState<{text: string; error: boolean} | null>(null);
	const [picker, setPicker] = useState<'image' | 'video' | 'audio' | null>(null);
	const readOnly = histDoc !== null;
	const doc = histDoc ?? liveDoc;

	const say = useCallback((text: string, error = false) => {
		setToast({text, error});
		setTimeout(() => setToast((t) => (t && t.text === text ? null : t)), 6000);
	}, []);

	// ---- editing ----
	const edit = useCallback(
		(ops: Op[], message: string) => {
			if (readOnly) return;
			store
				.edit(ops, message)
				.then((res) => {
					if (res && res.conflicts && res.conflicts.length > 0) {
						say(`${res.conflicts.length} of your changes conflict with someone else's edit. See the banner.`, true);
					}
				})
				.catch((e: Error) => say(e instanceof ApiError ? e.message : `Edit failed: ${e.message}`, true));
		},
		[store, readOnly, say],
	);

	// ---- player ----
	const previewDoc = useMemo(() => {
		if (!doc) return null;
		if (!isLocal) return doc;
		const urlOf = new Map(store.assets.map((a) => [a.name, a.url]));
		const next = structuredClone(doc);
		for (const it of Object.values(next.items)) {
			const props = it.props as {src?: unknown};
			if (typeof props?.src === 'string' && props.src.startsWith('asset:')) {
				const u = urlOf.get(props.src.slice(6));
				if (u) props.src = u;
			}
		}
		return next;
	}, [doc, isLocal, store.assets]);

	const inputProps: RendererProps | null = useMemo(
		() => (previewDoc ? {doc: previewDoc, assetBase: store.assetBase} : null),
		[previewDoc, store.assetBase],
	);

	const ready = store.ready && doc !== null;
	useEffect(() => {
		const p = playerRef.current;
		if (!p) return;
		const on = (e: {detail: {frame: number}}) => setFrame(e.detail.frame);
		p.addEventListener('frameupdate', on);
		return () => p.removeEventListener('frameupdate', on);
	}, [ready]);

	const seek = useCallback((f: number) => {
		playerRef.current?.seekTo(f);
		setFrame(f);
	}, []);

	// ---- keyboard ----
	const removeItem = useCallback(
		(id: string) => {
			const it = doc?.items[id];
			edit([{op: 'remove', id}], `Delete ${it?.name || id}`);
			setSelectedId(null);
		},
		[doc, edit],
	);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const t = e.target as HTMLElement | null;
			if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
			if (e.code === 'Space') {
				e.preventDefault();
				playerRef.current?.toggle();
			} else if (e.key === 'Delete' && selectedId) {
				e.preventDefault();
				removeItem(selectedId);
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [selectedId, removeItem]);

	// ---- conflict notifications ----
	const seen = useRef<Set<string>>(new Set());
	const baseline = useRef(true);
	useEffect(() => {
		if (!store.ready) return;
		const t = setTimeout(() => (baseline.current = false), 2500);
		return () => clearTimeout(t);
	}, [store.ready]);
	useEffect(() => {
		const askOnce = () => {
			if ('Notification' in window && Notification.permission === 'default') {
				Notification.requestPermission().catch(() => undefined);
			}
		};
		window.addEventListener('click', askOnce, {once: true});
		return () => window.removeEventListener('click', askOnce);
	}, []);
	useEffect(() => {
		const fresh = store.conflicts.filter((c) => !seen.current.has(c.id));
		for (const c of fresh) seen.current.add(c.id);
		if (baseline.current || fresh.length === 0) return;
		try {
			const ctx = new AudioContext();
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.connect(gain);
			gain.connect(ctx.destination);
			osc.frequency.value = 660;
			gain.gain.setValueAtTime(0.15, ctx.currentTime);
			gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
			osc.start();
			osc.stop(ctx.currentTime + 0.5);
		} catch {
			// no audio
		}
		if ('Notification' in window && Notification.permission === 'granted') {
			const c = fresh[0];
			try {
				new Notification(`Conflict in ${store.slug ?? 'composition'}`, {
					body: `${c.proposed.author} vs ${c.current.author}: ${c.path.join('/')}`,
				});
			} catch {
				// ignore
			}
		}
	}, [store.conflicts, store.slug]);

	// ---- add items ----
	const addItem = useCallback(
		async (type: Item['type'], assetName?: string) => {
			if (!doc) return;
			const fps = doc.fps;
			const from = Math.min(frame, Math.max(0, doc.durationInFrames - 1));
			const id = genId(type);
			let dur = Math.max(1, Math.min(fps * 3, doc.durationInFrames - from));
			const full = {x: 0, y: 0, width: doc.width, height: doc.height};
			let item: Item;
			if (type === 'text') {
				item = {
					id, type, name: 'Text', from, durationInFrames: dur,
					layout: {x: Math.round(doc.width * 0.1), y: Math.round(doc.height / 2 - 80), width: Math.round(doc.width * 0.8), height: 160},
					props: {text: 'New text', fontFamily: 'Inter', fontSize: 96, fontWeight: 700, color: '#ffffff', align: 'center'},
				};
			} else if (type === 'shape') {
				item = {
					id, type, name: 'Shape', from, durationInFrames: dur,
					layout: {x: Math.round(doc.width / 2 - 200), y: Math.round(doc.height / 2 - 150), width: 400, height: 300},
					props: {shape: 'rect', fill: '#4f8cff', radius: 24},
				};
			} else {
				const src = `asset:${assetName}`;
				const url =
					store.assets.find((a) => a.name === assetName)?.url ??
					(store.assetBase ? `${store.assetBase}/${encodeURIComponent(assetName ?? '')}` : undefined);
				if (type !== 'image' && url) {
					const secs = await probeDuration(url, type as 'video' | 'audio');
					dur = secs ? Math.max(1, Math.round(secs * fps)) : fps * 5;
				} else if (type === 'image') dur = Math.max(1, Math.min(fps * 5, doc.durationInFrames - from));
				if (type === 'image') item = {id, type, name: assetName, from, durationInFrames: dur, layout: full, props: {src, fit: 'contain'}};
				else if (type === 'video') item = {id, type, name: assetName, from, durationInFrames: dur, layout: full, props: {src, fit: 'contain', volume: 1}};
				else item = {id, type: 'audio', name: assetName, from, durationInFrames: dur, layout: {x: 0, y: 0, width: 100, height: 100}, props: {src, volume: 1}};
			}
			edit([{op: 'add', item}], `Add ${type}${assetName ? ` ${assetName}` : ''}`);
			setSelectedId(id);
			setTab('props');
		},
		[doc, frame, edit, store.assets],
	);

	// ---- save ----
	const saveToDevice = async () => {
		if (!isLocal || !doc) return;
		const blob = bundleBlob(store);
		const name = `${doc.slug || slugify(doc.title) || 'composition'}.qmotion`;
		const w = window as unknown as {showSaveFilePicker?: (o: unknown) => Promise<NonNullable<typeof savedHandle>>};
		if (w.showSaveFilePicker) {
			try {
				if (!savedHandle) {
					savedHandle = await w.showSaveFilePicker({
						suggestedName: localFileName || name,
						types: [{description: 'QuintanarMotion bundle', accept: {'application/zip': ['.qmotion']}}],
					});
				}
				const ws = await savedHandle.createWritable();
				await ws.write(blob);
				await ws.close();
				say('Saved to this device.');
				return;
			} catch (e) {
				if ((e as Error).name === 'AbortError') return;
				savedHandle = null;
			}
		}
		download(blob, name);
		say('Downloaded the .qmotion file.');
	};

	const saveToCloud = async () => {
		if (!isLocal || !doc) return;
		const entered = window.prompt('Name (slug) for the cloud copy: lowercase letters, numbers and dashes', doc.slug || slugify(doc.title));
		if (!entered) return;
		const slug = slugify(entered);
		if (!slug) return;
		const blob = bundleBlob(store);
		const send = (overwrite: number) =>
			api(`/api/import?slug=${encodeURIComponent(slug)}&overwrite=${overwrite}`, {
				method: 'POST',
				body: blob,
				headers: {'Content-Type': 'application/zip'},
			});
		try {
			try {
				await send(0);
			} catch (e) {
				if (e instanceof ApiError && e.status === 409 && window.confirm(`"${slug}" already exists in the cloud. Replace it?`)) await send(1);
				else throw e;
			}
			navigate(`/${slug}`);
		} catch (e) {
			say(`Upload failed: ${(e as Error).message}`, true);
		}
	};

	const jump = (c: Comment) => {
		if (c.itemId && doc?.items[c.itemId]) setSelectedId(c.itemId);
		if (c.frame !== undefined) seek(Math.max(0, Math.min(c.frame, (doc?.durationInFrames ?? 1) - 1)));
	};

	if (store.error) {
		return (
			<div className="center-page">
				<h2>Cannot open this composition</h2>
				<p className="err">{store.error}</p>
				<a href="/" onClick={(e) => {e.preventDefault(); navigate('/');}}>Back to all compositions</a>
			</div>
		);
	}
	if (!ready || !doc || !inputProps) return <div className="center-page muted">Loading...</div>;

	const selected = selectedId ? doc.items[selectedId] ?? null : null;
	const tabs: [Tab, string][] = isLocal
		? [['props', 'Properties'], ['comments', 'Comments'], ['settings', 'Composition']]
		: [['props', 'Properties'], ['comments', 'Comments'], ['history', 'History'], ['renders', 'Renders'], ['settings', 'Composition'], ['ai', 'Connect an AI']];
	const openComments = store.comments.filter((c) => !c.resolved).length;

	return (
		<div className="editor">
			<header className="topbar">
				<a href="/" className="brand" onClick={(e) => {e.preventDefault(); navigate('/');}}>QuintanarMotion</a>
				<div className="title">
					{doc.title || store.slug || 'Untitled'}
					<span className="badge">{isLocal ? 'On this device' : `/${store.slug}`}</span>
					{!isLocal && <span className={'conn ' + (store.connected ? 'on' : 'off')} title={store.connected ? 'Live' : 'Reconnecting...'} />}
				</div>
				<div className="presence">
					{store.users.map((u) => <span key={u} className="chip" title="Viewing now">{u}</span>)}
				</div>
				<div className="actions">
					{isLocal ? (
						<>
							<button onClick={saveToDevice}>Save to this device</button>
							<button className="primary" onClick={saveToCloud}>Save to cloud</button>
						</>
					) : (
						<>
							<a className="button" href={`/api/c/${encodeURIComponent(store.slug as string)}/export`} download>Save to this device</a>
							<button className="primary" onClick={() => {
								store.startRender().then(() => setTab('renders')).catch((e: Error) => say(e.message, true));
							}}>Render</button>
						</>
					)}
				</div>
			</header>

			{!isLocal && <ConflictBanner conflicts={store.conflicts} onResolve={(id, choice) => store.resolveConflict(id, choice).catch((e: Error) => say(e.message, true))} />}
			{readOnly && (
				<div className="preview-banner">
					Previewing an older version (read-only).
					<button onClick={() => {setHistDoc(null); setHistCommit(null);}}>Back to current</button>
				</div>
			)}
			{toast && <div className={'toast' + (toast.error ? ' error' : '')} onClick={() => setToast(null)}>{toast.text}</div>}

			<div className="main">
				<div className="center">
					<div className="addbar">
						<span className="muted">Add</span>
						<button disabled={readOnly} onClick={() => addItem('text')}>Text</button>
						<button disabled={readOnly} onClick={() => addItem('shape')}>Shape</button>
						<button disabled={readOnly} onClick={() => setPicker('image')}>Image</button>
						<button disabled={readOnly} onClick={() => setPicker('video')}>Video</button>
						<button disabled={readOnly} onClick={() => setPicker('audio')}>Audio</button>
						<span className="spacer" />
						<span className="muted">Space = play/pause, Delete = remove selected</span>
					</div>
					<div className="player-wrap">
						<Player
							ref={playerRef}
							component={DocRenderer}
							inputProps={inputProps}
							durationInFrames={Math.max(1, Math.round(doc.durationInFrames))}
							fps={Math.max(1, Math.round(doc.fps))}
							compositionWidth={Math.max(1, Math.round(doc.width))}
							compositionHeight={Math.max(1, Math.round(doc.height))}
							controls
							loop
							clickToPlay={false}
							style={{width: '100%', maxHeight: '100%', aspectRatio: `${doc.width} / ${doc.height}`}}
						/>
					</div>
					<Timeline
						doc={doc}
						selectedId={selectedId}
						frame={frame}
						readOnly={readOnly}
						onSelect={setSelectedId}
						onSeek={seek}
						onCommit={(id, from, dur) => {
							const it = doc.items[id];
							const label = it?.name || id;
							const ops: Op[] = [];
							if (it && from !== it.from) ops.push({op: 'set', path: ['items', id, 'from'], value: from});
							if (it && dur !== it.durationInFrames) ops.push({op: 'set', path: ['items', id, 'durationInFrames'], value: dur});
							edit(ops, `Move ${label} on the timeline`);
						}}
					/>
				</div>
				<aside className="side">
					<div className="tabs">
						{tabs.map(([k, l]) => (
							<button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
								{l}{k === 'comments' && openComments > 0 ? ` (${openComments})` : ''}
							</button>
						))}
					</div>
					<div className="panel">
						{tab === 'props' && (
							<PropertiesPanel item={selected} doc={doc} frame={frame} assets={store.assets} disabled={readOnly} edit={edit} onDelete={() => selected && removeItem(selected.id)} />
						)}
						{tab === 'comments' && (
							<CommentsPanel
								comments={store.comments}
								doc={doc}
								frame={frame}
								selectedId={selectedId}
								onAdd={store.addComment}
								onReply={store.replyComment}
								onResolve={store.resolveComment}
								onJump={jump}
								onError={(m) => say(m, true)}
							/>
						)}
						{tab === 'history' && store.slug && (
							<HistoryPanel
								slug={store.slug}
								rev={store.rev}
								previewCommit={histCommit}
								onPreview={(d, c) => {setHistDoc(d); setHistCommit(c);}}
								onError={(m) => say(m, true)}
							/>
						)}
						{tab === 'renders' && store.slug && (
							<RendersPanel slug={store.slug} jobs={store.jobs} canRender onStart={() => store.startRender().catch((e: Error) => say(e.message, true))} />
						)}
						{tab === 'settings' && <SettingsPanel doc={doc} disabled={readOnly} edit={edit} />}
						{tab === 'ai' && store.slug && <ConnectPanel slug={store.slug} />}
					</div>
					{isLocal && (
						<div className="local-note">
							Editing a file from this device. Nothing is uploaded and nobody else can edit it. Collaboration, history, rendering and AI access need Save to cloud.
						</div>
					)}
					<div className="local-note muted">Signed in as {getName() || 'unknown'}</div>
				</aside>
			</div>

			{picker && (
				<AssetPicker
					kind={picker}
					assets={store.assets}
					upload={store.uploadAsset}
					onClose={() => setPicker(null)}
					onError={(m) => say(m, true)}
					onPick={(name) => {
						const kind = picker;
						setPicker(null);
						addItem(kind, name);
					}}
				/>
			)}
		</div>
	);
};
