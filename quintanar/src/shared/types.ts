// Shared contract between the server, the web app and the Remotion renderer.
// Change it only together with docs/QUINTANAR.md.

export const DOC_SCHEMA = 1;

// GSAP ease families, written GSAP-style: 'power2.out', 'expo.inOut', 'back.in'.
export type GsapEaseFamily =
	| 'power1'
	| 'power2'
	| 'power3'
	| 'power4'
	| 'expo'
	| 'circ'
	| 'sine'
	| 'back'
	| 'elastic'
	| 'bounce';
export type GsapEase = `${GsapEaseFamily}.${'in' | 'out' | 'inOut'}`;

// Spring presets (Remotion spring(), stretched to the keyframe span).
export type SpringPreset = 'spring' | 'spring-gentle' | 'spring-wobbly' | 'spring-stiff' | 'spring-slow';

export type EasingName =
	| 'linear'
	| 'ease-in'
	| 'ease-out'
	| 'ease-in-out'
	| 'back-out'
	| 'bounce-out'
	| 'elastic-out'
	| SpringPreset
	| GsapEase
	| `steps(${number})` // n equal jumps
	| `cubic-bezier(${string})`; // 'cubic-bezier(a,b,c,d)', like CSS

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

export type Animation =
	| {property: AnimatableProperty; keyframes: Keyframe[]}
	// Motion path: keyframe values are progress 0..1 along svgPath (composition px).
	// Moves the item's top-left onto the path (overrides x/y). autoRotate adds the
	// path's tangent angle to the rotation.
	| {property: 'path'; svgPath: string; keyframes: Keyframe[]; autoRotate?: boolean};

// A named time event (Motion Canvas style). Items can start at a marker.
export type Marker = {frame: number; label?: string};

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
	reveal?: TextReveal;
};

export type RevealStyle = 'fade' | 'rise' | 'blur' | 'scale' | 'typewriter' | 'mask';

// SplitText-style reveal. Units (lines, words or letters) start `stagger` frames
// apart; each takes `duration` frames (default 8) with `easing` (default 'power2.out').
// Lines are the lines as laid out in the item box (wrapping + explicit \n).
export type TextReveal = {
	by: 'line' | 'word' | 'letter';
	stagger: number;
	style?: RevealStyle; // default 'rise' (fade + move up)
	duration?: number;
	easing?: EasingName;
	// Order of the units: 'random' is seeded by the item id (same every render).
	from?: 'start' | 'center' | 'end' | 'random';
};

// HyperFrames-style HTML block, drawn in a shadow root inside the item box.
// CSS @keyframes animations are paused and get animation-delay = authored delay
// - local time, so they are frame-exact (CSS transitions are not seeked).
// script: body of a function (gsap, root, timeline) run once per change; add
// tweens to `timeline` (paused, seeked to frame/fps every frame). Stray
// gsap.to/from calls are moved into the timeline. root = the content element.
export type HtmlProps = {html: string; css?: string; script?: string; background?: string};

export type Vec3 = [number, number, number];

export type ThreeAnimProperty =
	| 'position.x'
	| 'position.y'
	| 'position.z'
	| 'rotation.x' // degrees
	| 'rotation.y'
	| 'rotation.z'
	| 'scale';

export type ThreeLight = {
	kind: 'ambient' | 'directional' | 'point' | 'spot';
	color?: string;
	intensity?: number;
	position?: Vec3;
};

export type ThreeObject = {
	// Primitives fit a 1-unit box (box 1x1x1, sphere/cylinder diameter 1, plane 1x1,
	// torus outer diameter 1, text 1 unit tall). model = glTF/GLB from src.
	kind: 'box' | 'sphere' | 'cylinder' | 'torus' | 'plane' | 'text' | 'model';
	src?: string; // kind model: 'asset:<name>.glb' or an http(s) URL
	text?: string; // kind text
	color?: string;
	metalness?: number;
	roughness?: number;
	wireframe?: boolean;
	position?: Vec3;
	rotation?: Vec3; // degrees
	scale?: number | Vec3;
	animations?: Record<string, {property: ThreeAnimProperty; keyframes: Keyframe[]}>;
};

export type ThreeProps = {
	camera: {position: Vec3; lookAt?: Vec3; fov?: number};
	background?: string; // CSS color; transparent when missing
	lights?: Record<string, ThreeLight>; // default: soft ambient + one directional
	objects: Record<string, ThreeObject>;
};

// Code block with syntax highlighting. With `from` (the previous code) the block
// morphs from it to `code`: removed lines fade out, added lines fade/slide in,
// unchanged lines move to their new place, over transitionFrames (default 20)
// starting at transitionStart (default 0, item-relative).
export type CodeProps = {
	code: string;
	language: string; // js, jsx, ts, tsx, python, json, css, html, sql, rust, go, ...
	fontSize?: number; // default 28
	theme?: 'dark' | 'light';
	highlight?: number[]; // 1-based lines of `code` to emphasise (others dim)
	from?: string;
	transitionStart?: number;
	transitionFrames?: number;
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
	// When set and doc.markers[marker] exists: start = marker.frame + offset (from is ignored).
	fromMarker?: {marker: string; offset?: number};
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
	| (ItemBase & {type: 'shape'; props: ShapeProps})
	| (ItemBase & {type: 'html'; props: HtmlProps})
	| (ItemBase & {type: 'three'; props: ThreeProps})
	| (ItemBase & {type: 'code'; props: CodeProps});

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
	// Named time events keyed by marker id.
	markers?: Record<string, Marker>;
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

// ---- server additions ----
// Owned by the server side. Types here extend the ones above without changing them;
// fold them into the main types when convenient (AssetsEvent/BridgeEvent into ServerEvent).

export type AssetKind = 'video' | 'audio' | 'image' | 'font' | 'other';

// assets/.meta/<name>.json, written by the FFmpeg pipeline after an upload.
export type AssetMeta = {
	kind: AssetKind;
	duration?: number; // seconds
	fps?: number;
	width?: number;
	height?: number;
	hasVideo: boolean;
	hasAudio: boolean;
	codec?: string; // video codec (or image codec), e.g. 'h264'
	audioCodec?: string;
	pixelFormat?: string;
	// Size + mtime of the original when it was processed (stale when they differ).
	source: {size: number; mtimeMs: number};
	proxy?: {width: number; height: number}; // assets/.proxy/<name>.mp4 (720p H.264)
	// assets/.thumbs/<name>.jpg: one JPEG, `columns` x `rows` frames of frameWidth x frameHeight,
	// frame i shows time i * interval seconds.
	thumbs?: {count: number; columns: number; rows: number; frameWidth: number; frameHeight: number; interval: number};
	wave?: {points: number}; // assets/.wave/<name>.json (WaveformData)
	processedAt: string;
};

// assets/.wave/<name>.json
export type WaveformData = {
	points: number;
	duration: number; // seconds
	peaks: number[]; // 0..1 max absolute amplitude per point (mono)
};

export type AssetStatus = 'pending' | 'processing' | 'ready' | 'failed' | 'unavailable';

// What GET /api/c/:slug/assets returns per file (a superset of AssetInfo).
// Urls are server paths with the same auth as `url`; present only when the file exists.
export type AssetEntry = AssetInfo & {
	kind: AssetKind;
	status: AssetStatus; // 'unavailable' = ffmpeg missing on the host
	error?: string;
	meta?: AssetMeta;
	proxyUrl?: string; // use for browser preview when present; final renders use the original
	thumbsUrl?: string;
	waveUrl?: string;
};

// SSE: the asset list changed (upload, import, processing finished or failed).
export type AssetsEvent = {type: 'assets'; assets: AssetEntry[]};

export type LoudnessReport = {
	target: {I: number; TP: number; LRA: number};
	applied: boolean;
	skipped?: string; // why nothing was done (no audio, silence, normalize:false, ffmpeg missing, error)
	measured?: {I: number; TP: number; LRA: number; thresh: number}; // pass 1 (before)
	output?: {I: number; TP: number; LRA: number}; // pass 2 (after)
};

// POST /api/c/:slug/render body (optional).
export type RenderRequest = {normalize?: boolean};

// Render jobs as the server sends them (superset of RenderJob).
export type RenderJobInfo = RenderJob & {
	normalize: boolean; // false when the request passed normalize:false
	phase?: 'rendering' | 'normalizing';
	loudness?: LoudnessReport;
};

// ComfyUI / Blender bridges.
export type ComfyWorkflowInfo = {
	id: string; // file name without .json in quintanar/workflows
	title: string;
	kind: 'image' | 'video';
	input: 'text' | 'image';
	description: string;
	ready: boolean; // all nodes + model files present on the ComfyUI host
	missing: string[];
};

export type ComfyStatus = {
	reachable: boolean;
	url: string;
	message: string;
	workflows: ComfyWorkflowInfo[];
	models?: Record<string, string[]>; // folder -> file names
};

export type BlenderStatus = {
	reachable: boolean;
	port: number;
	message: string;
};

// GET /api/bridges
export type BridgesInfo = {comfy: ComfyStatus; blender: BlenderStatus};

export type BridgeJob = {
	id: string;
	bridge: 'comfy' | 'blender';
	slug: string;
	requestedBy: string;
	status: 'queued' | 'running' | 'done' | 'failed';
	createdAt: string;
	what: string; // e.g. 'generate_video ltxv-t2v' or 'blender render (animation)'
	asset?: string; // asset name once done
	error?: string;
};

// SSE: progress of a ComfyUI / Blender job of this composition.
export type BridgeEvent = {type: 'bridge'; job: BridgeJob};

export type AnyServerEvent = ServerEvent | AssetsEvent | BridgeEvent;

// GET /client-version (public)
export type ClientVersionInfo = {
	appVersion: string;
	installerVersion: string; // changes when the installers or the stub skill change
	guideVersion: string; // changes when the live guide changes
	bridgeVersion: string; // hash of /client/bridge.mjs (the Claude Desktop connector updates itself when it differs)
	install: {windows: string; unix: string}; // one-liners with <YourName>
};
