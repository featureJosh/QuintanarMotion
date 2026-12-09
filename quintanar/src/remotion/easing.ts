// Easing curves for keyframes and reveals. Every curve is a pure function of
// progress, so frames stay deterministic.
import {gsap} from 'gsap';
import {Easing, spring} from 'remotion';
import {parseBezier, parseSteps} from '../shared/doc';
import type {EasingName} from '../shared/types';

type Curve = (t: number) => number;

// Spring presets (react-spring / Motion names), mass 1.
const SPRINGS: Record<string, {stiffness: number; damping: number}> = {
	spring: {stiffness: 100, damping: 10},
	'spring-gentle': {stiffness: 120, damping: 14},
	'spring-wobbly': {stiffness: 180, damping: 12},
	'spring-stiff': {stiffness: 210, damping: 20},
	'spring-slow': {stiffness: 280, damping: 60},
};

const cache = new Map<string, Curve>();

const plainCurve = (name: string): Curve => {
	const hit = cache.get(name);
	if (hit) return hit;
	let fn: Curve;
	switch (name) {
		case 'linear':
			fn = Easing.linear;
			break;
		case 'ease-in':
			fn = Easing.in(Easing.quad);
			break;
		case 'ease-out':
			fn = Easing.out(Easing.quad);
			break;
		case 'back-out':
			fn = Easing.out(Easing.back(1.7));
			break;
		case 'bounce-out':
			fn = Easing.bounce;
			break;
		case 'elastic-out':
			fn = Easing.out(Easing.elastic(1));
			break;
		case 'ease-in-out':
			fn = Easing.inOut(Easing.quad);
			break;
		default: {
			const bz = parseBezier(name);
			const steps = parseSteps(name);
			if (bz) {
				fn = Easing.bezier(bz[0], bz[1], bz[2], bz[3]);
			} else if (steps !== null) {
				fn = (t) => (t >= 1 ? 1 : Math.floor(t * steps) / steps);
			} else {
				// GSAP names: power2.out, expo.inOut, ...
				const g = /^[a-z0-9]+\.(in|out|inOut)$/.test(name) ? gsap.parseEase(name) : null;
				fn = typeof g === 'function' ? (g as Curve) : Easing.inOut(Easing.quad);
			}
		}
	}
	cache.set(name, fn);
	return fn;
};

export const isSpring = (name: string | undefined): boolean => !!name && name in SPRINGS;

// Eased progress for local time `t` frames into a segment of `span` frames.
export const easeAt = (name: EasingName | undefined, t: number, span: number, fps: number): number => {
	if (span <= 0) return 1;
	if (t <= 0) return 0;
	if (t >= span) return 1;
	const n = name ?? 'ease-in-out';
	if (isSpring(n)) {
		return spring({frame: t, fps, durationInFrames: span, config: {...SPRINGS[n], mass: 1}});
	}
	return plainCurve(n)(t / span);
};
