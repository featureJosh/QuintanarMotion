import React, {useMemo} from 'react';
import {easeAt} from '../remotion/easing';
import {EASINGS, GSAP_FAMILIES, SPRING_PRESETS, parseBezier, parseSteps} from '../shared/doc';
import type {EasingName} from '../shared/types';
import {NumField} from './Fields';

const BASIC = EASINGS.filter((e) => !e.includes('.') && !e.startsWith('spring'));
const STEPS = '__steps';
const BEZIER = '__bezier';
const DEFAULT_STEPS = 'steps(4)';
const DEFAULT_BEZIER = 'cubic-bezier(0.25,0.1,0.25,1)';

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

// Small SVG plot of an easing: progress over time (springs and elastic overshoot the box).
export const CurvePreview: React.FC<{easing: EasingName; width?: number; height?: number}> = ({easing, width = 84, height = 44}) => {
	const pts = useMemo(() => {
		const out: [number, number][] = [];
		const N = 48;
		for (let i = 0; i <= N; i++) {
			let y = i / N;
			try {
				y = easeAt(easing, (i / N) * 30, 30, 30);
			} catch {
				// unknown easing: draw the diagonal
			}
			out.push([i / N, Number.isFinite(y) ? y : 0]);
		}
		return out;
	}, [easing]);
	const lo = Math.min(0, ...pts.map((p) => p[1]));
	const hi = Math.max(1, ...pts.map((p) => p[1]));
	const pad = 4;
	const sx = (x: number) => pad + x * (width - pad * 2);
	const sy = (y: number) => height - pad - ((y - lo) / (hi - lo || 1)) * (height - pad * 2);
	return (
		<svg className="curve-preview" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Curve of ${easing}`}>
			<line x1={pad} x2={width - pad} y1={sy(0)} y2={sy(0)} className="axis" />
			<line x1={pad} x2={width - pad} y1={sy(1)} y2={sy(1)} className="axis" />
			<polyline fill="none" points={pts.map(([x, y]) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`).join(' ')} />
		</svg>
	);
};

// Grouped easing picker: basic, springs, one group per GSAP family, steps(n), cubic-bezier(a,b,c,d).
export const EasingField: React.FC<{
	label: string;
	value: EasingName | undefined;
	fallback?: EasingName;
	onCommit: (e: EasingName) => void;
	disabled?: boolean;
}> = ({label, value, fallback = 'ease-in-out', onCommit, disabled}) => {
	const v: EasingName = value ?? fallback;
	const steps = parseSteps(v);
	const bz = parseBezier(v);
	const known = EASINGS.includes(v) || steps !== null || bz !== null;
	const selected = steps !== null ? STEPS : bz !== null ? BEZIER : v;
	const commitBezier = (i: number, n: number) => {
		const cur = bz ?? [0.25, 0.1, 0.25, 1];
		const next = cur.map((x, j) => (j === i ? ((i === 0 || i === 2) ? Math.min(1, Math.max(0, n)) : n) : x));
		onCommit(`cubic-bezier(${next.map(fmt).join(',')})` as EasingName);
	};
	return (
		<div className="field wide easing">
			<span>{label}</span>
			<div className="row easing-row">
				<select
					value={selected}
					disabled={disabled}
					onChange={(e) => {
						const s = e.target.value;
						onCommit((s === STEPS ? DEFAULT_STEPS : s === BEZIER ? DEFAULT_BEZIER : s) as EasingName);
					}}
				>
					{!known && <option value={v}>{v}</option>}
					<optgroup label="Basic">
						{BASIC.map((e) => <option key={e} value={e}>{e}</option>)}
					</optgroup>
					<optgroup label="Springs">
						{SPRING_PRESETS.map((e) => <option key={e} value={e}>{e}</option>)}
					</optgroup>
					{GSAP_FAMILIES.map((f) => (
						<optgroup key={f} label={`GSAP ${f}`}>
							{(['in', 'out', 'inOut'] as const).map((d) => <option key={d} value={`${f}.${d}`}>{`${f}.${d}`}</option>)}
						</optgroup>
					))}
					<optgroup label="Custom">
						<option value={STEPS}>steps(n)</option>
						<option value={BEZIER}>cubic-bezier(a,b,c,d)</option>
					</optgroup>
				</select>
				<CurvePreview easing={v} />
			</div>
			{steps !== null && (
				<NumField label="Steps" value={steps} disabled={disabled} onCommit={(n) => onCommit(`steps(${Math.min(9999, Math.max(1, Math.round(n)))})` as EasingName)} />
			)}
			{bz !== null && (
				<div className="grid4">
					{['x1', 'y1', 'x2', 'y2'].map((l, i) => (
						<NumField key={l} label={l} value={bz[i]} step={0.05} disabled={disabled} onCommit={(n) => commitBezier(i, n)} />
					))}
				</div>
			)}
		</div>
	);
};
