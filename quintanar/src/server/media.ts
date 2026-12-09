import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {AssetEntry, AssetInfo, AssetKind, AssetMeta, AssetStatus, WaveformData} from '../shared/types';
import type {EventHub} from './events';
import {FFMPEG, ffmpegAvailable, parseRate, probe, runOk} from './ffmpeg';
import {newId, type Comp, type Store} from './store';

// FFmpeg upload pipeline. For every original in assets/ it keeps derived files in hidden folders:
//   assets/.meta/<name>.json    ffprobe summary (AssetMeta)
//   assets/.proxy/<name>.mp4    720p H.264 preview copy (only for videos wider than 1280 px or not H.264 4:2:0)
//   assets/.thumbs/<name>.jpg   sprite of THUMB_COUNT frames, THUMB_HEIGHT px high, one row
//   assets/.wave/<name>.json    WAVE_POINTS waveform peaks (anything with audio)
// Each hidden folder has a .gitignore of '*', so the composition's git repo never stores them, and
// exports skip them (they are regenerated on import). Processing runs in a queue per composition.

export const DERIVED = ['meta', 'proxy', 'thumbs', 'wave'] as const;
export type DerivedKind = (typeof DERIVED)[number];
const EXT: Record<DerivedKind, string> = {meta: '.json', proxy: '.mp4', thumbs: '.jpg', wave: '.json'};

const THUMB_COUNT = 10;
const THUMB_HEIGHT = 160;
const WAVE_POINTS = 1000;
const WAVE_RATE = 8000;
const PROXY_MAX_W = 1280;
const PROXY_MAX_H = 720;

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp', '.tif', '.tiff']);
const FONT_EXT = new Set(['.ttf', '.otf', '.woff', '.woff2']);
const MEDIA_EXT = new Set([
	'.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mpg', '.mpeg', '.ts', '.mts', '.wmv', '.flv', '.3gp',
	'.mp3', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.flac', '.wma', '.aif', '.aiff',
]);

export const kindByName = (name: string): AssetKind => {
	const ext = path.extname(name).toLowerCase();
	if (IMAGE_EXT.has(ext)) return 'image';
	if (FONT_EXT.has(ext)) return 'font';
	if (MEDIA_EXT.has(ext)) return /^\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|wma|aif|aiff)$/.test(ext) ? 'audio' : 'video';
	return 'other';
};

// Validates a derived file name from a URL: '<asset name><ext>'.
export const derivedFileOk = (kind: string, file: string): kind is DerivedKind => {
	if (!(DERIVED as readonly string[]).includes(kind)) return false;
	const ext = EXT[kind as DerivedKind];
	return file.endsWith(ext) && file === path.basename(file) && !file.startsWith('.') && !/[\\/:*?"<>|\u0000-\u001f]/.test(file);
};

export class MediaService {
	private queues = new Map<string, Promise<unknown>>();
	// slug -> asset name -> state while queued/processing, or the last failure.
	private states = new Map<string, Map<string, {status: AssetStatus; error?: string}>>();

	constructor(private store: Store, private hub: EventHub) {
		store.onAssetsChanged = (slug) => {
			this.list(slug).catch(() => undefined);
		};
	}

	derivedPath(c: Comp, kind: DerivedKind, name: string) {
		return path.join(c.dir, 'assets', `.${kind}`, `${name}${EXT[kind]}`);
	}

	private async ensureDirs(c: Comp) {
		for (const k of DERIVED) {
			const d = path.join(c.dir, 'assets', `.${k}`);
			await fsp.mkdir(d, {recursive: true});
			const gi = path.join(d, '.gitignore');
			if (!fs.existsSync(gi)) await fsp.writeFile(gi, '*\n');
		}
	}

	private async readMeta(c: Comp, name: string): Promise<AssetMeta | null> {
		try {
			return JSON.parse(await fsp.readFile(this.derivedPath(c, 'meta', name), 'utf8')) as AssetMeta;
		} catch {
			return null;
		}
	}

	private stateMap(slug: string) {
		let m = this.states.get(slug);
		if (!m) {
			m = new Map();
			this.states.set(slug, m);
		}
		return m;
	}

	// Asset list with metadata + derived urls. Queues processing for originals whose meta is missing or stale
	// (covers uploads, imports, re-uploads and assets that existed before the pipeline).
	async list(slug: string, scan = true): Promise<AssetEntry[]> {
		const c = await this.store.need(slug);
		const base: AssetInfo[] = await this.store.listAssets(slug);
		const hasFfmpeg = await ffmpegAvailable();
		const states = this.stateMap(slug);
		const out: AssetEntry[] = [];
		const toQueue: string[] = [];
		for (const a of base) {
			const kind = kindByName(a.name);
			const entry: AssetEntry = {...a, kind, status: 'ready'};
			const needsProcessing = kind === 'video' || kind === 'audio' || kind === 'image';
			if (needsProcessing) {
				const meta = await this.readMeta(c, a.name);
				const st = await fsp.stat(path.join(c.dir, 'assets', a.name)).catch(() => null);
				const fresh = meta && st && meta.source.size === st.size && Math.abs(meta.source.mtimeMs - st.mtimeMs) < 2;
				const live = states.get(a.name);
				if (fresh) {
					entry.meta = meta;
					entry.kind = meta.kind;
					const enc = encodeURIComponent(a.name);
					const derivedUrl = (k: DerivedKind) => `/c/${encodeURIComponent(slug)}/assets/.${k}/${enc}${EXT[k]}`;
					if (meta.proxy) entry.proxyUrl = derivedUrl('proxy');
					if (meta.thumbs) entry.thumbsUrl = derivedUrl('thumbs');
					if (meta.wave) entry.waveUrl = derivedUrl('wave');
					if (live?.status === 'processing' || live?.status === 'pending') entry.status = live.status;
				} else if (!hasFfmpeg) {
					entry.status = 'unavailable';
					entry.error = 'ffmpeg/ffprobe are not on the host PATH, so no metadata, proxies, thumbnails or waveforms';
				} else if (live) {
					entry.status = live.status;
					if (live.error) entry.error = live.error;
				} else {
					entry.status = 'pending';
					toQueue.push(a.name);
				}
			}
			out.push(entry);
		}
		if (scan && toQueue.length > 0) {
			for (const n of toQueue) this.enqueue(c, n);
			this.broadcast(slug);
		}
		return out;
	}

	private broadcast(slug: string) {
		this.list(slug, false)
			.then((assets) => this.hub.broadcast(slug, {type: 'assets', assets}))
			.catch(() => undefined);
	}

	// Waits until everything queued for this composition is processed (used before renders).
	idle(slug: string): Promise<void> {
		return (this.queues.get(slug) ?? Promise.resolve()).then(() => undefined);
	}

	private enqueue(c: Comp, name: string) {
		const states = this.stateMap(c.slug);
		const cur = states.get(name);
		if (cur && (cur.status === 'pending' || cur.status === 'processing')) return;
		states.set(name, {status: 'pending'});
		const prev = this.queues.get(c.slug) ?? Promise.resolve();
		const next = prev.then(async () => {
			states.set(name, {status: 'processing'});
			this.broadcast(c.slug);
			try {
				await this.process(c, name);
				states.delete(name);
			} catch (e) {
				const msg = (e as Error).message;
				console.warn(`[quintanar] Processing ${c.slug}/${name} failed: ${msg}`);
				states.set(name, {status: 'failed', error: msg.slice(0, 500)});
			}
			this.broadcast(c.slug);
		});
		this.queues.set(c.slug, next.catch(() => undefined));
	}

	private async process(c: Comp, name: string) {
		const src = path.join(c.dir, 'assets', name);
		const st = await fsp.stat(src);
		await this.ensureDirs(c);
		for (const k of ['proxy', 'thumbs', 'wave'] as const) await fsp.rm(this.derivedPath(c, k, name), {force: true});
		const byName = kindByName(name);
		const meta: AssetMeta = {kind: byName, hasVideo: false, hasAudio: false, source: {size: st.size, mtimeMs: st.mtimeMs}, processedAt: ''};

		let info;
		try {
			info = await probe(src);
		} catch (e) {
			if (byName === 'image') info = null; // e.g. some SVGs: still an image, just no dimensions
			else throw e;
		}
		const streams = info?.streams ?? [];
		const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
		const a = streams.find((s) => s.codec_type === 'audio');
		const duration = Number(info?.format?.duration ?? v?.duration ?? a?.duration);
		if (v) {
			meta.hasVideo = true;
			meta.width = v.width;
			meta.height = v.height;
			meta.codec = v.codec_name;
			meta.pixelFormat = v.pix_fmt;
		}
		if (a) {
			meta.hasAudio = true;
			meta.audioCodec = a.codec_name;
		}
		if (byName !== 'image') {
			meta.kind = v ? 'video' : a ? 'audio' : byName;
			if (Number.isFinite(duration) && duration > 0) meta.duration = Math.round(duration * 1000) / 1000;
			if (v) meta.fps = parseRate(v.avg_frame_rate) ?? parseRate(v.r_frame_rate);
		}

		if (meta.kind === 'video' && v) {
			const browserFriendly = v.codec_name === 'h264' && (v.pix_fmt === 'yuv420p' || v.pix_fmt === 'yuvj420p');
			if ((v.width ?? 0) > PROXY_MAX_W || !browserFriendly) meta.proxy = await this.makeProxy(c, name, src, meta);
			if (meta.duration) meta.thumbs = await this.makeThumbs(c, name, src, meta.duration);
		}
		if (meta.hasAudio && meta.duration) {
			await this.makeWave(c, name, src, meta.duration);
			meta.wave = {points: WAVE_POINTS};
		}
		meta.processedAt = new Date().toISOString();
		const metaFile = this.derivedPath(c, 'meta', name);
		const tmp = `${metaFile}.${newId()}.tmp`;
		await fsp.writeFile(tmp, JSON.stringify(meta, null, '\t') + '\n');
		await fsp.rename(tmp, metaFile);
	}

	private async makeProxy(c: Comp, name: string, src: string, meta: AssetMeta) {
		const dest = this.derivedPath(c, 'proxy', name);
		const tmp = `${dest}.${newId()}.tmp`;
		const gop = meta.fps ? ['-g', String(Math.max(1, Math.round(meta.fps)))] : [];
		try {
			await runOk(FFMPEG, [
				'-y', '-v', 'error', '-i', src,
				'-map', '0:v:0', '-map', '0:a:0?',
				'-vf', `scale=w='min(${PROXY_MAX_W},iw)':h='min(${PROXY_MAX_H},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p`,
				'-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', ...gop,
				'-c:a', 'aac', '-b:a', '128k',
				'-movflags', '+faststart', '-f', 'mp4', tmp,
			]);
			await fsp.rename(tmp, dest);
		} catch (e) {
			await fsp.rm(tmp, {force: true});
			throw e;
		}
		const p = await probe(dest);
		const pv = p.streams?.find((s) => s.codec_type === 'video');
		return {width: pv?.width ?? 0, height: pv?.height ?? 0};
	}

	private async makeThumbs(c: Comp, name: string, src: string, duration: number) {
		const dest = this.derivedPath(c, 'thumbs', name);
		const tmp = `${dest}.${newId()}.tmp`;
		const interval = duration / THUMB_COUNT;
		try {
			await runOk(FFMPEG, [
				'-y', '-v', 'error', '-i', src, '-an',
				'-vf', `fps=${THUMB_COUNT}/${duration.toFixed(3)},scale=-2:${THUMB_HEIGHT},tile=${THUMB_COUNT}x1`,
				'-frames:v', '1', '-q:v', '4', '-f', 'image2', '-c:v', 'mjpeg', tmp,
			]);
			await fsp.rename(tmp, dest);
		} catch (e) {
			await fsp.rm(tmp, {force: true});
			throw e;
		}
		const p = await probe(dest);
		const w = p.streams?.[0]?.width ?? 0;
		return {
			count: THUMB_COUNT,
			columns: THUMB_COUNT,
			rows: 1,
			frameWidth: Math.round(w / THUMB_COUNT),
			frameHeight: p.streams?.[0]?.height ?? THUMB_HEIGHT,
			interval: Math.round(interval * 1000) / 1000,
		};
	}

	private async makeWave(c: Comp, name: string, src: string, duration: number) {
		const expected = Math.max(1, Math.ceil(duration * WAVE_RATE));
		const bucket = Math.max(1, Math.floor(expected / (WAVE_POINTS * 4)));
		const fine: number[] = [];
		let cur = 0;
		let n = 0;
		let carry: Buffer | null = null;
		await runOk(FFMPEG, ['-v', 'error', '-i', src, '-map', '0:a:0', '-ac', '1', '-ar', String(WAVE_RATE), '-f', 's16le', '-acodec', 'pcm_s16le', '-'], {
			onStdout: (chunk) => {
				let buf = chunk;
				if (carry) {
					buf = Buffer.concat([carry, chunk]);
					carry = null;
				}
				const even = buf.length - (buf.length % 2);
				for (let i = 0; i < even; i += 2) {
					const s = Math.abs(buf.readInt16LE(i));
					if (s > cur) cur = s;
					if (++n >= bucket) {
						fine.push(cur);
						cur = 0;
						n = 0;
					}
				}
				if (even < buf.length) carry = buf.subarray(even);
			},
		});
		if (n > 0) fine.push(cur);
		const peaks: number[] = [];
		for (let i = 0; i < WAVE_POINTS; i++) {
			const a = Math.floor((i * fine.length) / WAVE_POINTS);
			const b = Math.max(a + 1, Math.floor(((i + 1) * fine.length) / WAVE_POINTS));
			let m = 0;
			for (let j = a; j < b && j < fine.length; j++) if (fine[j] > m) m = fine[j];
			peaks.push(Math.round((m / 32768) * 1000) / 1000);
		}
		const data: WaveformData = {points: WAVE_POINTS, duration, peaks};
		const dest = this.derivedPath(c, 'wave', name);
		const tmp = `${dest}.${newId()}.tmp`;
		await fsp.writeFile(tmp, JSON.stringify(data));
		await fsp.rename(tmp, dest);
	}
}
