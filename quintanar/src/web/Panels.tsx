import React, {useCallback, useEffect, useState} from 'react';
import {ANIMATION_PROPERTIES, itemStart} from '../shared/doc';
import type {
	BridgeJob,
	BridgesInfo,
	ClientVersionInfo,
	CodeProps,
	Comment,
	CompositionDoc,
	HistoryEntry,
	HtmlProps,
	Item,
	Op,
	RenderJobInfo,
	TextReveal,
	ThreeProps,
} from '../shared/types';
import {AnimationsSection, type AnimLike} from './Animations';
import type {KfSel} from './anim';
import {CodeEditor, HtmlEditor, RevealEditor, ThreeEditor} from './ItemEditors';
import {ColorField, CopyBox, NumField, SelectField, TextField} from './Fields';
import {api, fmtFrames, getName, getPassword} from './util';
import type {AssetInfo} from './store';

type Edit = (ops: Op[], message: string) => void;

const GENERIC_FONTS = ['Inter', 'Roboto', 'Poppins', 'Montserrat', 'Open Sans', 'Lato', 'Oswald', 'Playfair Display', 'Bebas Neue', 'Arial', 'Georgia', 'Courier New'];
const DEFAULT_PATH = 'M 100 100 C 500 100 700 500 1100 500';
const TYPE_TITLES: Record<string, string> = {three: '3D scene', html: 'HTML', code: 'Code'};

// ---- properties -----------------------------------------------------------------

export const PropertiesPanel: React.FC<{
	item: Item | null;
	doc: CompositionDoc;
	frame: number;
	assets: AssetInfo[];
	disabled: boolean;
	edit: Edit;
	onDelete: () => void;
	sel: KfSel;
	onSel: (s: KfSel) => void;
}> = ({item, doc, assets, disabled, edit, onDelete, sel, onSel}) => {
	if (!item) return <div className="muted pad">Select an item in the timeline or add one with the Add buttons.</div>;
	const label = item.name || item.id;
	const setp = (path: string[], value: unknown, what: string) =>
		edit([{op: 'set', path: ['items', item.id, ...path], value}], `Set ${what} of ${label}`);
	const idx = doc.order.indexOf(item.id);
	const p = item.props as Record<string, unknown>;
	const L = item.layout;
	const num = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : undefined);
	const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : undefined);
	const srcKind = item.type === 'image' ? 'image' : item.type === 'video' ? 'video' : 'audio';
	const markers = Object.entries(doc.markers ?? {});
	const fm = item.fromMarker;
	const markerOk = !!fm && !!doc.markers && Object.prototype.hasOwnProperty.call(doc.markers, fm.marker);
	const start = itemStart(doc, item);

	const defaultAnim = (property: string): AnimLike => {
		const kf = (a: number, b: number): AnimLike['keyframes'] => [{frame: 0, value: a, easing: 'power2.out'}, {frame: 20, value: b}];
		switch (property) {
			case 'x': return {property, keyframes: kf(L.x - 200, L.x)};
			case 'y': return {property, keyframes: kf(L.y + 120, L.y)};
			case 'scale': return {property, keyframes: kf(0, L.scale ?? 1)};
			case 'rotation': return {property, keyframes: kf(-45, L.rotation ?? 0)};
			case 'blur': return {property, keyframes: kf(20, 0)};
			case 'path': return {property, svgPath: DEFAULT_PATH, keyframes: [{frame: 0, value: 0, easing: 'ease-in-out'}, {frame: 60, value: 1}]};
			default: return {property, keyframes: kf(0, L.opacity ?? 1)};
		}
	};

	return (
		<div className="props">
			<div className="row between">
				<strong>
					{item.type} <span className="muted">{item.id}</span>
				</strong>
				<span>
					<button className="small" disabled={disabled || idx >= doc.order.length - 1} onClick={() => edit([{op: 'move', id: item.id, index: idx + 1}], `Raise ${label}`)} title="Bring forward">Up</button>{' '}
					<button className="small" disabled={disabled || idx <= 0} onClick={() => edit([{op: 'move', id: item.id, index: idx - 1}], `Lower ${label}`)} title="Send backward">Down</button>{' '}
					<button className="danger small" disabled={disabled} onClick={onDelete}>Delete</button>
				</span>
			</div>
			<TextField label="Name" value={item.name} disabled={disabled} onCommit={(s) => setp(['name'], s, 'name')} />
			<div className="grid2">
				<NumField label="Start frame" value={item.from} disabled={disabled} onCommit={(n) => setp(['from'], Math.max(0, Math.round(n)), 'start')} />
				<NumField label="Duration (frames)" value={item.durationInFrames} disabled={disabled} onCommit={(n) => setp(['durationInFrames'], Math.max(1, Math.round(n)), 'duration')} />
			</div>
			<div className="grid2">
				<label className="field">
					<span>Start at marker</span>
					<select
						value={fm?.marker ?? ''}
						disabled={disabled}
						onChange={(e) =>
							e.target.value === ''
								? edit([{op: 'delete', path: ['items', item.id, 'fromMarker']}], `Stop ${label} following a marker`)
								: setp(['fromMarker'], {marker: e.target.value, offset: fm?.offset ?? 0}, 'start marker')
						}
					>
						<option value="">(none: use start frame)</option>
						{fm && !markerOk && <option value={fm.marker}>{fm.marker} (missing)</option>}
						{markers.map(([id, m]) => <option key={id} value={id}>{`${m.label || id} (frame ${m.frame})`}</option>)}
					</select>
				</label>
				{fm && (
					<NumField label="Offset (frames)" value={fm.offset} fallback={0} disabled={disabled} onCommit={(n) => setp(['fromMarker', 'offset'], Math.round(n), 'marker offset')} />
				)}
			</div>
			{fm && <div className="muted small-text">{markerOk ? `Starts at frame ${start} (the marker's frame plus the offset). The start frame above is ignored.` : 'That marker no longer exists, so the start frame above is used.'}</div>}

			{item.type !== 'audio' && (
				<>
					<h4>Layout</h4>
					<div className="grid2">
						<NumField label="X" value={L.x} disabled={disabled} onCommit={(n) => setp(['layout', 'x'], n, 'x')} />
						<NumField label="Y" value={L.y} disabled={disabled} onCommit={(n) => setp(['layout', 'y'], n, 'y')} />
						<NumField label="Width" value={L.width} disabled={disabled} onCommit={(n) => setp(['layout', 'width'], Math.max(0, n), 'width')} />
						<NumField label="Height" value={L.height} disabled={disabled} onCommit={(n) => setp(['layout', 'height'], Math.max(0, n), 'height')} />
						<NumField label="Rotation" value={L.rotation} fallback={0} disabled={disabled} onCommit={(n) => setp(['layout', 'rotation'], n, 'rotation')} />
						<NumField label="Scale" value={L.scale} fallback={1} step={0.05} disabled={disabled} onCommit={(n) => setp(['layout', 'scale'], n, 'scale')} />
						<NumField label="Opacity" value={L.opacity} fallback={1} step={0.05} disabled={disabled} onCommit={(n) => setp(['layout', 'opacity'], Math.min(1, Math.max(0, n)), 'opacity')} />
					</div>
				</>
			)}

			<h4>{TYPE_TITLES[item.type] ?? item.type[0].toUpperCase() + item.type.slice(1)}</h4>
			{item.type === 'text' && (
				<>
					<TextField label="Text" multiline value={str('text')} disabled={disabled} onCommit={(s) => setp(['props', 'text'], s, 'text')} />
					<label className="field wide">
						<span>Font (Google Font name or system font)</span>
						<input
							list="fonts"
							defaultValue={str('fontFamily') ?? ''}
							key={str('fontFamily') ?? ''}
							disabled={disabled}
							onBlur={(e) => e.target.value !== (str('fontFamily') ?? '') && setp(['props', 'fontFamily'], e.target.value, 'font')}
						/>
						<datalist id="fonts">{GENERIC_FONTS.map((f) => <option key={f} value={f} />)}</datalist>
					</label>
					<div className="grid2">
						<NumField label="Size" value={num('fontSize')} fallback={64} disabled={disabled} onCommit={(n) => setp(['props', 'fontSize'], Math.max(1, n), 'font size')} />
						<NumField label="Weight" value={num('fontWeight')} fallback={400} step={100} disabled={disabled} onCommit={(n) => setp(['props', 'fontWeight'], n, 'font weight')} />
						<NumField label="Line height" value={num('lineHeight')} fallback={1.2} step={0.05} disabled={disabled} onCommit={(n) => setp(['props', 'lineHeight'], n, 'line height')} />
						<NumField label="Letter spacing" value={num('letterSpacing')} fallback={0} step={0.5} disabled={disabled} onCommit={(n) => setp(['props', 'letterSpacing'], n, 'letter spacing')} />
						<SelectField label="Align" value={str('align') ?? 'left'} options={['left', 'center', 'right']} disabled={disabled} onCommit={(s) => setp(['props', 'align'], s, 'alignment')} />
					</div>
					<ColorField label="Color" value={str('color') ?? '#ffffff'} disabled={disabled} onCommit={(s) => setp(['props', 'color'], s, 'color')} />
					<RevealEditor item={item} reveal={p.reveal as TextReveal | undefined} disabled={disabled} edit={edit} />
				</>
			)}
			{item.type === 'shape' && (
				<>
					<div className="grid2">
						<SelectField label="Shape" value={str('shape') ?? 'rect'} options={['rect', 'circle']} disabled={disabled} onCommit={(s) => setp(['props', 'shape'], s, 'shape')} />
						<NumField label="Corner radius" value={num('radius')} fallback={0} disabled={disabled} onCommit={(n) => setp(['props', 'radius'], Math.max(0, n), 'radius')} />
						<NumField label="Stroke width" value={num('strokeWidth')} fallback={0} disabled={disabled} onCommit={(n) => setp(['props', 'strokeWidth'], Math.max(0, n), 'stroke width')} />
					</div>
					<ColorField label="Fill" value={str('fill')} disabled={disabled} onCommit={(s) => setp(['props', 'fill'], s, 'fill')} />
					<ColorField label="Stroke" value={str('stroke')} disabled={disabled} onCommit={(s) => setp(['props', 'stroke'], s, 'stroke')} />
				</>
			)}
			{(item.type === 'image' || item.type === 'video' || item.type === 'audio') && (
				<>
					<label className="field wide">
						<span>Source</span>
						<select value={str('src') ?? ''} disabled={disabled} onChange={(e) => setp(['props', 'src'], e.target.value, 'source')}>
							{!assets.some((a) => `asset:${a.name}` === str('src')) && <option value={str('src') ?? ''}>{str('src') ?? '(none)'}</option>}
							{assets.filter((a) => a.name).map((a) => (
								<option key={a.name} value={`asset:${a.name}`}>{a.name}</option>
							))}
						</select>
					</label>
					<TextField label="Source (asset:name or URL)" value={str('src')} disabled={disabled} onCommit={(s) => setp(['props', 'src'], s, 'source')} />
					{srcKind !== 'audio' && (
						<SelectField label="Fit" value={str('fit') ?? 'cover'} options={['cover', 'contain', 'fill']} disabled={disabled} onCommit={(s) => setp(['props', 'fit'], s, 'fit')} />
					)}
					{srcKind !== 'image' && (
						<div className="grid2">
							<NumField label="Volume (0-1)" value={num('volume')} fallback={1} step={0.1} disabled={disabled} onCommit={(n) => setp(['props', 'volume'], Math.min(1, Math.max(0, n)), 'volume')} />
							<NumField label="Trim start (frames)" value={num('startFrom')} fallback={0} disabled={disabled} onCommit={(n) => setp(['props', 'startFrom'], Math.max(0, Math.round(n)), 'trim')} />
							{item.type === 'video' && (
								<NumField label="Playback rate" value={num('playbackRate')} fallback={1} step={0.25} disabled={disabled} onCommit={(n) => setp(['props', 'playbackRate'], n > 0 ? n : 1, 'playback rate')} />
							)}
						</div>
					)}
				</>
			)}
			{item.type === 'html' && <HtmlEditor item={item} props={item.props as HtmlProps} disabled={disabled} edit={edit} />}
			{item.type === 'code' && <CodeEditor item={item} props={item.props as CodeProps} disabled={disabled} edit={edit} />}
			{item.type === 'three' && (
				<ThreeEditor
					item={item}
					props={item.props as ThreeProps}
					disabled={disabled}
					edit={edit}
					sel={sel}
					onSel={onSel}
					assetNames={assets.filter((a) => /\.(glb|gltf)$/i.test(a.name)).map((a) => a.name)}
				/>
			)}

			{item.type !== 'audio' && (
				<>
					<h4>Animations</h4>
					<div className="muted small-text">
						Keyframe frames are relative to the item start. Animated values override the layout. Select an item to see its lanes in the timeline: drag a diamond to retime it, double-click a lane to add a keyframe.
					</div>
					<AnimationsSection
						item={item}
						base={['items', item.id, 'animations']}
						anims={(item.animations ?? {}) as Record<string, AnimLike>}
						properties={ANIMATION_PROPERTIES}
						laneIdOf={(aid) => `a:${aid}`}
						labelOf={(_aid, a) => `${a.property} of ${label}`}
						makeDefault={defaultAnim}
						sel={sel}
						onSel={onSel}
						disabled={disabled}
						edit={edit}
					/>
				</>
			)}
			{item.type === 'three' && (
				<div className="muted small-text">Animations of 3D objects are edited inside each object above and appear as lanes in the timeline too.</div>
			)}
		</div>
	);
};

// ---- composition settings --------------------------------------------------------------

export const SettingsPanel: React.FC<{doc: CompositionDoc; disabled: boolean; edit: Edit}> = ({doc, disabled, edit}) => {
	const setd = (key: string, value: unknown, what: string) => edit([{op: 'set', path: [key], value}], `Set composition ${what}`);
	return (
		<div className="props">
			<TextField label="Title" value={doc.title} disabled={disabled} onCommit={(s) => setd('title', s, 'title')} />
			<div className="grid2">
				<NumField label="Width" value={doc.width} disabled={disabled} onCommit={(n) => setd('width', Math.max(1, Math.round(n)), 'width')} />
				<NumField label="Height" value={doc.height} disabled={disabled} onCommit={(n) => setd('height', Math.max(1, Math.round(n)), 'height')} />
				<NumField label="FPS" value={doc.fps} disabled={disabled} onCommit={(n) => setd('fps', Math.max(1, Math.round(n)), 'fps')} />
				<NumField label="Duration (frames)" value={doc.durationInFrames} disabled={disabled} onCommit={(n) => setd('durationInFrames', Math.max(1, Math.round(n)), 'duration')} />
			</div>
			<div className="muted small-text">= {(doc.durationInFrames / Math.max(1, doc.fps)).toFixed(2)} seconds</div>
			<ColorField label="Background" value={doc.background} disabled={disabled} onCommit={(s) => setd('background', s, 'background')} />
			<div className="row">
				{[['1920x1080', 1920, 1080], ['1080x1920', 1080, 1920], ['1080x1080', 1080, 1080]].map(([l, w, h]) => (
					<button key={l as string} className="small" disabled={disabled} onClick={() => edit([{op: 'set', path: ['width'], value: w}, {op: 'set', path: ['height'], value: h}], `Set composition size ${l}`)}>
						{l}
					</button>
				))}
			</div>
		</div>
	);
};

// ---- comments ---------------------------------------------------------------------------

export const CommentsPanel: React.FC<{
	comments: Comment[];
	doc: CompositionDoc;
	frame: number;
	selectedId: string | null;
	onAdd: (text: string, itemId?: string, frame?: number) => Promise<void>;
	onReply: (id: string, text: string) => Promise<void>;
	onResolve: (id: string) => Promise<void>;
	onJump: (c: Comment) => void;
	onError: (m: string) => void;
}> = ({comments, doc, frame, selectedId, onAdd, onReply, onResolve, onJump, onError}) => {
	const [text, setText] = useState('');
	const [pin, setPin] = useState(true);
	const [showResolved, setShowResolved] = useState(false);
	const [replying, setReplying] = useState<string | null>(null);
	const [reply, setReply] = useState('');
	const guard = (p: Promise<void>) => p.catch((e: Error) => onError(e.message));
	const list = comments.filter((c) => showResolved || !c.resolved);
	return (
		<div className="comments">
			<div className="pad">
				<textarea rows={2} placeholder="Write a comment" value={text} onChange={(e) => setText(e.target.value)} />
				<label className="check">
					<input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} /> Pin to frame {frame}
					{selectedId && doc.items[selectedId] ? ` and ${doc.items[selectedId].name || selectedId}` : ''}
				</label>
				<button
					className="primary"
					disabled={!text.trim()}
					onClick={() => {
						const t = text.trim();
						setText('');
						guard(onAdd(t, pin && selectedId ? selectedId : undefined, pin ? frame : undefined));
					}}
				>
					Comment
				</button>
			</div>
			<label className="check pad">
				<input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved
			</label>
			{list.length === 0 && <div className="muted pad">No comments.</div>}
			{list.map((c) => (
				<div key={c.id} className={'comment' + (c.resolved ? ' resolved' : '')}>
					<div className="row between">
						<strong>{c.author}</strong>
						<span className="muted small-text">{new Date(c.createdAt).toLocaleString()}</span>
					</div>
					{(c.frame !== undefined || c.itemId) && (
						<button className="pin small" onClick={() => onJump(c)} title="Jump to this frame">
							{c.frame !== undefined ? `Frame ${c.frame} (${fmtFrames(c.frame, doc.fps)})` : 'Item'}
							{c.itemId ? ` - ${doc.items[c.itemId]?.name || c.itemId}` : ''}
						</button>
					)}
					<div className="text">{c.text}</div>
					{(c.replies ?? []).map((r, i) => (
						<div key={i} className="reply">
							<strong>{r.author}</strong> {r.text}
						</div>
					))}
					<div className="row">
						<button className="small" onClick={() => setReplying(replying === c.id ? null : c.id)}>Reply</button>
						{!c.resolved && <button className="small" onClick={() => guard(onResolve(c.id))}>Resolve</button>}
					</div>
					{replying === c.id && (
						<div className="row">
							<input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply" onKeyDown={(e) => {
								if (e.key === 'Enter' && reply.trim()) {
									const t = reply.trim();
									setReply('');
									setReplying(null);
									guard(onReply(c.id, t));
								}
							}} />
						</div>
					)}
				</div>
			))}
		</div>
	);
};

// ---- history ------------------------------------------------------------------------------

export const HistoryPanel: React.FC<{
	slug: string;
	rev: number;
	previewCommit: string | null;
	onPreview: (doc: CompositionDoc | null, commit: string | null) => void;
	onError: (m: string) => void;
}> = ({slug, rev, previewCommit, onPreview, onError}) => {
	const [entries, setEntries] = useState<HistoryEntry[]>([]);
	const [loading, setLoading] = useState(false);
	const base = `/api/c/${encodeURIComponent(slug)}`;
	useEffect(() => {
		setLoading(true);
		api<HistoryEntry[]>(`${base}/history`)
			.then((h) => setEntries(Array.isArray(h) ? h : []))
			.catch((e: Error) => onError(e.message))
			.finally(() => setLoading(false));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [base, rev]);
	const preview = async (e: HistoryEntry) => {
		try {
			const r = await api<CompositionDoc | {doc: CompositionDoc}>(`${base}/history/${encodeURIComponent(e.commit)}`);
			const doc = r && typeof r === 'object' && 'doc' in r && (r as {doc: unknown}).doc ? (r as {doc: CompositionDoc}).doc : (r as CompositionDoc);
			onPreview(doc, e.commit);
		} catch (err) {
			onError((err as Error).message);
		}
	};
	const restore = async (e: HistoryEntry) => {
		if (!window.confirm(`Restore the version "${e.message}"? The current state stays in history.`)) return;
		try {
			await api(`${base}/restore`, {json: {commit: e.commit}});
			onPreview(null, null);
		} catch (err) {
			onError((err as Error).message);
		}
	};
	return (
		<div className="history">
			{loading && entries.length === 0 && <div className="muted pad">Loading...</div>}
			{entries.map((e) => (
				<div key={e.commit} className={'hist' + (previewCommit === e.commit ? ' active' : '')}>
					<div className="row between">
						<strong>{e.author}</strong>
						<span className="muted small-text">{new Date(e.date).toLocaleString()}</span>
					</div>
					<div>{e.message}</div>
					<div className="row">
						<button className="small" onClick={() => preview(e)}>Preview</button>
						<button className="small" onClick={() => restore(e)}>Restore</button>
					</div>
				</div>
			))}
		</div>
	);
};

// ---- renders -----------------------------------------------------------------------------------

const lufs = (n: number | undefined) => (typeof n === 'number' ? n.toFixed(1) : '?');

const LoudnessLine: React.FC<{job: RenderJobInfo}> = ({job}) => {
	const l = job.loudness;
	if (!l) return job.normalize === false ? <div className="muted small-text">Loudness normalization was off.</div> : null;
	if (l.applied) {
		return (
			<div className="small-text">
				Loudness: {lufs(l.measured?.I)} LUFS before, {lufs(l.output?.I ?? l.target.I)} LUFS after (target {l.target.I} LUFS
				{typeof l.output?.TP === 'number' ? `, true peak ${lufs(l.output.TP)} dB` : ''}).
			</div>
		);
	}
	return <div className="muted small-text">Not normalized{l.skipped ? `: ${l.skipped}` : ''}.</div>;
};

export const RendersPanel: React.FC<{
	slug: string;
	jobs: RenderJobInfo[];
	normalize: boolean;
	onNormalize: (b: boolean) => void;
	onStart: () => void;
	canRender: boolean;
}> = ({slug, jobs, normalize, onNormalize, onStart, canRender}) => (
	<div className="renders pad">
		<button className="primary" disabled={!canRender} onClick={onStart}>Render MP4</button>
		<label className="check">
			<input type="checkbox" checked={normalize} onChange={(e) => onNormalize(e.target.checked)} /> Normalize loudness to -14 LUFS
		</label>
		{!canRender && <div className="muted small-text">Rendering needs the cloud copy. Use Save to cloud first.</div>}
		{jobs.length === 0 && <div className="muted">No renders yet.</div>}
		{jobs.map((j) => (
			<div key={j.id} className="job">
				<div className="row between">
					<strong>{j.status === 'rendering' && j.phase === 'normalizing' ? 'normalizing audio' : j.status}</strong>
					<span className="muted small-text">{j.requestedBy} - {new Date(j.createdAt).toLocaleTimeString()}</span>
				</div>
				{(j.status === 'queued' || j.status === 'rendering') && (
					<div className="progress"><div style={{width: `${Math.round(Math.max(0, Math.min(1, j.progress)) * 100)}%`}} /></div>
				)}
				{j.status === 'failed' && <div className="err">{j.error ?? 'Render failed'}</div>}
				{j.status === 'done' && (
					<>
						{j.file && (
							<a href={`/c/${encodeURIComponent(slug)}/renders/${encodeURIComponent(j.file)}`} download>
								Download {j.file}
							</a>
						)}
						<LoudnessLine job={j} />
					</>
				)}
			</div>
		))}
	</div>
);

// ---- generate (ComfyUI + Blender bridges) ---------------------------------------------------------

const Dot: React.FC<{on: boolean}> = ({on}) => <span className={'conn ' + (on ? 'on' : 'off')} style={{marginLeft: 0, marginRight: 6, display: 'inline-block'}} />;

export const GeneratePanel: React.FC<{jobs: BridgeJob[]; onError: (m: string) => void}> = ({jobs, onError}) => {
	const [info, setInfo] = useState<BridgesInfo | null>(null);
	const [busy, setBusy] = useState(false);
	const load = useCallback(() => {
		setBusy(true);
		api<BridgesInfo>('/api/bridges')
			.then(setInfo)
			.catch((e: Error) => onError(e.message))
			.finally(() => setBusy(false));
	}, [onError]);
	useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
	return (
		<div className="generate pad">
			<div className="row between">
				<strong>Generate</strong>
				<button className="small" disabled={busy} onClick={load}>{busy ? 'Checking...' : 'Refresh'}</button>
			</div>
			{info && (
				<>
					<h4>ComfyUI</h4>
					<div><Dot on={info.comfy.reachable} />{info.comfy.reachable ? 'Running' : 'Not running'} <span className="muted small-text">{info.comfy.url}</span></div>
					<div className="muted small-text">{info.comfy.message}</div>
					{info.comfy.workflows.map((w) => (
						<div className="subcard" key={w.id}>
							<div className="row between">
								<strong>{w.title}</strong>
								<span className={w.ready ? 'ok small-text' : 'err small-text'}>{w.ready ? 'ready' : 'not ready'}</span>
							</div>
							<div className="muted small-text">{w.kind} from {w.input}. {w.description}</div>
							{!w.ready && w.missing.length > 0 && <div className="err small-text">Missing: {w.missing.join(', ')}</div>}
						</div>
					))}
					<h4>Blender</h4>
					<div><Dot on={info.blender.reachable} />{info.blender.reachable ? 'Connected' : 'Not connected'} <span className="muted small-text">port {info.blender.port}</span></div>
					<div className="muted small-text">{info.blender.message}</div>
				</>
			)}
			{!info && !busy && <div className="muted">Could not read the bridge status.</div>}
			<p className="muted small-text">
				Generation is done by asking your AI: it calls the generate_image and generate_video tools (ComfyUI) or the blender_* tools on this server, and the result
				lands in this composition's assets. There is no generate button here because the server has no web route for it.
			</p>
			<h4>Live jobs</h4>
			{jobs.length === 0 && <div className="muted small-text">No ComfyUI or Blender jobs for this composition yet. They show up here as they run.</div>}
			{jobs.map((j) => (
				<div className="job" key={j.id}>
					<div className="row between">
						<strong>{j.status === 'running' || j.status === 'queued' ? <span className="spinner" /> : null}{j.what}</strong>
						<span className="muted small-text">{j.status}</span>
					</div>
					<div className="muted small-text">{j.bridge} - {j.requestedBy} - {new Date(j.createdAt).toLocaleTimeString()}</div>
					{j.asset && <div className="small-text">Result: {j.asset}</div>}
					{j.error && <div className="err small-text">{j.error}</div>}
				</div>
			))}
		</div>
	);
};

// ---- connect an AI --------------------------------------------------------------------------------

export const ConnectPanel: React.FC = () => {
	const [fill, setFill] = useState(false);
	const [info, setInfo] = useState<ClientVersionInfo | null>(null);
	const [err, setErr] = useState('');
	useEffect(() => {
		api<ClientVersionInfo>('/client-version').then(setInfo).catch((e: Error) => setErr(e.message));
	}, []);
	const stored = getPassword();
	const name = getName() || 'YourName';
	const withName = (line: string) => {
		const l = line.replace('<YourName>', encodeURIComponent(name));
		// The installer asks for the password unless key= is in the address.
		return fill && stored ? l.replace(/(install\.(?:ps1|sh)\?[^"]*)"/, `$1&key=${encodeURIComponent(stored)}"`) : l;
	};
	return (
		<div className="connect pad">
			<p>
				Run one line in a terminal on the computer where your AI runs. It sets up Claude Code, Codex CLI and Gemini CLI for every composition here, as <strong>{name}</strong>.
			</p>
			<label className="check">
				<input type="checkbox" checked={fill} disabled={!stored} onChange={(e) => setFill(e.target.checked)} /> Fill in my password
				{!stored && <span className="muted"> (log in again in this tab to enable)</span>}
			</label>
			<div className="muted small-text">{fill ? 'The password is in the line below: do not share it.' : 'The installer asks for the password (it is not in the line).'}</div>
			{err && <div className="err">{err}</div>}
			{info && (
				<>
					<h4>Windows (PowerShell)</h4>
					<CopyBox text={withName(info.install.windows)} />
					<h4>macOS / Linux</h4>
					<CopyBox text={withName(info.install.unix)} />
					<p className="small-text">
						Running the same line again updates your setup. The AI's instructions always come live from this server, so they need no update on your side.
					</p>
					<p className="muted small-text">Installer {info.installerVersion}, app {info.appVersion}.</p>
				</>
			)}
			<p className="muted small-text">
				claude.ai web connectors need HTTPS, so they cannot use a plain http address. The CLIs and desktop apps can.
			</p>
			<p>
				<a href="/skill.md" target="_blank" rel="noreferrer">/skill.md</a> - instructions your AI can read.{' '}
				<a href="/setup" target="_blank" rel="noreferrer">More setup help</a>
			</p>
		</div>
	);
};
