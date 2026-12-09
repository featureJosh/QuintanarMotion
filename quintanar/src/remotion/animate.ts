// Keyframe evaluation (item animations, 3D object animations, motion paths).
import {getLength, getPointAtLength, getTangentAtLength} from '@remotion/paths';
import {easeAt} from './easing';
import type {AnimatableProperty, Item, Keyframe} from '../shared/types';

const cleanKeyframes = (raw: unknown): Keyframe[] =>
	Array.isArray(raw)
		? (raw as Keyframe[])
				.filter((k) => k && Number.isFinite(k.frame) && Number.isFinite(k.value))
				.sort((a, b) => a.frame - b.frame)
		: [];

// Value of a keyframe list at `frame` (relative to the item start), or null when empty.
export const evalKeyframes = (raw: unknown, frame: number, fps: number): number | null => {
	const kfs = cleanKeyframes(raw);
	if (kfs.length === 0) return null;
	const first = kfs[0];
	const last = kfs[kfs.length - 1];
	if (frame <= first.frame) return first.value;
	if (frame >= last.frame) return last.value;
	for (let i = 0; i < kfs.length - 1; i++) {
		const a = kfs[i];
		const b = kfs[i + 1];
		if (frame >= a.frame && frame < b.frame) {
			const span = b.frame - a.frame;
			if (span <= 0) return b.value;
			return a.value + (b.value - a.value) * easeAt(a.easing, frame - a.frame, span, fps);
		}
	}
	return last.value;
};

const lengths = new Map<string, number>();
const pathLength = (d: string): number | null => {
	const hit = lengths.get(d);
	if (hit !== undefined) return hit;
	try {
		const len = getLength(d);
		if (!Number.isFinite(len)) return null;
		if (lengths.size > 200) lengths.clear();
		lengths.set(d, len);
		return len;
	} catch {
		return null;
	}
};

export type AnimatedValues = Partial<Record<AnimatableProperty, number>> & {pathAngle?: number};

export const animatedValues = (item: Item, frame: number, fps: number): AnimatedValues => {
	const out: AnimatedValues = {};
	const anims = item.animations;
	if (!anims || typeof anims !== 'object') return out;
	for (const key of Object.keys(anims)) {
		const a = anims[key];
		if (!a || typeof a.property !== 'string') continue;
		const v = evalKeyframes(a.keyframes, frame, fps);
		if (v === null) continue;
		if (a.property === 'path') {
			if (typeof a.svgPath !== 'string') continue;
			const len = pathLength(a.svgPath);
			if (len === null) continue;
			const at = Math.min(len, Math.max(0, v * len));
			try {
				const p = getPointAtLength(a.svgPath, at);
				if (p) {
					out.x = p.x;
					out.y = p.y;
				}
				if (a.autoRotate) {
					const t = getTangentAtLength(a.svgPath, at);
					if (t) out.pathAngle = (Math.atan2(t.y, t.x) * 180) / Math.PI;
				}
			} catch {
				// unusable path: leave the item where it is
			}
			continue;
		}
		out[a.property] = v;
	}
	return out;
};
