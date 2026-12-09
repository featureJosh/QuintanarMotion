// Shared contract between the server, the web app and the Remotion renderer.
// Change it only together with docs/QUINTANAR.md.

export const DOC_SCHEMA = 1;

export type EasingName =
	| 'linear'
	| 'ease-in'
	| 'ease-out'
	| 'ease-in-out'
	| 'back-out'
	| 'bounce-out'
	| 'elastic-out'
	| 'spring';

export type Keyframe = {
	// Frame relative to the item's own start (0 = item.from).
	frame: number;
	value: number;
	// Easing used from this keyframe to the next one. Default 'ease-in-out'.
	easing?: EasingName;
};

export type AnimatableProperty =
	| 'x'
	| 'y'
	| 'scale'
	| 'rotation'
	| 'opacity'
	| 'blur';

export type Animation = {
	property: AnimatableProperty;
	keyframes: Keyframe[];
};

// Position and size are in composition pixels. x/y = top-left corner.
export type Layout = {
	x: number;
	y: number;
	width: number;
	height: number;
	rotation?: number; // degrees
	scale?: number; // 1 = 100%
	opacity?: number; // 0..1
};

export type TextProps = {
	text: string;
	fontFamily?: string; // a Google Font name or a system font
	fontSize?: number;
	fontWeight?: number;
	color?: string;
	align?: 'left' | 'center' | 'right';
	lineHeight?: number;
	letterSpacing?: number;
	// Per-word or per-letter reveal, frames between each unit.
	reveal?: {by: 'word' | 'letter'; stagger: number};
};

// src values: 'asset:<file name>' for a file in the composition's assets
// folder, or a full http(s) URL.
export type ImageProps = {src: string; fit?: 'cover' | 'contain' | 'fill'};
export type VideoProps = {
	src: string;
	fit?: 'cover' | 'contain' | 'fill';
	volume?: number; // 0..1
	startFrom?: number; // frames trimmed from the source start
	playbackRate?: number;
	muted?: boolean;
};
export type AudioProps = {src: string; volume?: number; startFrom?: number};
export type ShapeProps = {
	shape: 'rect' | 'circle';
	fill?: string;
	radius?: number; // corner radius for rect
	stroke?: string;
	strokeWidth?: number;
};

type ItemBase = {
	id: string;
	name?: string;
	from: number; // first frame in the composition
	durationInFrames: number;
	layout: Layout; // ignored for audio
	// Keyed by animation id so two people can add animations without colliding.
	animations?: Record<string, Animation>;
};

export type Item =
	| (ItemBase & {type: 'text'; props: TextProps})
	| (ItemBase & {type: 'image'; props: ImageProps})
	| (ItemBase & {type: 'video'; props: VideoProps})
	| (ItemBase & {type: 'audio'; props: AudioProps})
	| (ItemBase & {type: 'shape'; props: ShapeProps});

export type ItemType = Item['type'];

export type CompositionDoc = {
	schema: typeof DOC_SCHEMA;
	slug: string; // lowercase a-z 0-9 and '-', also the URL path
	title: string;
	width: number;
	height: number;
	fps: number;
	durationInFrames: number;
	background: string; // CSS color
	// Keyed by item id (maps, not arrays, so edits merge per item).
	items: Record<string, Item>;
	// Stacking order, bottom first. The only list in the document.
	order: string[];
};

// ---- Edits -------------------------------------------------------------

// A path into the document, e.g. ['items', 'title1', 'props', 'text'].
export type DocPath = string[];

export type Op =
	| {op: 'set'; path: DocPath; value: unknown}
	| {op: 'delete'; path: DocPath}
	| {op: 'add'; item: Item; index?: number} // index into order, default top
	| {op: 'remove'; id: string}
	| {op: 'move'; id: string; index: number};

export type EditRequest = {
	baseRev: number; // the rev the editor last saw
	ops: Op[];
	message: string; // becomes the git commit message
};

export type Conflict = {
	id: string;
	slug: string;
	path: DocPath;
	createdAt: string; // ISO
	current: {value: unknown; author: string; rev: number};
	proposed: {value: unknown; author: string; deleted?: boolean; op: Op};
	message: string; // message of the edit that was held back
};

export type EditResult = {
	rev: number;
	applied: number; // ops applied
	conflicts: Conflict[]; // ops held back
	// Things worth knowing that were not errors (e.g. a move of an item that is gone).
	notes?: string[];
};

// Server-side record of the last change to a path (for conflict detection).
export type PathRev = {path: DocPath; rev: number; author: string};
// Keyed by JSON.stringify(path).
export type PathRevs = Record<string, PathRev>;

export type AssetInfo = {
	name: string; // file name; reference it as 'asset:<name>'
	size: number; // bytes
	url: string; // server path, e.g. /c/<slug>/assets/<name>
};

// GET /api/me
export type SessionInfo = {name: string; authenticated: boolean};

export type Comment = {
	id: string;
	author: string;
	text: string;
	createdAt: string;
	itemId?: string;
	frame?: number;
	resolved?: boolean;
	replies?: {author: string; text: string; createdAt: string}[];
};

export type RenderJob = {
	id: string;
	slug: string;
	status: 'queued' | 'rendering' | 'done' | 'failed';
	progress: number; // 0..1
	requestedBy: string;
	createdAt: string;
	file?: string; // file name in the composition's renders folder
	error?: string;
};

export type HistoryEntry = {
	commit: string;
	author: string;
	date: string;
	message: string;
};

export type CompositionSummary = {
	slug: string;
	title: string;
	width: number;
	height: number;
	fps: number;
	durationInFrames: number;
	updatedAt: string;
	openConflicts: number;
};

// Server-sent events on /api/c/:slug/events
export type ServerEvent =
	| {type: 'doc'; rev: number; doc: CompositionDoc; author: string; message: string}
	| {type: 'conflicts'; conflicts: Conflict[]}
	| {type: 'comments'; comments: Comment[]}
	| {type: 'render'; job: RenderJob}
	| {type: 'presence'; users: string[]};

// Input props of the Remotion composition 'Quintanar'.
export type RendererProps = {
	doc: CompositionDoc;
	// Base URL that 'asset:<name>' resolves against, no trailing slash.
	assetBase: string;
};
