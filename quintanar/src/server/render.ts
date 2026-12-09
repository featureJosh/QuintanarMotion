import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {CompositionDoc, LoudnessReport, RenderJobInfo as RenderJob, RendererProps} from '../shared/types';
import {APP_ROOT} from './config';
import type {EventHub} from './events';
import {FFMPEG, ffmpegAvailable, parseLoudnorm, probe, runBin} from './ffmpeg';
import {HttpError, newId, type Store} from './store';

// Loudness target of every render: -14 LUFS integrated, -1.5 dBTP true peak, LRA 11.
export const LOUDNESS_TARGET = {I: -14, TP: -1.5, LRA: 11};

// True when some item can make sound: an audio item, or a video item that is not muted / at volume 0.
export const docHasSound = (doc: CompositionDoc) =>
	Object.values(doc.items).some((it) => {
		const p = it.props as {volume?: number; muted?: boolean};
		if (it.type === 'audio') return p.volume !== 0;
		if (it.type === 'video') return !p.muted && p.volume !== 0;
		return false;
	});

const num = (v: string | undefined) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : NaN;
};

// Two-pass ffmpeg loudnorm in place (video stream copied). Never throws: problems end up in `skipped`.
export const normalizeLoudness = async (file: string): Promise<LoudnessReport> => {
	const T = LOUDNESS_TARGET;
	const report: LoudnessReport = {target: {...T}, applied: false};
	if (!(await ffmpegAvailable())) return {...report, skipped: 'ffmpeg is not on the host PATH'};
	try {
		const info = await probe(file);
		if (!info.streams?.some((s) => s.codec_type === 'audio')) return {...report, skipped: 'the render has no audio track'};
		const filter = `loudnorm=I=${T.I}:TP=${T.TP}:LRA=${T.LRA}`;
		const p1 = await runBin(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', `${filter}:print_format=json`, '-f', 'null', '-']);
		const m = parseLoudnorm(p1.stderr);
		if (p1.code !== 0 || !m) return {...report, skipped: `loudness measurement failed: ${p1.stderr.trim().split('\n').slice(-2).join(' | ')}`};
		const measured = {I: num(m.input_i), TP: num(m.input_tp), LRA: num(m.input_lra), thresh: num(m.input_thresh)};
		if (!Number.isFinite(measured.I) || measured.I < -70) {
			return {...report, measured, skipped: 'the audio is silent'};
		}
		report.measured = measured;
		const tmp = `${file}.${newId().replace(/[^a-zA-Z0-9]/g, 'x')}.norm.mp4`;
		const p2filter =
			`${filter}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}` +
			`:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true:print_format=json`;
		const p2 = await runBin(FFMPEG, [
			'-hide_banner', '-nostats', '-y', '-i', file,
			'-map', '0:v?', '-map', '0:a:0',
			'-c:v', 'copy', '-af', p2filter, '-ar', '48000', '-c:a', 'aac', '-b:a', '320k',
			'-movflags', '+faststart', tmp,
		]);
		const o = parseLoudnorm(p2.stderr);
		if (p2.code !== 0) {
			await fsp.rm(tmp, {force: true});
			return {...report, skipped: `loudness normalization failed: ${p2.stderr.trim().split('\n').slice(-2).join(' | ')}`};
		}
		await fsp.rename(tmp, file);
		report.applied = true;
		if (o) report.output = {I: num(o.output_i), TP: num(o.output_tp), LRA: num(o.output_lra)};
		return report;
	} catch (e) {
		return {...report, skipped: `loudness normalization failed: ${(e as Error).message}`};
	}
};

type Renderer = typeof import('@remotion/renderer');
type HeadlessBrowser = Awaited<ReturnType<Renderer['openBrowser']>>;

export const ENTRY_POINT = path.join(APP_ROOT, 'src', 'remotion', 'index.ts');
export const COMPOSITION_ID = 'Quintanar';
const WATCH_DIRS = [path.join(APP_ROOT, 'src', 'remotion'), path.join(APP_ROOT, 'src', 'shared')];

// Newest mtime of the renderer sources, to know when to rebundle.
const sourceStamp = (): number => {
	let max = 0;
	const walk = (dir: string) => {
		for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
			const p = path.join(dir, e.name);
			if (e.isDirectory()) walk(p);
			else max = Math.max(max, fs.statSync(p).mtimeMs);
		}
	};
	for (const d of WATCH_DIRS) if (fs.existsSync(d)) walk(d);
	return max;
};

export class RenderService {
	// Random per process; lets the headless browser fetch assets without the password.
	readonly token = crypto.randomBytes(18).toString('base64url');
	private bundle: {stamp: number; serveUrl: Promise<string>} | null = null;
	private browser: Promise<HeadlessBrowser> | null = null;
	private stillQueue: Promise<unknown> = Promise.resolve();
	private stillCache = new Map<string, Buffer>();
	private jobs: RenderJob[] = [];
	private renderQueue: Promise<unknown> = Promise.resolve();

	constructor(private store: Store, private hub: EventHub, private port: () => number, private concurrency: number) {}

	assetBase(slug: string) {
		return `http://127.0.0.1:${this.port()}/r/${this.token}/c/${slug}/assets`;
	}

	private async renderer(): Promise<Renderer> {
		return import('@remotion/renderer');
	}

	private getServeUrl(): Promise<string> {
		if (!fs.existsSync(ENTRY_POINT)) {
			throw new HttpError(503, 'Rendering is not available: the renderer entry src/remotion/index.ts is missing on the host');
		}
		const stamp = sourceStamp();
		if (this.bundle && this.bundle.stamp === stamp) return this.bundle.serveUrl;
		const old = this.bundle;
		const serveUrl = (async () => {
			const {bundle} = await import('@remotion/bundler');
			console.log('[quintanar] Bundling the renderer...');
			const t = Date.now();
			const url = await bundle({entryPoint: ENTRY_POINT, onProgress: () => undefined});
			console.log(`[quintanar] Renderer bundled in ${Date.now() - t} ms`);
			return url;
		})();
		this.bundle = {stamp, serveUrl};
		serveUrl.catch(() => {
			if (this.bundle?.serveUrl === serveUrl) this.bundle = null;
		});
		if (old) {
			old.serveUrl
				.then((dir) => fsp.rm(dir, {recursive: true, force: true}))
				.catch(() => undefined);
		}
		this.stillCache.clear();
		return serveUrl;
	}

	private getBrowser(): Promise<HeadlessBrowser> {
		if (!this.browser) {
			const p = this.renderer().then((r) => r.openBrowser('chrome', {logLevel: 'error'}));
			p.catch(() => {
				if (this.browser === p) this.browser = null;
			});
			this.browser = p;
		}
		return this.browser;
	}

	private async select(doc: CompositionDoc) {
		const r = await this.renderer();
		const serveUrl = await this.getServeUrl();
		const inputProps: RendererProps = {doc, assetBase: this.assetBase(doc.slug)};
		const puppeteerInstance = await this.getBrowser();
		const composition = await r.selectComposition({serveUrl, id: COMPOSITION_ID, inputProps, puppeteerInstance, logLevel: 'error'});
		return {r, serveUrl, inputProps, puppeteerInstance, composition};
	}

	// PNG of one frame. `scale` 0.1..1.
	async still(slug: string, frame: number, scale = 1): Promise<Buffer> {
		const c = await this.store.need(slug);
		const doc = c.state.doc;
		const f = Math.max(0, Math.min(doc.durationInFrames - 1, Math.round(frame)));
		const s = Math.max(0.1, Math.min(1, Number.isFinite(scale) ? scale : 1));
		const key = `${slug}:${c.state.rev}:${f}:${s}`;
		const cached = this.stillCache.get(key);
		if (cached) return cached;
		const run = async () => {
			const {r, serveUrl, inputProps, puppeteerInstance, composition} = await this.select(doc);
			const {buffer} = await r.renderStill({
				serveUrl,
				composition,
				inputProps,
				frame: f,
				imageFormat: 'png',
				scale: s,
				puppeteerInstance,
				output: null,
				logLevel: 'error',
			});
			if (!buffer) throw new Error('renderStill returned no image');
			this.stillCache.set(key, buffer);
			if (this.stillCache.size > 40) this.stillCache.delete(this.stillCache.keys().next().value as string);
			return buffer;
		};
		const p = this.stillQueue.then(run);
		this.stillQueue = p.catch(() => undefined);
		return p;
	}

	listJobs(): RenderJob[] {
		return [...this.jobs].reverse();
	}

	getJob(id: string): RenderJob | undefined {
		return this.jobs.find((j) => j.id === id);
	}

	async queueRender(slug: string, requestedBy: string, opts: {normalize?: boolean} = {}): Promise<RenderJob> {
		await this.store.need(slug);
		if (!fs.existsSync(ENTRY_POINT)) {
			throw new HttpError(503, 'Rendering is not available: the renderer entry src/remotion/index.ts is missing on the host');
		}
		const job: RenderJob = {
			id: newId(),
			slug,
			status: 'queued',
			progress: 0,
			requestedBy,
			createdAt: new Date().toISOString(),
			normalize: opts.normalize !== false,
		};
		this.jobs.push(job);
		if (this.jobs.length > 200) this.jobs.shift();
		this.hub.broadcast(slug, {type: 'render', job: {...job}});
		this.renderQueue = this.renderQueue.then(() => this.runJob(job)).catch(() => undefined);
		return {...job};
	}

	private update(job: RenderJob, patch: Partial<RenderJob>) {
		Object.assign(job, patch);
		this.hub.broadcast(job.slug, {type: 'render', job: {...job}});
	}

	private async runJob(job: RenderJob) {
		try {
			const c = await this.store.need(job.slug);
			this.update(job, {status: 'rendering', phase: 'rendering', progress: 0});
			const doc = c.state.doc;
			const {r, serveUrl, inputProps, puppeteerInstance, composition} = await this.select(doc);
			const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
			const file = `${job.slug}-${stamp}-${job.id.slice(0, 4).replace(/[^a-zA-Z0-9]/g, 'x')}.mp4`;
			const dir = path.join(c.dir, 'renders');
			await fsp.mkdir(dir, {recursive: true});
			let last = 0;
			await r.renderMedia({
				serveUrl,
				composition,
				inputProps,
				codec: 'h264',
				outputLocation: path.join(dir, file),
				puppeteerInstance,
				concurrency: this.concurrency,
				overwrite: true,
				logLevel: 'error',
				onProgress: ({progress}) => {
					if (progress - last >= 0.02 || progress >= 1) {
						last = progress;
						this.update(job, {progress: Math.round(progress * 1000) / 1000});
					}
				},
			});
			let loudness: LoudnessReport;
			if (!job.normalize) {
				loudness = {target: {...LOUDNESS_TARGET}, applied: false, skipped: 'normalize:false was requested'};
			} else if (!docHasSound(doc)) {
				loudness = {target: {...LOUDNESS_TARGET}, applied: false, skipped: 'the composition has no audio or video item with sound'};
			} else {
				this.update(job, {phase: 'normalizing', progress: 0.99});
				loudness = await normalizeLoudness(path.join(dir, file));
			}
			this.update(job, {status: 'done', phase: undefined, progress: 1, file, loudness});
		} catch (e) {
			this.update(job, {status: 'failed', error: (e as Error).message});
		}
	}

	async shutdown() {
		if (this.browser) {
			const b = await this.browser.catch(() => null);
			await b?.close({silent: true}).catch(() => undefined);
			this.browser = null;
		}
	}
}
