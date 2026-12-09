// Pure document logic: create, validate, apply ops, detect and resolve conflicts.
// No I/O. Shared by the server and the web app (local mode).

import {
	DOC_SCHEMA,
	type AnimatableProperty,
	type CompositionDoc,
	type Conflict,
	type DocPath,
	type EasingName,
	type EditRequest,
	type EditResult,
	type GsapEaseFamily,
	type Item,
	type ItemType,
	type Op,
	type PathRevs,
	type RevealStyle,
	type SpringPreset,
	type ThreeAnimProperty,
} from './types';
import {getLength} from '@remotion/paths';

export const ITEM_TYPES: ItemType[] = ['text', 'image', 'video', 'audio', 'shape', 'html', 'three', 'code'];
export const ANIMATABLE: AnimatableProperty[] = ['x', 'y', 'scale', 'rotation', 'opacity', 'blur'];
// Every animation property, including the motion path.
export const ANIMATION_PROPERTIES: (AnimatableProperty | 'path')[] = [...ANIMATABLE, 'path'];
export const GSAP_FAMILIES: GsapEaseFamily[] = ['power1', 'power2', 'power3', 'power4', 'expo', 'circ', 'sine', 'back', 'elastic', 'bounce'];
export const SPRING_PRESETS: SpringPreset[] = ['spring', 'spring-gentle', 'spring-wobbly', 'spring-stiff', 'spring-slow'];
// Every fixed easing name (for pickers). steps(n) and cubic-bezier(a,b,c,d) are parametric extras.
export const EASINGS: EasingName[] = [
	'linear',
	'ease-in',
	'ease-out',
	'ease-in-out',
	'back-out',
	'bounce-out',
	'elastic-out',
	...SPRING_PRESETS,
	...GSAP_FAMILIES.flatMap((f) => (['in', 'out', 'inOut'] as const).map((d) => `${f}.${d}` as EasingName)),
];
export const REVEAL_STYLES: RevealStyle[] = ['fade', 'rise', 'blur', 'scale', 'typewriter', 'mask'];
export const THREE_ANIM_PROPERTIES: ThreeAnimProperty[] = [
	'position.x', 'position.y', 'position.z', 'rotation.x', 'rotation.y', 'rotation.z', 'scale',
];
export const THREE_OBJECT_KINDS = ['box', 'sphere', 'cylinder', 'torus', 'plane', 'text', 'model'] as const;
export const THREE_LIGHT_KINDS = ['ambient', 'directional', 'point', 'spot'] as const;

const NUM_RE = '\\s*-?(?:\\d+\\.?\\d*|\\.\\d+)\\s*';
const BEZIER_RE = new RegExp(`^cubic-bezier\\((${NUM_RE}),(${NUM_RE}),(${NUM_RE}),(${NUM_RE})\\)$`);
const STEPS_RE = /^steps\(\s*([1-9]\d{0,3})\s*\)$/;

// Parses 'cubic-bezier(a,b,c,d)' into numbers, or null. x1/x2 must be in 0..1.
export const parseBezier = (s: string): [number, number, number, number] | null => {
	const m = BEZIER_RE.exec(s);
	if (!m) return null;
	const v = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number];
	if (v.some((x) => !Number.isFinite(x)) || v[0] < 0 || v[0] > 1 || v[2] < 0 || v[2] > 1) return null;
	return v;
};
export const parseSteps = (s: string): number | null => {
	const m = STEPS_RE.exec(s);
	return m ? Number(m[1]) : null;
};
export const isEasingName = (v: unknown): v is EasingName =>
	typeof v === 'string' && (EASINGS.includes(v as EasingName) || parseSteps(v) !== null || parseBezier(v) !== null);
const EASING_HELP =
	"linear, ease-in, ease-out, ease-in-out, back-out, bounce-out, elastic-out, spring[-gentle|-wobbly|-stiff|-slow], " +
	"<power1-4|expo|circ|sine|back|elastic|bounce>.<in|out|inOut>, steps(n) or cubic-bezier(a,b,c,d) with a and c in 0..1";

// The frame an item starts at: marker frame + offset when fromMarker names an existing marker, else item.from.
export const itemStart = (doc: Pick<CompositionDoc, 'markers'>, item: Pick<Item, 'from' | 'fromMarker'>): number => {
	const fm = item.fromMarker;
	if (fm && typeof fm.marker === 'string') {
		const m = doc.markers && Object.prototype.hasOwnProperty.call(doc.markers, fm.marker) ? doc.markers[fm.marker] : undefined;
		if (m && typeof m.frame === 'number' && Number.isFinite(m.frame)) {
			const off = typeof fm.offset === 'number' && Number.isFinite(fm.offset) ? fm.offset : 0;
			return Math.round(m.frame + off);
		}
	}
	return item.from;
};

const EDITABLE_TOP = ['title', 'width', 'height', 'fps', 'durationInFrames', 'background', 'items', 'order', 'markers'];
const UNSAFE_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

// Words that cannot be slugs: server routes and Windows device names.
export const RESERVED_SLUGS = new Set([
	'api', 'c', 'r', 'mcp', 'setup', 'setup.txt', 'skill', 'skill.md', 'health', 'login', 'logout',
	'static', 'assets', 'web', 'index', 'favicon.ico',
	'con', 'nul', 'aux', 'prn',
	'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
	'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

export const slugProblem = (slug: unknown): string | null => {
	if (typeof slug !== 'string' || slug.length === 0) return 'slug is required';
	if (slug.length > 64) return 'slug must be at most 64 characters';
	if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug)) {
		return `slug "${slug}" is invalid: use lowercase a-z, 0-9 and '-', not starting or ending with '-'`;
	}
	if (RESERVED_SLUGS.has(slug)) return `slug "${slug}" is reserved, pick another`;
	return null;
};

export const createEmptyDoc = (opts: {
	slug: string;
	title?: string;
	width?: number;
	height?: number;
	fps?: number;
	durationInFrames?: number;
	background?: string;
}): CompositionDoc => ({
	schema: DOC_SCHEMA,
	slug: opts.slug,
	title: opts.title ?? opts.slug,
	width: opts.width ?? 1920,
	height: opts.height ?? 1080,
	fps: opts.fps ?? 30,
	durationInFrames: opts.durationInFrames ?? 300,
	background: opts.background ?? '#000000',
	items: {},
	order: [],
});

// ---- helpers -------------------------------------------------------------

export const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

export const deepEqual = (a: unknown, b: unknown): boolean => {
	if (a === b) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
	}
	const ao = a as Record<string, unknown>;
	const bo = b as Record<string, unknown>;
	const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
	const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
	return ak.length === bk.length && ak.every((k) => deepEqual(ao[k], bo[k]));
};

export const pathKey = (p: DocPath): string => JSON.stringify(p);
export const pathText = (p: DocPath): string => p.join('.');

const isPrefix = (a: DocPath, b: DocPath) => a.length <= b.length && a.every((s, i) => s === b[i]);
export const pathsOverlap = (a: DocPath, b: DocPath): boolean => isPrefix(a, b) || isPrefix(b, a);

// The path an op touches for conflict purposes. `move` touches nothing.
export const opPath = (op: Op): DocPath | null => {
	switch (op.op) {
		case 'set':
		case 'delete':
			return op.path;
		case 'add':
			return ['items', op.item.id];
		case 'remove':
			return ['items', op.id];
		case 'move':
			return null;
	}
};

export const describeOp = (op: Op): string => {
	switch (op.op) {
		case 'set':
			return `set ${pathText(op.path)}`;
		case 'delete':
			return `delete ${pathText(op.path)}`;
		case 'add':
			return `add item ${op.item.id}`;
		case 'remove':
			return `remove item ${op.id}`;
		case 'move':
			return `move item ${op.id} to ${op.index}`;
	}
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// Value at a path, or undefined when missing.
export const getAt = (doc: unknown, path: DocPath): unknown => {
	let cur: unknown = doc;
	for (const seg of path) {
		if (Array.isArray(cur)) {
			if (!/^\d+$/.test(seg)) return undefined;
			cur = cur[Number(seg)];
		} else if (isObj(cur)) {
			if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
			cur = cur[seg];
		} else {
			return undefined;
		}
	}
	return cur;
};

// ---- op parsing ------------------------------------------------------------

const normPath = (raw: unknown, where: string): DocPath => {
	if (typeof raw === 'string') {
		raw = raw.split('.').filter((s) => s.length > 0);
	}
	if (!Array.isArray(raw)) throw new Error(`${where}: path must be an array of strings like ["items","title1","props","text"]`);
	const path = raw.map((s) => {
		if (typeof s === 'number' && Number.isInteger(s) && s >= 0) return String(s);
		if (typeof s !== 'string' || s.length === 0) throw new Error(`${where}: every path segment must be a non-empty string`);
		return s;
	});
	if (path.length === 0) throw new Error(`${where}: path must not be empty`);
	for (const s of path) {
		if (UNSAFE_SEGMENTS.has(s)) throw new Error(`${where}: path segment "${s}" is not allowed`);
	}
	if (!EDITABLE_TOP.includes(path[0])) {
		throw new Error(
			`${where}: path must start with one of ${EDITABLE_TOP.join(', ')} (schema and slug cannot be changed)`,
		);
	}
	return path;
};

// Turns loosely-shaped input (e.g. from an AI) into a typed Op, or throws a readable error.
export const normalizeOp = (raw: unknown, index = 0): Op => {
	const where = `op #${index + 1}`;
	if (!isObj(raw)) throw new Error(`${where}: must be an object with an "op" field`);
	const kind = raw.op;
	switch (kind) {
		case 'set': {
			if (!('value' in raw) || raw.value === undefined) throw new Error(`${where} (set): "value" is required`);
			return {op: 'set', path: normPath(raw.path, where), value: raw.value};
		}
		case 'delete':
			return {op: 'delete', path: normPath(raw.path, where)};
		case 'add': {
			if (!isObj(raw.item)) throw new Error(`${where} (add): "item" must be an item object`);
			const item = raw.item as Item;
			if (typeof item.id !== 'string' || item.id.length === 0) throw new Error(`${where} (add): item.id is required`);
			if (UNSAFE_SEGMENTS.has(item.id)) throw new Error(`${where} (add): item id "${item.id}" is not allowed`);
			const op: Op = {op: 'add', item};
			if (raw.index !== undefined && raw.index !== null) {
				if (typeof raw.index !== 'number' || !Number.isInteger(raw.index)) throw new Error(`${where} (add): index must be an integer`);
				op.index = raw.index;
			}
			return op;
		}
		case 'remove':
			if (typeof raw.id !== 'string' || raw.id.length === 0) throw new Error(`${where} (remove): "id" is required`);
			return {op: 'remove', id: raw.id};
		case 'move':
			if (typeof raw.id !== 'string' || raw.id.length === 0) throw new Error(`${where} (move): "id" is required`);
			if (typeof raw.index !== 'number' || !Number.isInteger(raw.index)) throw new Error(`${where} (move): "index" must be an integer`);
			return {op: 'move', id: raw.id, index: raw.index};
		default:
			throw new Error(`${where}: unknown op ${JSON.stringify(kind)}; use set, delete, add, remove or move`);
	}
};

// ---- validation ----------------------------------------------------------

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isPosInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0;
const isVec3 = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(isNum);
const optStr = (o: Record<string, unknown>, k: string, at: string, errs: string[]) => {
	if (o[k] !== undefined && typeof o[k] !== 'string') errs.push(`${at}.${k} must be a string`);
};
const optNum = (o: Record<string, unknown>, k: string, at: string, errs: string[]) => {
	if (o[k] !== undefined && !isNum(o[k])) errs.push(`${at}.${k} must be a number`);
};

const validateKeyframes = (kfs: unknown, aat: string, errs: string[]) => {
	if (!Array.isArray(kfs) || kfs.length === 0) {
		errs.push(`${aat}.keyframes must be a non-empty array of {frame, value, easing?}`);
		return;
	}
	kfs.forEach((kf: unknown, i: number) => {
		if (!isObj(kf) || !isNum(kf.frame) || !isNum(kf.value)) {
			errs.push(`${aat}.keyframes.${i} must be {frame: number, value: number, easing?}`);
		} else if (kf.easing !== undefined && !isEasingName(kf.easing)) {
			errs.push(`${aat}.keyframes.${i}.easing ${JSON.stringify(kf.easing)} is unknown; use ${EASING_HELP}`);
		}
	});
};

const validateReveal = (r: unknown, at: string, errs: string[]) => {
	if (!isObj(r) || (r.by !== 'line' && r.by !== 'word' && r.by !== 'letter') || !isNum(r.stagger)) {
		errs.push(`${at} must be {by: 'line'|'word'|'letter', stagger: <frames>, style?, duration?, easing?, from?}`);
		return;
	}
	if (r.style !== undefined && !REVEAL_STYLES.includes(r.style as RevealStyle)) {
		errs.push(`${at}.style must be one of ${REVEAL_STYLES.join(', ')}`);
	}
	if (r.duration !== undefined && !(isNum(r.duration) && (r.duration as number) >= 0)) errs.push(`${at}.duration must be frames >= 0`);
	if (r.easing !== undefined && !isEasingName(r.easing)) errs.push(`${at}.easing is unknown; use ${EASING_HELP}`);
	if (r.from !== undefined && !['start', 'center', 'end', 'random'].includes(r.from as string)) {
		errs.push(`${at}.from must be 'start', 'center', 'end' or 'random'`);
	}
};

export const svgPathProblem = (d: unknown): string | null => {
	if (typeof d !== 'string' || d.trim() === '') return 'must be an SVG path string like "M 0 0 C 100 0 200 100 300 100"';
	try {
		const len = getLength(d);
		if (!Number.isFinite(len)) return 'is not a valid SVG path';
	} catch (e) {
		return `is not a valid SVG path (${(e as Error).message})`;
	}
	return null;
};

const validateThree = (props: Record<string, unknown>, at: string, errs: string[]) => {
	const cam = props.camera;
	if (!isObj(cam) || !isVec3(cam.position)) {
		errs.push(`${at}.camera must be {position: [x,y,z], lookAt?: [x,y,z], fov?}`);
	} else {
		if (cam.lookAt !== undefined && !isVec3(cam.lookAt)) errs.push(`${at}.camera.lookAt must be [x,y,z]`);
		if (cam.fov !== undefined && !(isNum(cam.fov) && (cam.fov as number) > 0 && (cam.fov as number) < 180)) {
			errs.push(`${at}.camera.fov must be degrees between 0 and 180`);
		}
	}
	optStr(props, 'background', at, errs);
	if (props.lights !== undefined) {
		if (!isObj(props.lights)) {
			errs.push(`${at}.lights must be an object keyed by light id`);
		} else {
			for (const [lid, l] of Object.entries(props.lights)) {
				const lat = `${at}.lights.${lid}`;
				if (!isObj(l) || !THREE_LIGHT_KINDS.includes(l.kind as never)) {
					errs.push(`${lat} must be {kind: ${THREE_LIGHT_KINDS.join('|')}, color?, intensity?, position?}`);
					continue;
				}
				optStr(l, 'color', lat, errs);
				optNum(l, 'intensity', lat, errs);
				if (l.position !== undefined && !isVec3(l.position)) errs.push(`${lat}.position must be [x,y,z]`);
			}
		}
	}
	if (!isObj(props.objects)) {
		errs.push(`${at}.objects must be an object keyed by object id`);
		return;
	}
	for (const [oid, o] of Object.entries(props.objects)) {
		const oat = `${at}.objects.${oid}`;
		if (!isObj(o) || !THREE_OBJECT_KINDS.includes(o.kind as never)) {
			errs.push(`${oat} must be an object with kind one of ${THREE_OBJECT_KINDS.join(', ')}`);
			continue;
		}
		if (o.kind === 'model' && (typeof o.src !== 'string' || o.src.length === 0)) {
			errs.push(`${oat}.src is required for kind model: 'asset:<name>.glb' or an http(s) URL to a .glb/.gltf`);
		}
		if (o.kind === 'text' && typeof o.text !== 'string') errs.push(`${oat}.text is required for kind text`);
		optStr(o, 'color', oat, errs);
		optNum(o, 'metalness', oat, errs);
		optNum(o, 'roughness', oat, errs);
		if (o.wireframe !== undefined && typeof o.wireframe !== 'boolean') errs.push(`${oat}.wireframe must be true or false`);
		for (const k of ['position', 'rotation']) {
			if (o[k] !== undefined && !isVec3(o[k])) errs.push(`${oat}.${k} must be [x,y,z]`);
		}
		if (o.scale !== undefined && !isNum(o.scale) && !isVec3(o.scale)) errs.push(`${oat}.scale must be a number or [x,y,z]`);
		if (o.animations !== undefined) {
			if (!isObj(o.animations)) {
				errs.push(`${oat}.animations must be an object keyed by animation id`);
				continue;
			}
			for (const [aid, a] of Object.entries(o.animations)) {
				const aat = `${oat}.animations.${aid}`;
				if (!isObj(a) || !THREE_ANIM_PROPERTIES.includes(a.property as ThreeAnimProperty)) {
					errs.push(`${aat}.property must be one of ${THREE_ANIM_PROPERTIES.join(', ')}`);
					continue;
				}
				validateKeyframes(a.keyframes, aat, errs);
			}
		}
	}
};

const validateItem = (key: string, item: unknown, errs: string[]) => {
	const at = `items.${key}`;
	if (!isObj(item)) {
		errs.push(`${at} must be an object`);
		return;
	}
	if (item.id !== key) errs.push(`${at}.id must equal its key "${key}" (got ${JSON.stringify(item.id)})`);
	if (!ITEM_TYPES.includes(item.type as ItemType)) {
		errs.push(`${at}.type must be one of ${ITEM_TYPES.join(', ')} (got ${JSON.stringify(item.type)})`);
	}
	if (!(typeof item.from === 'number' && Number.isInteger(item.from))) errs.push(`${at}.from must be an integer frame`);
	if (!isPosInt(item.durationInFrames)) errs.push(`${at}.durationInFrames must be a positive integer`);
	if (item.name !== undefined && typeof item.name !== 'string') errs.push(`${at}.name must be a string`);
	if (item.fromMarker !== undefined) {
		const fm = item.fromMarker;
		if (!isObj(fm) || typeof fm.marker !== 'string' || fm.marker.length === 0 || (fm.offset !== undefined && !(typeof fm.offset === 'number' && Number.isInteger(fm.offset)))) {
			errs.push(`${at}.fromMarker must be {marker: <marker id>, offset?: <integer frames>}`);
		}
	}
	const layout = item.layout;
	if (!isObj(layout)) {
		errs.push(`${at}.layout is required: {x, y, width, height} in composition pixels (optional rotation, scale, opacity)`);
	} else {
		for (const k of ['x', 'y', 'width', 'height']) {
			if (!isNum(layout[k])) errs.push(`${at}.layout.${k} must be a number`);
		}
		for (const k of ['rotation', 'scale', 'opacity']) {
			if (layout[k] !== undefined && !isNum(layout[k])) errs.push(`${at}.layout.${k} must be a number`);
		}
	}
	const props = item.props;
	if (!isObj(props)) {
		errs.push(`${at}.props must be an object`);
	} else {
		switch (item.type) {
			case 'text':
				if (typeof props.text !== 'string') errs.push(`${at}.props.text must be a string`);
				if (props.reveal !== undefined) validateReveal(props.reveal, `${at}.props.reveal`, errs);
				break;
			case 'html':
				if (typeof props.html !== 'string') errs.push(`${at}.props.html must be a string of HTML`);
				for (const k of ['css', 'script', 'background']) optStr(props, k, `${at}.props`, errs);
				break;
			case 'three':
				validateThree(props, `${at}.props`, errs);
				break;
			case 'code':
				if (typeof props.code !== 'string') errs.push(`${at}.props.code must be a string`);
				if (typeof props.language !== 'string' || props.language.length === 0) {
					errs.push(`${at}.props.language must be a language name like 'ts', 'js', 'python', 'json', 'css', 'html'`);
				}
				optStr(props, 'from', `${at}.props`, errs);
				for (const k of ['fontSize', 'transitionStart', 'transitionFrames']) optNum(props, k, `${at}.props`, errs);
				if (props.theme !== undefined && props.theme !== 'dark' && props.theme !== 'light') {
					errs.push(`${at}.props.theme must be 'dark' or 'light'`);
				}
				if (props.highlight !== undefined && !(Array.isArray(props.highlight) && props.highlight.every(isPosInt))) {
					errs.push(`${at}.props.highlight must be an array of 1-based line numbers`);
				}
				break;
			case 'image':
			case 'video':
			case 'audio':
				if (typeof props.src !== 'string' || props.src.length === 0) {
					errs.push(`${at}.props.src must be 'asset:<file name>' or an http(s) URL`);
				}
				break;
			case 'shape':
				if (props.shape !== 'rect' && props.shape !== 'circle') errs.push(`${at}.props.shape must be 'rect' or 'circle'`);
				break;
		}
		for (const [k, v] of Object.entries(props)) {
			if (v === null) errs.push(`${at}.props.${k} is null; delete it instead`);
		}
	}
	if (item.animations !== undefined) {
		if (!isObj(item.animations)) {
			errs.push(`${at}.animations must be an object keyed by animation id`);
		} else {
			for (const [aid, anim] of Object.entries(item.animations)) {
				const aat = `${at}.animations.${aid}`;
				if (!isObj(anim)) {
					errs.push(`${aat} must be {property, keyframes}`);
					continue;
				}
				if (!ANIMATION_PROPERTIES.includes(anim.property as AnimatableProperty)) {
					errs.push(`${aat}.property must be one of ${ANIMATION_PROPERTIES.join(', ')}`);
				}
				if (anim.property === 'path') {
					const pp = svgPathProblem(anim.svgPath);
					if (pp) errs.push(`${aat}.svgPath ${pp}`);
					if (anim.autoRotate !== undefined && typeof anim.autoRotate !== 'boolean') errs.push(`${aat}.autoRotate must be true or false`);
				}
				validateKeyframes(anim.keyframes, aat, errs);
			}
		}
	}
};

// Returns readable problems; empty array = valid.
export const validateDoc = (doc: unknown): string[] => {
	const errs: string[] = [];
	if (!isObj(doc)) return ['document must be an object'];
	if (doc.schema !== DOC_SCHEMA) errs.push(`schema must be ${DOC_SCHEMA}`);
	const sp = slugProblem(doc.slug);
	if (sp) errs.push(sp);
	if (typeof doc.title !== 'string') errs.push('title must be a string');
	if (!isPosInt(doc.width)) errs.push('width must be a positive integer');
	if (!isPosInt(doc.height)) errs.push('height must be a positive integer');
	if (!isNum(doc.fps) || (doc.fps as number) <= 0) errs.push('fps must be a positive number');
	if (!isPosInt(doc.durationInFrames)) errs.push('durationInFrames must be a positive integer');
	if (typeof doc.background !== 'string') errs.push('background must be a CSS color string');
	if (doc.markers !== undefined) {
		if (!isObj(doc.markers)) {
			errs.push('markers must be an object keyed by marker id: {<id>: {frame, label?}}');
		} else {
			for (const [mid, m] of Object.entries(doc.markers)) {
				if (!isObj(m) || !(typeof m.frame === 'number' && Number.isInteger(m.frame) && m.frame >= 0)) {
					errs.push(`markers.${mid} must be {frame: <integer >= 0>, label?: string}`);
				} else if (m.label !== undefined && typeof m.label !== 'string') {
					errs.push(`markers.${mid}.label must be a string`);
				}
			}
		}
	}
	if (!isObj(doc.items)) {
		errs.push('items must be an object keyed by item id');
		return errs;
	}
	if (!Array.isArray(doc.order)) {
		errs.push('order must be an array of item ids');
		return errs;
	}
	const seen = new Set<string>();
	for (const id of doc.order) {
		if (typeof id !== 'string') {
			errs.push('order must only contain item id strings');
			continue;
		}
		if (seen.has(id)) errs.push(`order lists "${id}" twice`);
		seen.add(id);
		if (!Object.prototype.hasOwnProperty.call(doc.items, id)) errs.push(`order lists "${id}" but items has no such item`);
	}
	for (const [key, item] of Object.entries(doc.items)) {
		if (!seen.has(key)) errs.push(`item "${key}" is missing from order (use the add op to create items)`);
		validateItem(key, item, errs);
	}
	return errs;
};

// ---- applying ops ----------------------------------------------------------

// Applies one op to `doc` in place. Throws a readable Error on failure.
// Returns a note when the op was a no-op worth mentioning.
export const applyOpInPlace = (doc: CompositionDoc, op: Op): string | null => {
	switch (op.op) {
		case 'add': {
			if (Object.prototype.hasOwnProperty.call(doc.items, op.item.id)) {
				throw new Error(`item "${op.item.id}" already exists; pick another id or use set to change it`);
			}
			doc.items[op.item.id] = clone(op.item);
			const idx = op.index === undefined ? doc.order.length : Math.max(0, Math.min(doc.order.length, op.index));
			doc.order.splice(idx, 0, op.item.id);
			return null;
		}
		case 'remove': {
			if (!Object.prototype.hasOwnProperty.call(doc.items, op.id)) return `item "${op.id}" was already gone`;
			delete doc.items[op.id];
			doc.order = doc.order.filter((x) => x !== op.id);
			return null;
		}
		case 'move': {
			const from = doc.order.indexOf(op.id);
			if (from === -1) return `move skipped: item "${op.id}" does not exist`;
			doc.order.splice(from, 1);
			const idx = Math.max(0, Math.min(doc.order.length, op.index));
			doc.order.splice(idx, 0, op.id);
			return null;
		}
		case 'set':
		case 'delete': {
			const path = op.path;
			if (path[0] === 'order') throw new Error('order cannot be set or deleted directly; use the move op');
			if (path[0] === 'items') {
				if (path.length === 1) throw new Error('items cannot be replaced as a whole; use add/remove/set per item');
				const id = path[1];
				const exists = Object.prototype.hasOwnProperty.call(doc.items, id);
				if (op.op === 'delete' && path.length === 2) return applyOpInPlace(doc, {op: 'remove', id});
				if (!exists) {
					if (op.op === 'delete') return `delete skipped: item "${id}" does not exist`;
					throw new Error(
						path.length === 2
							? `item "${id}" does not exist; use the add op to create it`
							: `item "${id}" does not exist (it may have been removed); nothing to change at ${pathText(path)}`,
					);
				}
				if (path.length === 2 && op.op === 'set') {
					doc.items[id] = clone(op.value) as Item;
					return null;
				}
			} else if (path.length === 1) {
				if (op.op === 'delete' && path[0] === 'markers') {
					if (doc.markers === undefined) return 'delete skipped: markers does not exist';
					delete doc.markers;
					return null;
				}
				if (op.op === 'delete') throw new Error(`${path[0]} cannot be deleted`);
				(doc as Record<string, unknown>)[path[0]] = clone(op.value);
				return null;
			}
			// Walk to the parent, creating objects for set.
			let cur: unknown = doc;
			for (let i = 0; i < path.length - 1; i++) {
				const seg = path[i];
				let next: unknown;
				if (Array.isArray(cur)) {
					if (!/^\d+$/.test(seg)) throw new Error(`${pathText(path.slice(0, i + 1))}: "${seg}" is not an array index`);
					next = cur[Number(seg)];
				} else if (isObj(cur)) {
					next = Object.prototype.hasOwnProperty.call(cur, seg) ? cur[seg] : undefined;
				} else {
					throw new Error(`${pathText(path.slice(0, i))} is not an object, cannot go into "${seg}"`);
				}
				if (next === undefined || next === null) {
					if (op.op === 'delete') return `delete skipped: ${pathText(path)} does not exist`;
					if (Array.isArray(cur)) throw new Error(`${pathText(path.slice(0, i + 1))}: array index out of range`);
					next = {};
					(cur as Record<string, unknown>)[seg] = next;
				}
				cur = next;
			}
			const last = path[path.length - 1];
			if (Array.isArray(cur)) {
				if (!/^\d+$/.test(last)) throw new Error(`${pathText(path)}: "${last}" is not an array index`);
				const n = Number(last);
				if (op.op === 'delete') {
					if (n >= cur.length) return `delete skipped: ${pathText(path)} does not exist`;
					cur.splice(n, 1);
				} else {
					if (n > cur.length) throw new Error(`${pathText(path)}: index ${n} is past the end (length ${cur.length})`);
					cur[n] = clone(op.value);
				}
				return null;
			}
			if (!isObj(cur)) throw new Error(`${pathText(path.slice(0, -1))} is not an object`);
			if (op.op === 'delete') {
				if (!Object.prototype.hasOwnProperty.call(cur, last)) return `delete skipped: ${pathText(path)} does not exist`;
				delete cur[last];
			} else {
				cur[last] = clone(op.value);
			}
			return null;
		}
	}
};

// Applies ops in order to a copy; throws on the first failure.
export const applyOps = (doc: CompositionDoc, ops: Op[]): CompositionDoc => {
	const next = clone(doc);
	for (const op of ops) applyOpInPlace(next, op);
	return next;
};

// ---- edits with conflict detection -----------------------------------------

export type DocState = {doc: CompositionDoc; rev: number; pathRevs: PathRevs};
export type IdTime = {now: string; newId: () => string};

export type EditOutcome =
	| {ok: true; state: DocState; result: EditResult; changed: boolean}
	| {ok: false; error: string};

const recordPaths = (pathRevs: PathRevs, paths: DocPath[], rev: number, author: string): PathRevs => {
	const next = {...pathRevs};
	for (const p of paths) next[pathKey(p)] = {path: p, rev, author};
	return next;
};

// Applies an EditRequest from `author` against the current state.
// Non-conflicting ops are applied in order; conflicting ones come back as Conflict records.
// The whole batch is rejected when an op cannot be applied or the result is invalid.
export const processEdit = (
	state: DocState,
	req: {baseRev: unknown; ops: unknown; message?: unknown},
	author: string,
	idt: IdTime,
): EditOutcome => {
	const {baseRev} = req;
	if (typeof baseRev !== 'number' || !Number.isInteger(baseRev) || baseRev < 0) {
		return {ok: false, error: 'baseRev must be a non-negative integer: the rev you got from get_composition'};
	}
	if (baseRev > state.rev) {
		return {ok: false, error: `baseRev ${baseRev} is newer than the current rev ${state.rev}; read the composition again`};
	}
	if (!Array.isArray(req.ops) || req.ops.length === 0) return {ok: false, error: 'ops must be a non-empty array'};
	const message = typeof req.message === 'string' && req.message.trim() ? req.message.trim() : 'Edit';
	let ops: Op[];
	try {
		ops = req.ops.map((o, i) => normalizeOp(o, i));
	} catch (e) {
		return {ok: false, error: `${(e as Error).message}. Nothing was applied.`};
	}
	const records = Object.values(state.pathRevs);
	const doc = clone(state.doc);
	const held: {path: DocPath; author: string; rev: number}[] = [];
	const conflicts: Conflict[] = [];
	const appliedPaths: DocPath[] = [];
	const notes: string[] = [];
	let applied = 0;
	for (let i = 0; i < ops.length; i++) {
		const op = ops[i];
		const p = opPath(op);
		if (p) {
			let blocker: {author: string; rev: number} | null = null;
			for (const r of records) {
				if (r.rev > baseRev && r.author !== author && pathsOverlap(r.path, p) && (!blocker || r.rev > blocker.rev)) {
					blocker = r;
				}
			}
			// Later ops that overlap an op already held back are held too, so they replay in order.
			if (!blocker) {
				const h = held.find((x) => pathsOverlap(x.path, p));
				if (h) blocker = h;
			}
			if (blocker) {
				held.push({path: p, author: blocker.author, rev: blocker.rev});
				const current = getAt(doc, p);
				conflicts.push({
					id: idt.newId(),
					slug: state.doc.slug,
					path: p,
					createdAt: idt.now,
					current: {value: current === undefined ? null : clone(current), author: blocker.author, rev: blocker.rev},
					proposed: {
						value: op.op === 'set' ? clone(op.value) : op.op === 'add' ? clone(op.item) : null,
						author,
						...(op.op === 'delete' || op.op === 'remove' ? {deleted: true} : {}),
						op: clone(op),
					},
					message,
				});
				continue;
			}
		}
		try {
			const note = applyOpInPlace(doc, op);
			if (note) notes.push(note);
		} catch (e) {
			return {ok: false, error: `op #${i + 1} (${describeOp(op)}): ${(e as Error).message}. Nothing was applied.`};
		}
		applied++;
		if (p) appliedPaths.push(p);
	}
	if (applied > 0) {
		const errs = validateDoc(doc);
		if (errs.length > 0) {
			return {ok: false, error: `Edit rejected, nothing was applied. The result would be invalid: ${errs.join('; ')}`};
		}
	}
	const changed = applied > 0 && !deepEqual(doc, state.doc);
	const rev = changed ? state.rev + 1 : state.rev;
	const next: DocState = changed
		? {doc, rev, pathRevs: recordPaths(state.pathRevs, appliedPaths, rev, author)}
		: state;
	const result: EditResult = {rev, applied, conflicts};
	if (notes.length > 0) result.notes = notes;
	return {ok: true, state: next, result, changed};
};

// Resolves a conflict. 'current' drops the proposal; 'proposed' applies its op now;
// 'value' sets a custom value at the conflict path. Resolution is an edit by `resolver`.
export const resolveConflict = (
	state: DocState,
	conflict: Conflict,
	choice: 'current' | 'proposed' | 'value',
	value: unknown,
	resolver: string,
): EditOutcome => {
	if (choice === 'current') return {ok: true, state, result: {rev: state.rev, applied: 0, conflicts: []}, changed: false};
	let op: Op;
	if (choice === 'proposed') {
		op = conflict.proposed.op;
	} else if (choice === 'value') {
		if (value === undefined) return {ok: false, error: "choice 'value' needs a value"};
		const p = conflict.path;
		if (p.length === 2 && p[0] === 'items' && !Object.prototype.hasOwnProperty.call(state.doc.items, p[1])) {
			if (value === null) return {ok: true, state, result: {rev: state.rev, applied: 0, conflicts: []}, changed: false};
			op = {op: 'add', item: {...(value as Item), id: p[1]}};
		} else if (value === null) {
			op = {op: 'delete', path: p};
		} else {
			op = {op: 'set', path: p, value};
		}
	} else {
		return {ok: false, error: "choice must be 'current', 'proposed' or 'value'"};
	}
	let doc: CompositionDoc;
	try {
		doc = clone(state.doc);
		applyOpInPlace(doc, op);
	} catch (e) {
		return {ok: false, error: `Cannot resolve (${describeOp(op)}): ${(e as Error).message}`};
	}
	const errs = validateDoc(doc);
	if (errs.length > 0) return {ok: false, error: `Cannot resolve, the result would be invalid: ${errs.join('; ')}`};
	const changed = !deepEqual(doc, state.doc);
	if (!changed) return {ok: true, state, result: {rev: state.rev, applied: 1, conflicts: []}, changed: false};
	const rev = state.rev + 1;
	const p = opPath(op);
	return {
		ok: true,
		state: {doc, rev, pathRevs: recordPaths(state.pathRevs, p ? [p] : [], rev, resolver)},
		result: {rev, applied: 1, conflicts: []},
		changed: true,
	};
};

// Replaces the whole doc (restore, import over an existing composition) as one edit.
// Records changed top-level fields and changed items, so stale edits from others conflict.
export const replaceDoc = (state: DocState, newDoc: CompositionDoc, author: string): EditOutcome => {
	const doc = {...clone(newDoc), slug: state.doc.slug, schema: DOC_SCHEMA} as CompositionDoc;
	const errs = validateDoc(doc);
	if (errs.length > 0) return {ok: false, error: `Document is invalid: ${errs.join('; ')}`};
	if (deepEqual(doc, state.doc)) return {ok: true, state, result: {rev: state.rev, applied: 0, conflicts: []}, changed: false};
	const paths: DocPath[] = [];
	for (const k of ['title', 'width', 'height', 'fps', 'durationInFrames', 'background'] as const) {
		if (!deepEqual(doc[k], state.doc[k])) paths.push([k]);
	}
	const ids = new Set([...Object.keys(doc.items), ...Object.keys(state.doc.items)]);
	for (const id of ids) {
		if (!deepEqual(doc.items[id], state.doc.items[id])) paths.push(['items', id]);
	}
	const newMarkers = doc.markers ?? {};
	const oldMarkers = state.doc.markers ?? {};
	for (const mid of new Set([...Object.keys(newMarkers), ...Object.keys(oldMarkers)])) {
		if (!deepEqual(newMarkers[mid], oldMarkers[mid])) paths.push(['markers', mid]);
	}
	const rev = state.rev + 1;
	return {
		ok: true,
		state: {doc, rev, pathRevs: recordPaths(state.pathRevs, paths, rev, author)},
		result: {rev, applied: 1, conflicts: []},
		changed: true,
	};
};

// Type guard for EditRequest-ish payloads (used before processEdit).
export const isEditRequest = (v: unknown): v is EditRequest =>
	isObj(v) && typeof v.baseRev === 'number' && Array.isArray(v.ops);
