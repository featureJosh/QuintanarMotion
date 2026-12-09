import {spawn} from 'node:child_process';

// Thin wrappers around the ffmpeg / ffprobe binaries on PATH (QM_FFMPEG / QM_FFPROBE override).
export const FFMPEG = process.env.QM_FFMPEG || 'ffmpeg';
export const FFPROBE = process.env.QM_FFPROBE || 'ffprobe';

export type RunResult = {code: number; stdout: Buffer; stderr: string};

// Runs a binary to completion. `onStdout` streams stdout instead of buffering it.
export const runBin = (bin: string, args: string[], opts: {onStdout?: (chunk: Buffer) => void; timeoutMs?: number} = {}): Promise<RunResult> =>
	new Promise((resolve, reject) => {
		const child = spawn(bin, args, {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
		const out: Buffer[] = [];
		let err = '';
		child.stdout.on('data', (c: Buffer) => (opts.onStdout ? opts.onStdout(c) : out.push(c)));
		child.stderr.on('data', (c: Buffer) => {
			err += c.toString('utf8');
			if (err.length > 200000) err = err.slice(-100000);
		});
		const timer = opts.timeoutMs ? setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs) : null;
		child.on('error', (e) => {
			if (timer) clearTimeout(timer);
			reject(e);
		});
		child.on('close', (code) => {
			if (timer) clearTimeout(timer);
			resolve({code: code ?? -1, stdout: Buffer.concat(out), stderr: err});
		});
	});

// Throws with the tail of stderr when the exit code is not 0.
export const runOk = async (bin: string, args: string[], opts?: Parameters<typeof runBin>[2]) => {
	const r = await runBin(bin, args, opts);
	if (r.code !== 0) throw new Error(`${bin} failed (exit ${r.code}): ${r.stderr.trim().split('\n').slice(-4).join(' | ')}`);
	return r;
};

let available: Promise<boolean> | null = null;
export const ffmpegAvailable = (): Promise<boolean> => {
	if (!available) {
		available = Promise.all([runBin(FFMPEG, ['-version']), runBin(FFPROBE, ['-version'])])
			.then(([a, b]) => a.code === 0 && b.code === 0)
			.catch(() => false);
	}
	return available;
};

export type ProbeStream = {
	codec_type?: string;
	codec_name?: string;
	width?: number;
	height?: number;
	pix_fmt?: string;
	avg_frame_rate?: string;
	r_frame_rate?: string;
	duration?: string;
	disposition?: {attached_pic?: number};
};
export type Probe = {streams?: ProbeStream[]; format?: {duration?: string; format_name?: string}};

export const probe = async (file: string): Promise<Probe> => {
	const r = await runOk(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], {timeoutMs: 60000});
	return JSON.parse(r.stdout.toString('utf8')) as Probe;
};

export const parseRate = (s: string | undefined): number | undefined => {
	if (!s) return undefined;
	const [a, b] = s.split('/').map(Number);
	const v = b ? a / b : a;
	return Number.isFinite(v) && v > 0 ? Math.round(v * 1000) / 1000 : undefined;
};

export type Loudness = {I: number; TP: number; LRA: number; thresh: number; offset: number};

// Parses the JSON block loudnorm prints at the end of stderr (print_format=json).
export const parseLoudnorm = (stderr: string): Record<string, string> | null => {
	const start = stderr.lastIndexOf('{');
	const end = stderr.lastIndexOf('}');
	if (start < 0 || end < start) return null;
	try {
		return JSON.parse(stderr.slice(start, end + 1)) as Record<string, string>;
	} catch {
		return null;
	}
};
