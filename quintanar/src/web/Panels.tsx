import React, {useEffect, useState} from 'react';
import type {
	Animation,
	AnimatableProperty,
	Comment,
	CompositionDoc,
	EasingName,
	HistoryEntry,
	Item,
	Op,
	RenderJob,
} from '../shared/types';
import {ColorField, CopyBox, NumField, SelectField, TextField} from './Fields';
import {api, fmtFrames, genId, getName, getPassword} from './util';
import type {AssetInfo} from './store';

type Edit = (ops: Op[], message: string) => void;

const EASINGS: EasingName[] = [
	'linear',
	'ease-in',
	'ease-out',
	'ease-in-out',
	'back-out',
	'bounce-out',
	'elastic-out',
	'spring',
];
const PROPS: AnimatableProperty[] = ['x', 'y', 'scale', 'rotation', 'opacity', 'blur'];
const GENERIC_FONTS = ['Inter', 'Roboto', 'Poppins', 'Montserrat', 'Open Sans', 'Lato', 'Oswald', 'Playfair Display', 'Bebas Neue', 'Arial', 'Georgia', 'Courier New'];

// ---- properties -----------------------------------------------------------------

const AnimationEditor: React.FC<{
	item: Item;
	animId: string;
	anim: Animation;
	disabled: boolean;
	edit: Edit;
}> = ({item, animId, anim, disabled, edit}) => {
	const path = ['items', item.id, 'animations', animId];
	const label = item.name || item.id;
	const save = (a: Animation, msg: string) => edit([{op: 'set', path, value: a}], `${msg} on ${label}`);
	const kfs = Array.isArray(anim.keyframes) ? anim.keyframes : [];
	return (
		<div className="anim">
			<div className="row between">
				<SelectField
					label="Property"
					value={anim.property}
					options={PROPS}
					disabled={disabled}
					onCommit={(p) => save({...anim, property: p as AnimatableProperty}, `Animate ${p}`)}
				/>
				<button
					className="danger small"
					disabled={disabled}
					onClick={() => edit([{op: 'delete', path}], `Remove ${anim.property} animation from ${label}`)}
				>
					Remove
				</button>
			</div>
			{kfs.map((k, i) => (
				<div className="kf" key={i}>
					<NumField
						label="Frame"
						value={k.frame}
						disabled={disabled}
						onCommit={(n) => save({...anim, keyframes: kfs.map((x, j) => (j === i ? {...x, frame: Math.max(0, Math.round(n))} : x))}, 'Move keyframe')}
					/>
					<NumField
						label="Value"
						value={k.value}
						step={0.1}
						disabled={disabled}
						onCommit={(n) => save({...anim, keyframes: kfs.map((x, j) => (j === i ? {...x, value: n} : x))}, 'Change keyframe value')}
					/>
					<SelectField
						label="Easing"
						value={k.easing ?? 'ease-in-out'}
						options={EASINGS}
						disabled={disabled}
						onCommit={(s) => save({...anim, keyframes: kfs.map((x, j) => (j === i ? {...x, easing: s as EasingName} : x))}, 'Change easing')}
					/>
					<button
						className="small"
						disabled={disabled || kfs.length <= 1}
						title="Remove keyframe"
						onClick={() => save({...anim, keyframes: kfs.filter((_, j) => j !== i)}, 'Remove keyframe')}
					>
						x
					</button>
				</div>
			))}
			<button
				className="small"
				disabled={disabled}
				onClick={() => {
					const last = kfs[kfs.length - 1];
					save({...anim, keyframes: [...kfs, {frame: (last?.frame ?? 0) + 15, value: last?.value ?? 0, easing: 'ease-in-out'}]}, 'Add keyframe');
				}}
			>
				+ keyframe
			</button>
		</div>
	);
};

export const PropertiesPanel: React.FC<{
	item: Item | null;
	doc: CompositionDoc;
	frame: number;
	assets: AssetInfo[];
	disabled: boolean;
	edit: Edit;
	onDelete: () => void;
}> = ({item, doc, assets, disabled, edit, onDelete}) => {
	if (!item) return <div className="muted pad">Select an item in the timeline or add one with the Add buttons.</div>;
	const label = item.name || item.id;
	const setp = (path: string[], value: unknown, what: string) =>
		edit([{op: 'set', path: ['items', item.id, ...path], value}], `Set ${what} of ${label}`);
	const idx = doc.order.indexOf(item.id);
	const anims = item.animations ?? {};
	const p = item.props as Record<string, unknown>;
	const L = item.layout;
	const num = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : undefined);
	const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : undefined);
	const srcKind = item.type === 'image' ? 'image' : item.type === 'video' ? 'video' : 'audio';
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

			<h4>{item.type[0].toUpperCase() + item.type.slice(1)}</h4>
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
					<div className="grid2">
						<SelectField
							label="Reveal"
							value={(p.reveal as {by?: string} | undefined)?.by ?? 'none'}
							options={['none', 'word', 'letter']}
							disabled={disabled}
							onCommit={(s) =>
								s === 'none'
									? edit([{op: 'delete', path: ['items', item.id, 'props', 'reveal']}], `Remove reveal from ${label}`)
									: setp(['props', 'reveal'], {by: s, stagger: (p.reveal as {stagger?: number} | undefined)?.stagger ?? 4}, 'reveal')
							}
						/>
						{p.reveal ? (
							<NumField label="Stagger (frames)" value={(p.reveal as {stagger: number}).stagger} disabled={disabled} onCommit={(n) => setp(['props', 'reveal'], {by: (p.reveal as {by: string}).by, stagger: Math.max(0, n)}, 'reveal stagger')} />
						) : null}
					</div>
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

			{item.type !== 'audio' && (
				<>
					<h4>Animations</h4>
					<div className="muted small-text">Keyframe frames are relative to the item start. Animated values override the layout.</div>
					{Object.entries(anims).map(([id, a]) => (
						<AnimationEditor key={id} item={item} animId={id} anim={a} disabled={disabled} edit={edit} />
					))}
					<button
						disabled={disabled}
						onClick={() => {
							const prop: AnimatableProperty = 'opacity';
							const v = L.opacity ?? 1;
							const a: Animation = {property: prop, keyframes: [{frame: 0, value: 0, easing: 'ease-out'}, {frame: 20, value: v}]};
							edit([{op: 'set', path: ['items', item.id, 'animations', genId('anim')], value: a}], `Add animation to ${label}`);
						}}
					>
						+ Add animation
					</button>
				</>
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

export const RendersPanel: React.FC<{slug: string; jobs: RenderJob[]; onStart: () => void; canRender: boolean}> = ({slug, jobs, onStart, canRender}) => (
	<div className="renders pad">
		<button className="primary" disabled={!canRender} onClick={onStart}>Render MP4</button>
		{!canRender && <div className="muted small-text">Rendering needs the cloud copy. Use Save to cloud first.</div>}
		{jobs.length === 0 && <div className="muted">No renders yet.</div>}
		{jobs.map((j) => (
			<div key={j.id} className="job">
				<div className="row between">
					<strong>{j.status}</strong>
					<span className="muted small-text">{j.requestedBy} - {new Date(j.createdAt).toLocaleTimeString()}</span>
				</div>
				{(j.status === 'queued' || j.status === 'rendering') && (
					<div className="progress"><div style={{width: `${Math.round(Math.max(0, Math.min(1, j.progress)) * 100)}%`}} /></div>
				)}
				{j.status === 'failed' && <div className="err">{j.error ?? 'Render failed'}</div>}
				{j.status === 'done' && j.file && (
					<a href={`/c/${encodeURIComponent(slug)}/renders/${encodeURIComponent(j.file)}`} download>
						Download {j.file}
					</a>
				)}
			</div>
		))}
	</div>
);

// ---- connect an AI --------------------------------------------------------------------------------

export const ConnectPanel: React.FC<{slug: string}> = ({slug}) => {
	const [fill, setFill] = useState(false);
	const stored = getPassword();
	const name = getName() || 'YourName';
	const pw = fill && stored ? stored : '<password>';
	const origin = `${window.location.protocol}//${window.location.host}`;
	const url = `${origin}/${slug}/mcp?user=${encodeURIComponent(name)}`;
	const claude = `claude mcp add --transport http quintanar-${slug} "${url}" --header "Authorization: Bearer ${pw}"`;
	const codex = `codex mcp add quintanar-${slug} --url "${url}&key=${pw}"`;
	const gemini = `gemini mcp add --transport http quintanar-${slug} "${url}" -H "Authorization: Bearer ${pw}"`;
	return (
		<div className="connect pad">
			<p>Run one of these in a terminal on the computer where your AI runs. It can then read and edit this composition as <strong>{name}</strong>.</p>
			<label className="check">
				<input type="checkbox" checked={fill} disabled={!stored} onChange={(e) => setFill(e.target.checked)} /> Fill in my password
				{!stored && <span className="muted"> (log in again in this tab to enable)</span>}
			</label>
			<h4>Claude Code</h4>
			<CopyBox text={claude} />
			<h4>Codex CLI</h4>
			<CopyBox text={codex} />
			<h4>Gemini CLI</h4>
			<CopyBox text={gemini} />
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
