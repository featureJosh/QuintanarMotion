import React, {useEffect, useState} from 'react';
import {REVEAL_STYLES, THREE_ANIM_PROPERTIES, THREE_LIGHT_KINDS, THREE_OBJECT_KINDS} from '../shared/doc';
import type {
	CodeProps,
	HtmlProps,
	Item,
	Op,
	TextReveal,
	ThreeLight,
	ThreeObject,
	ThreeProps,
	Vec3,
} from '../shared/types';
import {AnimationsSection, type AnimLike} from './Animations';
import type {KfSel} from './anim';
import {EasingField} from './Easing';
import {CheckField, ColorField, NumField, SelectField, TextField, VecField} from './Fields';
import {genId} from './util';

type Edit = (ops: Op[], message: string) => void;

type Ctx = {item: Item; disabled: boolean; edit: Edit};

// ---- text reveal ---------------------------------------------------------------------

export const RevealEditor: React.FC<Ctx & {reveal: TextReveal | undefined}> = ({item, reveal, disabled, edit}) => {
	const label = item.name || item.id;
	const path = ['items', item.id, 'props', 'reveal'];
	const save = (r: TextReveal, what: string) => edit([{op: 'set', path, value: r}], `Set reveal ${what} of ${label}`);
	return (
		<>
			<h4>Text reveal</h4>
			<div className="grid2">
				<SelectField
					label="Reveal by"
					value={reveal?.by ?? 'none'}
					options={['none', 'line', 'word', 'letter']}
					disabled={disabled}
					onCommit={(s) =>
						s === 'none'
							? edit([{op: 'delete', path}], `Remove reveal from ${label}`)
							: save({...(reveal ?? {stagger: 4}), by: s as TextReveal['by'], stagger: reveal?.stagger ?? 4}, 'unit')
					}
				/>
				{reveal && (
					<NumField label="Stagger (frames)" value={reveal.stagger} disabled={disabled} onCommit={(n) => save({...reveal, stagger: Math.max(0, n)}, 'stagger')} />
				)}
			</div>
			{reveal && (
				<>
					<div className="grid2">
						<SelectField label="Style" value={reveal.style ?? 'rise'} options={REVEAL_STYLES} disabled={disabled} onCommit={(s) => save({...reveal, style: s as TextReveal['style']}, 'style')} />
						<NumField label="Duration (frames)" value={reveal.duration} fallback={8} disabled={disabled} onCommit={(n) => save({...reveal, duration: Math.max(0, n)}, 'duration')} />
						<SelectField label="From" value={reveal.from ?? 'start'} options={['start', 'center', 'end', 'random']} disabled={disabled} onCommit={(s) => save({...reveal, from: s as TextReveal['from']}, 'order')} />
					</div>
					<EasingField label="Reveal easing" value={reveal.easing} fallback="power2.out" disabled={disabled} onCommit={(e) => save({...reveal, easing: e}, 'easing')} />
				</>
			)}
		</>
	);
};

// ---- html ------------------------------------------------------------------------------

export const HtmlEditor: React.FC<Ctx & {props: HtmlProps}> = ({item, props, disabled, edit}) => {
	const label = item.name || item.id;
	const setp = (k: string, v: string, what: string) =>
		v === '' && k !== 'html'
			? edit([{op: 'delete', path: ['items', item.id, 'props', k]}], `Clear ${what} of ${label}`)
			: edit([{op: 'set', path: ['items', item.id, 'props', k], value: v}], `Set ${what} of ${label}`);
	return (
		<>
			<TextField label="HTML" multiline mono rows={6} value={props.html} disabled={disabled} onCommit={(s) => setp('html', s, 'HTML')} />
			<TextField label="CSS (@keyframes animations are frame-exact)" multiline mono rows={5} value={props.css} disabled={disabled} onCommit={(s) => setp('css', s, 'CSS')} />
			<TextField
				label="Script (gsap, root, timeline)"
				multiline
				mono
				rows={6}
				value={props.script}
				disabled={disabled}
				hint="Script errors are skipped: the item still draws without the script's effects."
				onCommit={(s) => setp('script', s, 'script')}
			/>
			<ColorField label="Background (empty = transparent)" value={props.background} disabled={disabled} onCommit={(s) => setp('background', s, 'background')} />
		</>
	);
};

// ---- code ------------------------------------------------------------------------------

const LANGUAGES = ['js', 'jsx', 'ts', 'tsx', 'python', 'json', 'css', 'html', 'sql', 'rust', 'go', 'java', 'c', 'cpp', 'csharp', 'bash', 'yaml', 'markdown'];

const formatLines = (lines: number[] | undefined): string => {
	if (!lines || lines.length === 0) return '';
	const s = lines.slice().sort((a, b) => a - b);
	const parts: string[] = [];
	let i = 0;
	while (i < s.length) {
		let j = i;
		while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
		parts.push(j > i ? `${s[i]}-${s[j]}` : String(s[i]));
		i = j + 1;
	}
	return parts.join(',');
};

// "1,3-5" -> [1,3,4,5]; null when the text is not a list of line numbers.
export const parseLines = (text: string): number[] | null => {
	const out = new Set<number>();
	for (const raw of text.split(',')) {
		const t = raw.trim();
		if (!t) continue;
		const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(t);
		if (!m) return null;
		const a = Number(m[1]);
		const b = m[2] ? Number(m[2]) : a;
		if (a < 1 || b < a || b - a > 5000) return null;
		for (let n = a; n <= b; n++) out.add(n);
	}
	return [...out].sort((a, b) => a - b);
};

const HighlightField: React.FC<{value: number[] | undefined; disabled: boolean; onCommit: (v: number[] | null) => void}> = ({value, disabled, onCommit}) => {
	const shown = formatLines(value);
	const [draft, setDraft] = useState(shown);
	const [bad, setBad] = useState(false);
	useEffect(() => {
		setDraft(shown);
		setBad(false);
	}, [shown]);
	const commit = () => {
		const parsed = parseLines(draft);
		if (parsed === null) return setBad(true);
		setBad(false);
		if (formatLines(parsed) !== shown) onCommit(parsed.length ? parsed : null);
	};
	return (
		<label className="field wide">
			<span>Highlight lines (like 1,3-5; empty = no dimming)</span>
			<input
				type="text"
				value={draft}
				disabled={disabled}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
			/>
			{bad && <span className="err">Use line numbers like 1,3-5.</span>}
		</label>
	);
};

export const CodeEditor: React.FC<Ctx & {props: CodeProps}> = ({item, props, disabled, edit}) => {
	const label = item.name || item.id;
	const setp = (k: string, v: unknown, what: string) => edit([{op: 'set', path: ['items', item.id, 'props', k], value: v}], `Set ${what} of ${label}`);
	const del = (k: string, what: string) => edit([{op: 'delete', path: ['items', item.id, 'props', k]}], `Clear ${what} of ${label}`);
	const langs = LANGUAGES.includes(props.language) ? LANGUAGES : [props.language, ...LANGUAGES];
	return (
		<>
			<TextField label="Code" multiline mono rows={8} value={props.code} disabled={disabled} onCommit={(s) => setp('code', s, 'code')} />
			<div className="grid2">
				<SelectField label="Language" value={props.language} options={langs} disabled={disabled} onCommit={(s) => setp('language', s, 'language')} />
				<SelectField label="Theme" value={props.theme ?? 'dark'} options={['dark', 'light']} disabled={disabled} onCommit={(s) => setp('theme', s, 'theme')} />
				<NumField label="Font size" value={props.fontSize} fallback={28} disabled={disabled} onCommit={(n) => setp('fontSize', Math.max(1, n), 'font size')} />
			</div>
			<HighlightField value={props.highlight} disabled={disabled} onCommit={(v) => (v ? setp('highlight', v, 'highlight') : del('highlight', 'highlight'))} />
			<h4>Transition from earlier code</h4>
			<TextField
				label="From (previous code; empty = no transition)"
				multiline
				mono
				rows={5}
				value={props.from}
				disabled={disabled}
				onCommit={(s) => (s === '' ? del('from', 'previous code') : setp('from', s, 'previous code'))}
			/>
			<div className="grid2">
				<NumField label="Start (frames)" value={props.transitionStart} fallback={0} disabled={disabled} onCommit={(n) => setp('transitionStart', Math.max(0, Math.round(n)), 'transition start')} />
				<NumField label="Length (frames)" value={props.transitionFrames} fallback={20} disabled={disabled} onCommit={(n) => setp('transitionFrames', Math.max(1, Math.round(n)), 'transition length')} />
			</div>
		</>
	);
};

// ---- three ------------------------------------------------------------------------------

const defaultObjectAnim = (property: string): AnimLike =>
	property === 'scale'
		? {property, keyframes: [{frame: 0, value: 0.5, easing: 'power2.out'}, {frame: 30, value: 1}]}
		: property.startsWith('rotation')
			? {property, keyframes: [{frame: 0, value: 0, easing: 'linear'}, {frame: 90, value: 360}]}
			: {property, keyframes: [{frame: 0, value: -1, easing: 'power2.out'}, {frame: 30, value: 0}]};

const ThreeObjectEditor: React.FC<
	Ctx & {oid: string; obj: ThreeObject; sel: KfSel; onSel: (s: KfSel) => void; assetNames: string[]}
> = ({item, oid, obj, disabled, edit, sel, onSel, assetNames}) => {
	const label = item.name || item.id;
	const base = ['items', item.id, 'props', 'objects', oid];
	const setf = (k: string, v: unknown, what: string) => edit([{op: 'set', path: [...base, k], value: v}], `Set ${what} of ${oid} in ${label}`);
	const scale = obj.scale;
	return (
		<div className="subcard">
			<div className="row between">
				<strong>{oid}</strong>
				<button className="danger small" disabled={disabled} onClick={() => edit([{op: 'delete', path: base}], `Remove object ${oid} from ${label}`)}>Remove</button>
			</div>
			<div className="grid2">
				<SelectField label="Kind" value={obj.kind} options={[...THREE_OBJECT_KINDS]} disabled={disabled} onCommit={(s) => setf('kind', s, 'kind')} />
				<NumField label="Metalness" value={obj.metalness} fallback={0.1} step={0.05} disabled={disabled} onCommit={(n) => setf('metalness', n, 'metalness')} />
				<NumField label="Roughness" value={obj.roughness} fallback={0.5} step={0.05} disabled={disabled} onCommit={(n) => setf('roughness', n, 'roughness')} />
			</div>
			{obj.kind === 'text' && <TextField label="Text" value={obj.text} disabled={disabled} onCommit={(s) => setf('text', s, 'text')} />}
			{obj.kind === 'model' && (
				<TextField
					label={`Model source (asset:name.glb or URL)${assetNames.length ? ` - uploaded: ${assetNames.join(', ')}` : ''}`}
					value={obj.src}
					disabled={disabled}
					onCommit={(s) => setf('src', s, 'model source')}
				/>
			)}
			<ColorField label="Color" value={obj.color} disabled={disabled} onCommit={(s) => setf('color', s, 'color')} />
			<CheckField label="Wireframe" value={obj.wireframe === true} disabled={disabled} onCommit={(b) => setf('wireframe', b, 'wireframe')} />
			<VecField label="Position" value={obj.position} fallback={[0, 0, 0]} disabled={disabled} onCommit={(v) => setf('position', v, 'position')} />
			<VecField label="Rotation (degrees)" value={obj.rotation} fallback={[0, 0, 0]} step={5} disabled={disabled} onCommit={(v) => setf('rotation', v, 'rotation')} />
			{Array.isArray(scale) ? (
				<>
					<VecField label="Scale" value={scale as Vec3} fallback={[1, 1, 1]} disabled={disabled} onCommit={(v) => setf('scale', v, 'scale')} />
					<button className="small" disabled={disabled} onClick={() => setf('scale', scale[0] ?? 1, 'scale')}>Use one scale number</button>
				</>
			) : (
				<div className="row">
					<NumField label="Scale" value={scale} fallback={1} step={0.1} disabled={disabled} onCommit={(n) => setf('scale', n, 'scale')} />
					<button className="small" disabled={disabled} onClick={() => setf('scale', [scale ?? 1, scale ?? 1, scale ?? 1], 'scale')}>x y z</button>
				</div>
			)}
			<div className="muted small-text">Animations of {oid}</div>
			<AnimationsSection
				item={item}
				base={[...base, 'animations']}
				anims={(obj.animations ?? {}) as Record<string, AnimLike>}
				properties={THREE_ANIM_PROPERTIES}
				laneIdOf={(aid) => `o:${oid}:${aid}`}
				labelOf={(aid, a) => `${oid} ${a.property}`}
				makeDefault={defaultObjectAnim}
				sel={sel}
				onSel={onSel}
				disabled={disabled}
				edit={edit}
			/>
		</div>
	);
};

export const ThreeEditor: React.FC<Ctx & {props: ThreeProps; sel: KfSel; onSel: (s: KfSel) => void; assetNames: string[]}> = ({item, props, disabled, edit, sel, onSel, assetNames}) => {
	const label = item.name || item.id;
	const base = ['items', item.id, 'props'];
	const cam = props.camera ?? {position: [0, 0, 5] as Vec3};
	const setCam = (patch: Record<string, unknown>, what: string) =>
		edit([{op: 'set', path: [...base, 'camera'], value: {...cam, ...patch}}], `Set camera ${what} of ${label}`);
	const lights = props.lights ?? {};
	const objects = props.objects ?? {};
	const [newLight, setNewLight] = useState<string>('point');
	const [newObj, setNewObj] = useState<string>('box');
	return (
		<>
			<h4>Camera</h4>
			<VecField label="Position" value={cam.position} fallback={[0, 0, 5]} disabled={disabled} onCommit={(v) => setCam({position: v}, 'position')} />
			<VecField label="Look at" value={cam.lookAt} fallback={[0, 0, 0]} disabled={disabled} onCommit={(v) => setCam({lookAt: v}, 'target')} />
			<div className="grid2">
				<NumField label="Field of view" value={cam.fov} fallback={50} disabled={disabled} onCommit={(n) => setCam({fov: Math.min(179, Math.max(1, n))}, 'field of view')} />
			</div>
			<ColorField
				label="Background (empty = transparent)"
				value={props.background}
				disabled={disabled}
				onCommit={(s) =>
					s === ''
						? edit([{op: 'delete', path: [...base, 'background']}], `Clear background of ${label}`)
						: edit([{op: 'set', path: [...base, 'background'], value: s}], `Set background of ${label}`)
				}
			/>

			<h4>Lights</h4>
			{props.lights === undefined && <div className="muted small-text">No lights listed: a soft ambient light and one directional light are used. Add one to take over.</div>}
			{Object.entries(lights).map(([lid, l]: [string, ThreeLight]) => {
				const lp = [...base, 'lights', lid];
				const setl = (k: string, v: unknown, what: string) => edit([{op: 'set', path: [...lp, k], value: v}], `Set ${what} of light ${lid} in ${label}`);
				return (
					<div className="subcard" key={lid}>
						<div className="row between">
							<strong>{lid}</strong>
							<button className="danger small" disabled={disabled} onClick={() => edit([{op: 'delete', path: lp}], `Remove light ${lid} from ${label}`)}>Remove</button>
						</div>
						<div className="grid2">
							<SelectField label="Kind" value={l.kind} options={[...THREE_LIGHT_KINDS]} disabled={disabled} onCommit={(s) => setl('kind', s, 'kind')} />
							<NumField label="Intensity" value={l.intensity} fallback={l.kind === 'ambient' ? 0.5 : 1.5} step={0.1} disabled={disabled} onCommit={(n) => setl('intensity', n, 'intensity')} />
						</div>
						<ColorField label="Color" value={l.color} disabled={disabled} onCommit={(s) => setl('color', s, 'color')} />
						{l.kind !== 'ambient' && <VecField label="Position" value={l.position} fallback={[5, 5, 5]} disabled={disabled} onCommit={(v) => setl('position', v, 'position')} />}
					</div>
				);
			})}
			<div className="row">
				<select value={newLight} disabled={disabled} onChange={(e) => setNewLight(e.target.value)}>
					{THREE_LIGHT_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
				</select>
				<button
					disabled={disabled}
					onClick={() => {
						const lid = genId('light');
						const value: ThreeLight = newLight === 'ambient' ? {kind: 'ambient', intensity: 0.5} : {kind: newLight as ThreeLight['kind'], intensity: 1.5, position: [3, 4, 5]};
						edit([{op: 'set', path: [...base, 'lights', lid], value}], `Add ${newLight} light to ${label}`);
					}}
				>
					+ Add light
				</button>
			</div>

			<h4>Objects</h4>
			{Object.entries(objects).map(([oid, o]) => (
				<ThreeObjectEditor key={oid} item={item} oid={oid} obj={o} disabled={disabled} edit={edit} sel={sel} onSel={onSel} assetNames={assetNames} />
			))}
			<div className="row">
				<select value={newObj} disabled={disabled} onChange={(e) => setNewObj(e.target.value)}>
					{THREE_OBJECT_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
				</select>
				<button
					disabled={disabled}
					onClick={() => {
						const oid = genId(newObj);
						const value: ThreeObject =
							newObj === 'text'
								? {kind: 'text', text: 'Hello', color: '#ffffff'}
								: newObj === 'model'
									? {kind: 'model', src: assetNames[0] ? `asset:${assetNames[0]}` : 'asset:model.glb'}
									: {kind: newObj as ThreeObject['kind'], color: '#4f8cff'};
						edit([{op: 'set', path: [...base, 'objects', oid], value}], `Add ${newObj} to ${label}`);
					}}
				>
					+ Add object
				</button>
			</div>
		</>
	);
};
