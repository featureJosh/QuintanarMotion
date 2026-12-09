import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {BlenderStatus, BridgeJob, BridgesInfo, ComfyStatus, ComfyWorkflowInfo} from '../shared/types';
import {APP_ROOT} from './config';
import type {EventHub} from './events';
import {FFMPEG, runOk} from './ffmpeg';
import {kindByName} from './media';
import {HttpError, newId, type Store} from './store';

// Bridges to tools running on the host PC: ComfyUI (HTTP API) and Blender (blender-mcp addon socket).
// Neither is installed or started by QuintanarMotion; when one is not running the tools say so plainly.

export const WORKFLOW_DIR = path.join(APP_ROOT, 'workflows');
export const COMFY_DOWN = 'ComfyUI is not running on the host; ask the host owner to start it.';
export const BLENDER_DOWN =
	'Blender is not running on the host (or its blender-mcp addon server is not started); call blender_start (takes about 20 s), or ask the host owner to open Blender and click "Connect to MCP server" in the BlenderMCP panel.';

export class BridgeUnavailable extends HttpError {
	constructor(message: string) {
		super(503, message);
	}
}

// ---- jobs ------------------------------------------------------------------

class Jobs {
	private jobs: BridgeJob[] = [];
	private done = new Map<string, Promise<void>>();
	constructor(private hub: EventHub) {}

	start(bridge: BridgeJob['bridge'], slug: string, requestedBy: string, what: string, run: (job: BridgeJob) => Promise<string>): BridgeJob {
		const job: BridgeJob = {id: newId(), bridge, slug, requestedBy, status: 'running', createdAt: new Date().toISOString(), what};
		this.jobs.push(job);
		if (this.jobs.length > 200) this.jobs.shift();
		this.emit(job);
		const p = run(job).then(
			(asset) => {
				job.status = 'done';
				job.asset = asset;
				this.emit(job);
			},
			(e: unknown) => {
				job.status = 'failed';
				job.error = (e as Error).message;
				this.emit(job);
			},
		);
		this.done.set(job.id, p);
		return job;
	}

	private emit(job: BridgeJob) {
		this.hub.broadcast(job.slug, {type: 'bridge', job: {...job}});
	}

	get(id: string) {
		return this.jobs.find((j) => j.id === id);
	}

	list(bridge?: BridgeJob['bridge']) {
		return [...this.jobs].reverse().filter((j) => !bridge || j.bridge === bridge);
	}

	// Waits up to `seconds` for the job to finish; returns its current state either way.
	async wait(id: string, seconds: number): Promise<BridgeJob> {
		const p = this.done.get(id);
		if (p) await Promise.race([p, new Promise((r) => setTimeout(r, Math.max(0, seconds) * 1000))]);
		return {...(this.get(id) as BridgeJob)};
	}
}

// ---- ComfyUI ---------------------------------------------------------------

type WorkflowMeta = {
	title: string;
	kind: 'image' | 'video';
	input: 'text' | 'image';
	description: string;
	defaults: {width: number; height: number; frames?: number; fps?: number; negative?: string};
	sizeStep?: number;
	frames?: {step: number; offset: number; min?: number; max?: number};
};
type ApiNode = {class_type: string; inputs: Record<string, unknown>; _meta?: unknown};
type Workflow = {id: string; meta: WorkflowMeta; graph: Record<string, ApiNode>};
type ObjectInfo = Record<string, {input?: {required?: Record<string, unknown[]>; optional?: Record<string, unknown[]>}}>;

export type GenerateArgs = {
	prompt: string;
	negative?: string;
	width?: number;
	height?: number;
	frames?: number;
	fps?: number;
	seed?: number;
	fromAsset?: string;
	workflow?: string;
	name?: string;
};

const IMAGE_PREFS = ['flux-schnell', 'sdxl'];
const VIDEO_PREFS = ['ltxv-t2v', 'wan21-t2v'];
const I2V_PREFS = ['ltxv-i2v'];
// Loader inputs that name model files.
const MODEL_INPUTS = ['ckpt_name', 'unet_name', 'clip_name', 'vae_name', 'lora_name', 'clip_name1', 'clip_name2'];

const optionsOf = (spec: unknown[] | undefined): string[] | null => {
	if (!spec) return null;
	if (Array.isArray(spec[0])) return (spec[0] as unknown[]).map(String);
	const cfg = spec[1] as {options?: unknown[]} | undefined;
	if (spec[0] === 'COMBO' && cfg && Array.isArray(cfg.options)) return cfg.options.map(String);
	return null;
};

const roundTo = (v: number, step: number) => Math.max(step, Math.round(v / step) * step);
const roundFrames = (v: number, r: NonNullable<WorkflowMeta['frames']>) => {
	let f = Math.round((v - r.offset) / r.step) * r.step + r.offset;
	if (r.min) f = Math.max(r.min, f);
	if (r.max) f = Math.min(r.max, f);
	return f;
};

export class ComfyBridge {
	private objectInfo: {at: number; data: ObjectInfo} | null = null;

	constructor(public url: string, private store: Store, private jobs: Jobs) {}

	private async req(p: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
		try {
			return await fetch(`${this.url}${p}`, {...init, signal: AbortSignal.timeout(timeoutMs)});
		} catch (e) {
			const cause = (e as {cause?: {code?: string}}).cause?.code;
			throw new BridgeUnavailable(`${COMFY_DOWN} (${cause ?? (e as Error).name}: ${this.url})`);
		}
	}

	private async getJson<T>(p: string, timeoutMs = 8000): Promise<T> {
		const res = await this.req(p, {}, timeoutMs);
		if (!res.ok) throw new HttpError(502, `ComfyUI ${p} answered HTTP ${res.status}`);
		return (await res.json()) as T;
	}

	async reachable(): Promise<boolean> {
		try {
			await this.getJson('/system_stats', 2500);
			return true;
		} catch {
			return false;
		}
	}

	private async getObjectInfo(): Promise<ObjectInfo> {
		if (this.objectInfo && Date.now() - this.objectInfo.at < 60000) return this.objectInfo.data;
		const data = await this.getJson<ObjectInfo>('/object_info', 30000);
		this.objectInfo = {at: Date.now(), data};
		return data;
	}

	loadWorkflows(): Workflow[] {
		if (!fs.existsSync(WORKFLOW_DIR)) return [];
		const out: Workflow[] = [];
		for (const f of fs.readdirSync(WORKFLOW_DIR).sort()) {
			if (!f.endsWith('.json')) continue;
			try {
				const raw = JSON.parse(fs.readFileSync(path.join(WORKFLOW_DIR, f), 'utf8')) as Record<string, unknown>;
				const meta = raw._quintanar as WorkflowMeta | undefined;
				if (!meta) continue;
				const graph: Record<string, ApiNode> = {};
				for (const [k, v] of Object.entries(raw)) if (k !== '_quintanar') graph[k] = v as ApiNode;
				out.push({id: f.slice(0, -5), meta, graph});
			} catch (e) {
				console.warn(`[quintanar] Workflow ${f} is not valid JSON: ${(e as Error).message}`);
			}
		}
		return out;
	}

	private check(w: Workflow, info: ObjectInfo | null): ComfyWorkflowInfo {
		const missing: string[] = [];
		if (info) {
			for (const node of Object.values(w.graph)) {
				const def = info[node.class_type];
				if (!def) {
					missing.push(`node ${node.class_type}`);
					continue;
				}
				for (const key of MODEL_INPUTS) {
					const v = node.inputs[key];
					if (typeof v !== 'string') continue;
					const opts = optionsOf(def.input?.required?.[key] ?? def.input?.optional?.[key]);
					if (opts && !opts.includes(v)) missing.push(`model ${v}`);
				}
			}
		}
		return {
			id: w.id,
			title: w.meta.title,
			kind: w.meta.kind,
			input: w.meta.input,
			description: w.meta.description,
			ready: info !== null && missing.length === 0,
			missing: info ? missing : ['ComfyUI not reachable'],
		};
	}

	async status(): Promise<ComfyStatus> {
		const workflows = this.loadWorkflows();
		if (!(await this.reachable())) {
			return {reachable: false, url: this.url, message: COMFY_DOWN, workflows: workflows.map((w) => this.check(w, null))};
		}
		let info: ObjectInfo | null = null;
		let message = 'ComfyUI is running.';
		try {
			info = await this.getObjectInfo();
		} catch (e) {
			message = `ComfyUI is running but /object_info failed: ${(e as Error).message}`;
		}
		const models: Record<string, string[]> = {};
		try {
			const folders = await this.getJson<string[]>('/models');
			for (const f of folders.filter((x) => ['checkpoints', 'diffusion_models', 'unet', 'text_encoders', 'clip', 'vae', 'loras'].includes(x))) {
				models[f] = (await this.getJson<string[]>(`/models/${encodeURIComponent(f)}`).catch(() => [])).slice(0, 200);
			}
		} catch {
			// older ComfyUI without /models
		}
		return {reachable: true, url: this.url, message, workflows: workflows.map((w) => this.check(w, info)), models};
	}

	private async pick(kind: 'image' | 'video', wanted: string | undefined, fromAsset: boolean): Promise<Workflow> {
		const all = this.loadWorkflows();
		if (wanted) {
			const w = all.find((x) => x.id === wanted);
			if (!w) throw new HttpError(400, `No workflow "${wanted}". Workflows: ${all.map((x) => x.id).join(', ')}`);
			if (w.meta.kind !== kind) throw new HttpError(400, `Workflow "${wanted}" makes ${w.meta.kind}s, not ${kind}s`);
			return w;
		}
		const prefs = kind === 'image' ? IMAGE_PREFS : fromAsset ? I2V_PREFS : VIDEO_PREFS;
		const info = await this.getObjectInfo().catch(() => null);
		const candidates = all.filter((w) => w.meta.kind === kind && (w.meta.input === 'image') === (kind === 'video' && fromAsset));
		candidates.sort((a, b) => {
			const ia = prefs.indexOf(a.id);
			const ib = prefs.indexOf(b.id);
			return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
		});
		const ready = candidates.find((w) => this.check(w, info).ready);
		if (ready) return ready;
		if (candidates.length === 0) throw new HttpError(400, `No ${kind} workflow${fromAsset ? ' that takes a start image' : ''} in quintanar/workflows`);
		const why = candidates.map((w) => `${w.id}: missing ${this.check(w, info).missing.join(', ')}`).join('; ');
		throw new HttpError(503, `No ${kind} workflow is ready on this ComfyUI. ${why}. Ask the host owner to install the missing models.`);
	}

	private async uploadImage(slug: string, assetName: string): Promise<string> {
		const c = await this.store.need(slug);
		const file = this.store.assetPath(c, assetName);
		if (!file || !fs.existsSync(file)) throw new HttpError(404, `No asset "${assetName}" in "${slug}" (see list_assets)`);
		let bytes: Buffer;
		let fileName = assetName;
		if (kindByName(assetName) === 'video') {
			const tmp = path.join(os.tmpdir(), `qm-frame-${newId().replace(/[^a-zA-Z0-9]/g, 'x')}.png`);
			await runOk(FFMPEG, ['-y', '-v', 'error', '-i', file, '-frames:v', '1', tmp]);
			bytes = await fsp.readFile(tmp);
			await fsp.rm(tmp, {force: true});
			fileName = `${assetName}.png`;
		} else {
			bytes = await fsp.readFile(file);
		}
		const form = new FormData();
		form.append('image', new Blob([new Uint8Array(bytes)]), `quintanar-${fileName}`);
		form.append('overwrite', 'true');
		const res = await this.req('/upload/image', {method: 'POST', body: form}, 60000);
		if (!res.ok) throw new HttpError(502, `ComfyUI image upload failed: HTTP ${res.status} ${await res.text().catch(() => '')}`);
		const r = (await res.json()) as {name: string; subfolder?: string};
		return r.subfolder ? `${r.subfolder}/${r.name}` : r.name;
	}

	// Fills placeholders (typed when the whole string is one placeholder) and required inputs the template left out.
	private build(w: Workflow, values: Record<string, string | number>, info: ObjectInfo | null): Record<string, ApiNode> {
		const sub = (v: unknown): unknown => {
			if (typeof v === 'string') {
				const whole = /^\{\{(\w+)\}\}$/.exec(v);
				if (whole) {
					if (!(whole[1] in values)) throw new HttpError(500, `Workflow ${w.id} uses an unknown placeholder {{${whole[1]}}}`);
					return values[whole[1]];
				}
				return v.replace(/\{\{(\w+)\}\}/g, (m, k: string) => (k in values ? String(values[k]) : m));
			}
			if (Array.isArray(v)) return v.map(sub);
			if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x)]));
			return v;
		};
		const graph = sub(w.graph) as Record<string, ApiNode>;
		if (info) {
			for (const node of Object.values(graph)) {
				const req = info[node.class_type]?.input?.required ?? {};
				for (const [key, spec] of Object.entries(req)) {
					if (key in node.inputs) continue;
					const cfg = (spec[1] ?? {}) as {default?: unknown};
					const opts = optionsOf(spec);
					if (cfg.default !== undefined) node.inputs[key] = cfg.default;
					else if (opts && opts.length > 0) node.inputs[key] = opts[0];
				}
			}
		}
		return graph;
	}

	async generate(kind: 'image' | 'video', slug: string, author: string, a: GenerateArgs, waitSeconds: number): Promise<BridgeJob> {
		await this.store.need(slug);
		if (!a.prompt?.trim()) throw new HttpError(400, 'prompt is required');
		if (!(await this.reachable())) throw new BridgeUnavailable(COMFY_DOWN);
		const w = await this.pick(kind, a.workflow, Boolean(a.fromAsset));
		if (w.meta.input === 'image' && !a.fromAsset) throw new HttpError(400, `Workflow "${w.id}" needs from_asset (a start image or video)`);
		const m = w.meta;
		const step = m.sizeStep ?? 8;
		const values: Record<string, string | number> = {
			prompt: a.prompt.trim(),
			negative: a.negative ?? m.defaults.negative ?? '',
			width: roundTo(a.width ?? m.defaults.width, step),
			height: roundTo(a.height ?? m.defaults.height, step),
			frames: m.frames ? roundFrames(a.frames ?? m.defaults.frames ?? 1, m.frames) : (a.frames ?? m.defaults.frames ?? 1),
			fps: a.fps ?? m.defaults.fps ?? 24,
			seed: a.seed ?? crypto.randomInt(0, 2 ** 47),
			image: '',
		};
		const what = `generate_${kind} ${w.id} ${values.width}x${values.height}${kind === 'video' ? ` ${values.frames} frames @${values.fps} fps` : ''} seed ${values.seed}`;
		const job = this.jobs.start('comfy', slug, author, what, async () => {
			if (a.fromAsset) values.image = await this.uploadImage(slug, a.fromAsset);
			const info = await this.getObjectInfo().catch(() => null);
			const prompt = this.build(w, values, info);
			const res = await this.req('/prompt', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({prompt, client_id: 'quintanar-motion'})}, 30000);
			const body = (await res.json().catch(() => ({}))) as {prompt_id?: string; error?: {message?: string}; node_errors?: unknown};
			if (!res.ok || !body.prompt_id) {
				throw new Error(`ComfyUI rejected the workflow: ${body.error?.message ?? `HTTP ${res.status}`} ${body.node_errors ? JSON.stringify(body.node_errors).slice(0, 800) : ''}`);
			}
			const outputs = await this.waitFor(body.prompt_id);
			if (outputs.length === 0) throw new Error('ComfyUI finished but produced no output files');
			const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
			const names: string[] = [];
			for (let i = 0; i < outputs.length; i++) {
				const o = outputs[i];
				const q = new URLSearchParams({filename: o.filename, subfolder: o.subfolder ?? '', type: o.type ?? 'output'});
				const r = await this.req(`/view?${q}`, {}, 300000);
				if (!r.ok) throw new Error(`Downloading ${o.filename} from ComfyUI failed: HTTP ${r.status}`);
				const bytes = new Uint8Array(await r.arrayBuffer());
				const ext = path.extname(o.filename) || (kind === 'image' ? '.png' : '.mp4');
				const base = (a.name ? a.name.replace(/\.[^.]+$/, '') : `ai-${w.id}-${stamp}`).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 100);
				const name = `${base}${outputs.length > 1 ? `-${i + 1}` : ''}${ext}`;
				await this.store.addAssetBytes(slug, name, bytes, author);
				names.push(name);
			}
			return names.join(', ');
		});
		return this.jobs.wait(job.id, waitSeconds);
	}

	// Polls /history until the prompt is done. Returns every output file entry (any key with filename).
	private async waitFor(promptId: string): Promise<{filename: string; subfolder?: string; type?: string}[]> {
		const deadline = Date.now() + 3 * 60 * 60 * 1000;
		while (Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 1500));
			type Hist = Record<string, {status?: {status_str?: string; completed?: boolean; messages?: unknown[]}; outputs?: Record<string, Record<string, unknown>>}>;
			const h: Hist = await this.getJson<Hist>(`/history/${encodeURIComponent(promptId)}`, 15000).catch((e: unknown): Hist => {
				if (e instanceof BridgeUnavailable) throw new Error('ComfyUI stopped while generating');
				return {};
			});
			const entry = h[promptId];
			if (!entry) continue;
			if (entry.status?.status_str === 'error') {
				const msg = (entry.status.messages ?? []).find((m) => Array.isArray(m) && m[0] === 'execution_error') as [string, {exception_message?: string; node_type?: string}] | undefined;
				throw new Error(`ComfyUI failed: ${msg ? `${msg[1].node_type}: ${msg[1].exception_message}` : 'execution error'}`);
			}
			if (!entry.status?.completed && entry.status?.status_str !== 'success') continue;
			const files: {filename: string; subfolder?: string; type?: string}[] = [];
			for (const out of Object.values(entry.outputs ?? {})) {
				for (const v of Object.values(out)) {
					if (!Array.isArray(v)) continue;
					for (const f of v) {
						if (f && typeof f === 'object' && typeof (f as {filename?: unknown}).filename === 'string') {
							const ff = f as {filename: string; subfolder?: string; type?: string};
							if (ff.type !== 'temp') files.push(ff);
						}
					}
				}
			}
			return files;
		}
		throw new Error('ComfyUI did not finish within 3 hours');
	}
}

// ---- Blender ---------------------------------------------------------------

type BlenderReply = {status: 'success' | 'error'; result?: unknown; message?: string};

export class BlenderBridge {
	constructor(public port: number, private store: Store, private jobs: Jobs) {}

	// One command per connection: send {type, params}, read until the reply parses as JSON (no framing).
	send(type: string, params: Record<string, unknown> = {}, timeoutMs = 30000): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const sock = net.connect({host: '127.0.0.1', port: this.port});
			let buf = '';
			let settled = false;
			const finish = (fn: () => void) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				sock.destroy();
				fn();
			};
			const timer = setTimeout(() => finish(() => reject(new HttpError(504, `Blender did not answer "${type}" within ${Math.round(timeoutMs / 1000)} s`))), timeoutMs);
			sock.setEncoding('utf8');
			sock.on('connect', () => sock.write(JSON.stringify({type, params})));
			sock.on('data', (d: string) => {
				buf += d;
				let reply: BlenderReply;
				try {
					reply = JSON.parse(buf) as BlenderReply;
				} catch {
					return; // incomplete
				}
				finish(() => (reply.status === 'success' ? resolve(reply.result) : reject(new HttpError(400, `Blender: ${reply.message ?? 'error'}`))));
			});
			sock.on('error', (e: NodeJS.ErrnoException) =>
				finish(() => reject(e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET' ? new BridgeUnavailable(BLENDER_DOWN) : new HttpError(502, `Blender connection failed: ${e.message}`))),
			);
			sock.on('close', () => finish(() => reject(new HttpError(502, 'Blender closed the connection without a reply'))));
		});
	}

	async status(): Promise<BlenderStatus> {
		try {
			await this.send('ping', {}, 4000);
			return {reachable: true, port: this.port, message: 'Blender (blender-mcp addon) is running.'};
		} catch (e) {
			return {reachable: false, port: this.port, message: e instanceof BridgeUnavailable ? BLENDER_DOWN : (e as Error).message};
		}
	}

	// Starts Blender (minimized GUI + the addon's server) through scripts/start-blender.ps1 unless it already answers; takes ~20 s.
	async start(): Promise<BlenderStatus> {
		const before = await this.status();
		if (before.reachable) return {...before, message: 'Blender was already running.'};
		if (process.platform !== 'win32') return {...before, message: `${BLENDER_DOWN} (blender_start only works on the Windows host.)`};
		const script = path.join(APP_ROOT, 'scripts', 'start-blender.ps1');
		try {
			await runOk('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {timeoutMs: 90000});
		} catch (e) {
			return {...before, message: `Could not start Blender: ${(e as Error).message}`};
		}
		const after = await this.status();
		return after.reachable ? {...after, message: 'Blender started (minimized) and its addon server is running.'} : after;
	}

	sceneInfo() {
		return this.send('get_scene_info', {}, 30000);
	}

	async runPython(code: string, timeoutMs = 120000): Promise<string> {
		const r = (await this.send('execute_code', {code}, timeoutMs)) as {result?: string} | undefined;
		return r?.result ?? '';
	}

	// Renders the current scene (still or animation) to a temp file on the host, then imports it as an asset.
	async renderToAsset(slug: string, author: string, opts: {animation?: boolean; name?: string}, waitSeconds: number): Promise<BridgeJob> {
		await this.store.need(slug);
		await this.send('ping', {}, 4000);
		const anim = Boolean(opts.animation);
		const dir = path.join(os.tmpdir(), 'quintanar-blender');
		await fsp.mkdir(dir, {recursive: true});
		const base = `render-${newId().replace(/[^a-zA-Z0-9]/g, 'x')}`;
		const job = this.jobs.start('blender', slug, author, `blender render (${anim ? 'animation' : 'still'})`, async () => {
			const code = blenderRenderCode(dir, base, anim);
			const out = await this.runPython(code, 6 * 60 * 60 * 1000);
			const line = out.split('\n').reverse().find((l) => l.startsWith('QM_RESULT:'));
			if (!line) throw new Error(`Blender render gave no result. Output: ${out.slice(-500)}`);
			const res = JSON.parse(line.slice('QM_RESULT:'.length)) as {ok: boolean; file?: string; error?: string};
			if (!res.ok || !res.file) throw new Error(`Blender render failed: ${res.error ?? 'unknown error'}`);
			const ext = path.extname(res.file) || (anim ? '.mp4' : '.png');
			const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
			const name = `${(opts.name ? opts.name.replace(/\.[^.]+$/, '') : `blender-${stamp}`).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 100)}${ext}`;
			const c = await this.store.need(slug);
			const tmp = path.join(c.dir, 'assets', `${newId()}.upload.tmp`);
			await fsp.copyFile(res.file, tmp);
			await fsp.rm(res.file, {force: true}).catch(() => undefined);
			await this.store.addAssetFile(slug, name, tmp, author);
			return name;
		});
		return this.jobs.wait(job.id, waitSeconds);
	}
}

// Python run inside Blender: render, print QM_RESULT:{json}, restore the scene's output settings.
export const blenderRenderCode = (dir: string, base: string, anim: boolean) => `
import bpy, os, json
_dir = ${JSON.stringify(dir.replace(/\\/g, '/'))}
_base = ${JSON.stringify(base)}
_anim = ${anim ? 'True' : 'False'}
_s = bpy.context.scene
_r = _s.render
_im = _r.image_settings
_saved = {"filepath": _r.filepath, "use_file_extension": _r.use_file_extension, "file_format": _im.file_format}
_has_media = hasattr(_im, "media_type")
if _has_media:
    _saved["media_type"] = _im.media_type
_ff = None
_res = {"ok": False}
try:
    os.makedirs(_dir, exist_ok=True)
    if _anim:
        if _has_media:
            _im.media_type = "VIDEO"
        _im.file_format = "FFMPEG"
        _ff = (_r.ffmpeg.format, _r.ffmpeg.codec, _r.ffmpeg.audio_codec)
        _r.ffmpeg.format = "MPEG4"
        _r.ffmpeg.codec = "H264"
        try:
            _r.ffmpeg.audio_codec = "AAC"
        except Exception:
            pass
        _r.use_file_extension = True
        _r.filepath = os.path.join(_dir, _base + "_")
        bpy.ops.render.render(animation=True)
        _files = sorted(os.path.join(_dir, f) for f in os.listdir(_dir) if f.startswith(_base))
        if _files:
            _res = {"ok": True, "file": max(_files, key=os.path.getmtime)}
        else:
            _res = {"ok": False, "error": "no output file was written"}
    else:
        if _has_media:
            _im.media_type = "IMAGE"
        _im.file_format = "PNG"
        _out = os.path.join(_dir, _base + ".png")
        bpy.ops.render.render(write_still=False)
        bpy.data.images["Render Result"].save_render(filepath=_out)
        _res = {"ok": True, "file": _out}
except Exception as _e:
    _res = {"ok": False, "error": str(_e)}
finally:
    try:
        if _ff is not None:
            _r.ffmpeg.format, _r.ffmpeg.codec, _r.ffmpeg.audio_codec = _ff
        if _has_media:
            _im.media_type = _saved["media_type"]
        _im.file_format = _saved["file_format"]
        _r.filepath = _saved["filepath"]
        _r.use_file_extension = _saved["use_file_extension"]
    except Exception:
        pass
print("QM_RESULT:" + json.dumps(_res))
`;

// ---- facade ----------------------------------------------------------------

export class Bridges {
	readonly jobs: Jobs;
	readonly comfy: ComfyBridge;
	readonly blender: BlenderBridge;

	constructor(store: Store, hub: EventHub, comfyUrl: string, blenderPort: number) {
		this.jobs = new Jobs(hub);
		this.comfy = new ComfyBridge(comfyUrl, store, this.jobs);
		this.blender = new BlenderBridge(blenderPort, store, this.jobs);
	}

	async info(): Promise<BridgesInfo> {
		const [comfy, blender] = await Promise.all([this.comfy.status(), this.blender.status()]);
		return {comfy, blender};
	}
}
