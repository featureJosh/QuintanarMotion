import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {CompositionDoc, RenderJob, RendererProps} from '../shared/types';
import {APP_ROOT} from './config';
import type {EventHub} from './events';
import {HttpError, newId, type Store} from './store';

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

	async queueRender(slug: string, requestedBy: string): Promise<RenderJob> {
		await this.store.need(slug);
		if (!fs.existsSync(ENTRY_POINT)) {
			throw new HttpError(503, 'Rendering is not available: the renderer entry src/remotion/index.ts is missing on the host');
		}
		const job: RenderJob = {id: newId(), slug, status: 'queued', progress: 0, requestedBy, createdAt: new Date().toISOString()};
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
			this.update(job, {status: 'rendering', progress: 0});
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
			this.update(job, {status: 'done', progress: 1, file});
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
