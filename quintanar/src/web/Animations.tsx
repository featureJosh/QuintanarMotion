import React, {useState} from 'react';
import type {EasingName, Item, Keyframe, Op} from '../shared/types';
import type {KfSel} from './anim';
import {EasingField} from './Easing';
import {CheckField, NumField, TextField} from './Fields';
import {genId} from './util';

type Edit = (ops: Op[], message: string) => void;

export type AnimLike = {property: string; keyframes: Keyframe[]; svgPath?: string; autoRotate?: boolean};

const DEFAULT_PATH = 'M 100 100 C 500 100 700 500 1100 500';

const AnimationEditor: React.FC<{
	label: string;
	path: string[];
	anim: AnimLike;
	properties: string[];
	laneId: string;
	sel: KfSel;
	onSel: (s: KfSel) => void;
	disabled: boolean;
	edit: Edit;
}> = ({label, path, anim, properties, laneId, sel, onSel, disabled, edit}) => {
	const kfs = Array.isArray(anim.keyframes) ? anim.keyframes : [];
	const save = (a: AnimLike, msg: string) => edit([{op: 'set', path, value: a}], `${msg} on ${label}`);
	const setKfs = (next: Keyframe[], msg: string) => edit([{op: 'set', path: [...path, 'keyframes'], value: next}], `${msg} on ${label}`);
	const patchKf = (i: number, patch: Partial<Keyframe>, msg: string) =>
		setKfs(kfs.map((x, j) => (j === i ? {...x, ...patch} : x)), msg);
	const selectedHere = sel && sel.laneId === laneId ? sel.index : null;
	return (
		<div className={'anim' + (selectedHere !== null ? ' active' : '')}>
			<div className="row between">
				<label className="field grow">
					<span>Property</span>
					<select
						value={anim.property}
						disabled={disabled}
						onChange={(e) => {
							const p = e.target.value;
							const {svgPath: _s, autoRotate: _a, ...rest} = anim;
							save(
								p === 'path' ? {...rest, property: p, svgPath: anim.svgPath ?? DEFAULT_PATH, keyframes: [{frame: 0, value: 0, easing: 'ease-in-out'}, {frame: 60, value: 1}]} : {...rest, property: p},
								`Animate ${p}`,
							);
						}}
					>
						{!properties.includes(anim.property) && <option value={anim.property}>{anim.property}</option>}
						{properties.map((p) => <option key={p} value={p}>{p}</option>)}
					</select>
				</label>
				<button className="danger small" disabled={disabled} onClick={() => edit([{op: 'delete', path}], `Remove ${anim.property} animation from ${label}`)}>
					Remove
				</button>
			</div>
			{anim.property === 'path' && (
				<>
					<TextField
						label="SVG path (composition pixels; the item's top-left follows it)"
						multiline
						mono
						rows={3}
						value={anim.svgPath}
						disabled={disabled}
						onCommit={(s) => save({...anim, svgPath: s}, 'Change motion path')}
					/>
					<CheckField label="Rotate along the path" value={anim.autoRotate === true} disabled={disabled} onCommit={(b) => save({...anim, autoRotate: b}, 'Change auto-rotate')} />
					<div className="muted small-text">Keyframe values are progress along the path, 0 to 1.</div>
				</>
			)}
			{kfs.map((k, i) => (
				<div
					className={'kf' + (selectedHere === i ? ' selected' : '')}
					key={i}
					onClick={() => onSel({laneId, index: i})}
					onFocus={() => selectedHere !== i && onSel({laneId, index: i})}
				>
					<div className="grid3">
						<NumField label="Frame" value={k.frame} disabled={disabled} onCommit={(n) => patchKf(i, {frame: Math.max(0, Math.round(n))}, 'Move keyframe')} />
						<NumField label="Value" value={k.value} step={0.1} disabled={disabled} onCommit={(n) => patchKf(i, {value: n}, 'Change keyframe value')} />
						<button
							className="small kf-del"
							disabled={disabled || kfs.length <= 1}
							title="Remove keyframe"
							onClick={(e) => {
								e.stopPropagation();
								setKfs(kfs.filter((_, j) => j !== i), 'Remove keyframe');
								onSel({laneId, index: -1});
							}}
						>
							x
						</button>
					</div>
					<EasingField label="Easing to the next keyframe" value={k.easing} disabled={disabled} onCommit={(s: EasingName) => patchKf(i, {easing: s}, 'Change easing')} />
				</div>
			))}
			<button
				className="small"
				disabled={disabled}
				onClick={() => {
					const last = kfs.reduce<Keyframe | undefined>((m, k) => (!m || k.frame >= m.frame ? k : m), undefined);
					setKfs([...kfs, {frame: (last?.frame ?? 0) + 15, value: last?.value ?? 0, easing: 'ease-in-out'}], 'Add keyframe');
				}}
			>
				+ keyframe
			</button>
		</div>
	);
};

// A list of animations (an item's, or one 3D object's) with an "add" row.
export const AnimationsSection: React.FC<{
	item: Item;
	base: string[]; // path of the animations map
	anims: Record<string, AnimLike>;
	properties: string[];
	laneIdOf: (animId: string) => string;
	labelOf: (animId: string, a: AnimLike) => string;
	makeDefault: (property: string) => AnimLike;
	sel: KfSel;
	onSel: (s: KfSel) => void;
	disabled: boolean;
	edit: Edit;
}> = ({item, base, anims, properties, laneIdOf, labelOf, makeDefault, sel, onSel, disabled, edit}) => {
	const [prop, setProp] = useState(properties.includes('opacity') ? 'opacity' : properties[0]);
	return (
		<>
			{Object.entries(anims).map(([id, a]) => (
				<AnimationEditor
					key={id}
					label={labelOf(id, a)}
					path={[...base, id]}
					anim={a}
					properties={properties}
					laneId={laneIdOf(id)}
					sel={sel}
					onSel={onSel}
					disabled={disabled}
					edit={edit}
				/>
			))}
			<div className="row">
				<select value={prop} disabled={disabled} onChange={(e) => setProp(e.target.value)}>
					{properties.map((p) => <option key={p} value={p}>{p}</option>)}
				</select>
				<button
					disabled={disabled}
					onClick={() => {
						const id = genId('anim');
						edit([{op: 'set', path: [...base, id], value: makeDefault(prop)}], `Add ${prop} animation to ${item.name || item.id}`);
						onSel({laneId: laneIdOf(id), index: -1});
					}}
				>
					+ Add animation
				</button>
			</div>
		</>
	);
};
