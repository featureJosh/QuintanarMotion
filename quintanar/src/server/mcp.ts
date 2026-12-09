import type {IncomingMessage, ServerResponse} from 'node:http';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';
import type {AssetEntry, BridgeJob, Conflict, EditResult} from '../shared/types';
import {ANONYMOUS, NAME_HELP, type Identity} from './auth';
import {BridgeUnavailable, type Bridges} from './bridges';
import {APP_VERSION} from './config';
import {INSTALLER_VERSION} from './installers';
import type {MediaService} from './media';
import type {RenderService} from './render';
import {HttpError, type Store} from './store';
import {GUIDE_VERSION, TOOL_TEXT, clientNotice, guideText, mcpInstructions} from './text';

type Ctx = {store: Store; render: RenderService; media: MediaService; bridges: Bridges; id: Identity; defaultSlug: string | null; origin: string};

const MAX_FETCH = 500 * 1024 * 1024;

const text = (t: string): CallToolResult => ({content: [{type: 'text', text: t}]});
const json = (v: unknown, lead?: string): CallToolResult =>
	text(`${lead ? `${lead}\n` : ''}${JSON.stringify(v)}`);

const short = (v: unknown) => {
	const s = JSON.stringify(v);
	return s === undefined ? 'nothing' : s.length > 300 ? `${s.slice(0, 300)}...` : s;
};

export const describeConflicts = (conflicts: Conflict[]) =>
	conflicts
		.map(
			(c) =>
				`- conflict ${c.id} at ${c.path.join('.')}: current = ${short(c.current.value)} (by ${c.current.author}, rev ${c.current.rev}); ` +
				`proposed = ${c.proposed.deleted ? 'delete it' : short(c.proposed.value)} (by ${c.proposed.author})`,
		)
		.join('\n');

export const describeEdit = (r: EditResult, total: number) => {
	const lines = [`rev ${r.rev}. Applied ${r.applied} of ${total} op(s).`];
	if (r.notes?.length) lines.push(`Notes: ${r.notes.join('; ')}`);
	if (r.conflicts.length > 0) {
		lines.push(
			`${r.conflicts.length} op(s) were held back as conflicts because someone else changed the same thing after your baseRev:`,
			describeConflicts(r.conflicts),
			'Show both sides to the user and ask which to keep, then call resolve_conflict (current / proposed / value). Do not re-send the same op to force it.',
		);
	}
	lines.push('Call get_composition again before your next edit (or use the new rev as baseRev if you did not get conflicts).');
	return lines.join('\n');
};

// One readable line per asset, for AIs placing clips.
export const describeAssets = (assets: AssetEntry[], fps: number) =>
	assets
		.map((a) => {
			const m = a.meta;
			const bits: string[] = [a.kind];
			if (m?.duration !== undefined) bits.push(`${m.duration} s = ${Math.round(m.duration * fps)} frames at ${fps} fps`);
			if (m?.width && m.height) bits.push(`${m.width}x${m.height}`);
			if (m?.fps) bits.push(`source ${m.fps} fps`);
			if (m && (m.kind === 'video' || m.kind === 'audio')) bits.push(m.hasAudio ? 'has audio' : 'no audio');
			if (m?.codec) bits.push(m.codec);
			const status = a.status === 'ready' ? '' : ` [${a.status}${a.error ? `: ${a.error}` : ''}]`;
			return `- asset:${a.name} (${bits.join(', ')}, ${Math.round(a.size / 1024)} KB)${status}`;
		})
		.join('\n');

const describeJob = (j: BridgeJob, statusTool: string) => {
	if (j.status === 'done') return `Done: ${j.what}. Saved as asset(s): ${j.asset}. Use src "asset:${j.asset?.split(', ')[0]}".`;
	if (j.status === 'failed') return `Failed: ${j.what}. ${j.error}`;
	return `Still running: ${j.what}. Call ${statusTool} with jobId "${j.id}" in a minute; the result is saved into the assets automatically.`;
};

const fetchBytes = async (url: string): Promise<Uint8Array> => {
	if (!/^https?:\/\//i.test(url)) throw new Error('url must be http(s)');
	const res = await fetch(url);
	if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
	const len = Number(res.headers.get('content-length') || 0);
	if (len > MAX_FETCH) throw new Error('file too large (max 500 MB)');
	const buf = new Uint8Array(await res.arrayBuffer());
	if (buf.byteLength > MAX_FETCH) throw new Error('file too large (max 500 MB)');
	return buf;
};

const buildServer = (ctx: Ctx) => {
	const {store, render, media, bridges, id, defaultSlug, origin} = ctx;
	const server = new McpServer(
		{name: 'quintanar-motion', version: APP_VERSION},
		{instructions: mcpInstructions({origin, name: id.name, slug: defaultSlug, installerVersion: INSTALLER_VERSION})},
	);

	const slugArg = z
		.string()
		.optional()
		.describe(defaultSlug ? `Composition slug (default "${defaultSlug}")` : 'Composition slug (see list_compositions)');

	const slugOf = (s: string | undefined) => {
		const slug = s || defaultSlug;
		if (!slug) throw new HttpError(400, 'slug is required (call list_compositions to see them)');
		return slug;
	};
	const needName = () => {
		if (id.name === ANONYMOUS) throw new HttpError(403, NAME_HELP);
		return id.name;
	};

	// Wraps a handler: errors become isError text results (bridge-not-running messages stay plain).
	const tool = <S extends z.ZodRawShape>(
		name: keyof typeof TOOL_TEXT,
		shape: S,
		fn: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>,
	) => {
		server.registerTool(name, {description: TOOL_TEXT[name], inputSchema: shape}, (async (args: z.infer<z.ZodObject<S>>) => {
			try {
				return await fn(args);
			} catch (e) {
				const msg = (e as Error).message;
				return {content: [{type: 'text', text: e instanceof BridgeUnavailable ? msg : `Error: ${msg}`}], isError: true};
			}
		}) as never);
	};

	tool('get_guide', {client_version: z.string().optional().describe('installer version from your quintanar-motion skill')}, async (a) =>
		text(`${clientNotice(origin, a.client_version, INSTALLER_VERSION, id.name)}\nGuide version ${GUIDE_VERSION}; server ${APP_VERSION}.\n\n${guideText(origin)}`),
	);

	tool('list_compositions', {}, async () => json(await store.list()));

	tool(
		'create_composition',
		{
			slug: z.string().describe('URL name, e.g. "launch-video"'),
			title: z.string().optional(),
			width: z.number().int().positive().optional(),
			height: z.number().int().positive().optional(),
			fps: z.number().positive().optional(),
			durationInFrames: z.number().int().positive().optional(),
			background: z.string().optional().describe('CSS color'),
		},
		async (a) => {
			const c = await store.create(a.slug, needName(), {...a, message: `Create ${a.slug}`});
			return json({slug: c.slug, rev: c.state.rev, url: `${origin}/${c.slug}`, mcp: `${origin}/${c.slug}/mcp`}, 'Created.');
		},
	);

	tool('get_composition', {slug: slugArg}, async (a) => {
		const c = await store.need(slugOf(a.slug));
		return json(
			{
				rev: c.state.rev,
				doc: c.state.doc,
				openConflicts: c.conflicts,
				unresolvedComments: c.comments.filter((x) => !x.resolved),
			},
			c.conflicts.length > 0
				? `There are ${c.conflicts.length} open conflict(s); tell the user and help resolve them (resolve_conflict).`
				: undefined,
		);
	});

	tool(
		'edit_composition',
		{
			slug: slugArg,
			baseRev: z.number().int().describe('rev you last read with get_composition'),
			message: z.string().describe('Short description of the change (becomes the history entry)'),
			ops: z
				.array(
					z.object({
						op: z.enum(['set', 'delete', 'add', 'remove', 'move']),
						path: z.array(z.union([z.string(), z.number()])).optional().describe('set/delete: path into the doc'),
						value: z.any().optional().describe('set: new value'),
						item: z.record(z.string(), z.any()).optional().describe('add: the full item'),
						id: z.string().optional().describe('remove/move: item id'),
						index: z.number().int().optional().describe('move/add: index in order (0 = bottom)'),
					}),
				)
				.min(1),
		},
		async (a) => {
			const r = await store.edit(slugOf(a.slug), {baseRev: a.baseRev, ops: a.ops, message: a.message}, needName());
			return text(`${describeEdit(r, a.ops.length)}\n${JSON.stringify(r)}`);
		},
	);

	tool(
		'preview_frame',
		{
			slug: slugArg,
			frame: z.number().int().min(0).describe('composition frame'),
			scale: z.number().min(0.1).max(1).optional().describe('image scale, default 0.5'),
		},
		async (a) => {
			const png = await render.still(slugOf(a.slug), a.frame, a.scale ?? 0.5);
			return {content: [{type: 'image', data: png.toString('base64'), mimeType: 'image/png'}]};
		},
	);

	tool(
		'render_video',
		{slug: slugArg, normalize: z.boolean().optional().describe('loudness-normalize to -14 LUFS when there is sound (default true)')},
		async (a) => {
			const job = await render.queueRender(slugOf(a.slug), needName(), {normalize: a.normalize});
			return json(job, `Queued. Check render_status with jobId "${job.id}".`);
		},
	);

	tool('render_status', {jobId: z.string().optional()}, async (a) => {
		if (a.jobId) {
			const job = render.getJob(a.jobId);
			if (!job) throw new HttpError(404, `No render job "${a.jobId}"`);
			const lines: string[] = [];
			if (job.file) lines.push(`Download: ${origin}/c/${job.slug}/renders/${job.file}`);
			if (job.loudness) {
				const l = job.loudness;
				lines.push(
					l.applied
						? `Loudness normalized: ${l.measured?.I} LUFS -> ${l.output?.I ?? l.target.I} LUFS (true peak ${l.output?.TP ?? '?'} dBTP).`
						: `Loudness not normalized: ${l.skipped}.`,
				);
			}
			return json(job, lines.join('\n') || undefined);
		}
		return json(render.listJobs().slice(0, 20));
	});

	tool('list_comments', {slug: slugArg, includeResolved: z.boolean().optional()}, async (a) => {
		const c = await store.need(slugOf(a.slug));
		return json(a.includeResolved ? c.comments : c.comments.filter((x) => !x.resolved));
	});

	tool('add_comment', {slug: slugArg, text: z.string(), itemId: z.string().optional(), frame: z.number().int().optional()}, async (a) =>
		json(await store.addComment(slugOf(a.slug), needName(), a), 'Comment added.'),
	);

	tool('reply_comment', {slug: slugArg, commentId: z.string(), text: z.string()}, async (a) =>
		json(await store.replyComment(slugOf(a.slug), a.commentId, needName(), a.text), 'Reply added.'),
	);

	tool('resolve_comment', {slug: slugArg, commentId: z.string()}, async (a) =>
		json(await store.resolveComment(slugOf(a.slug), a.commentId, needName()), 'Resolved.'),
	);

	tool('list_conflicts', {slug: slugArg}, async (a) => {
		const c = await store.need(slugOf(a.slug));
		return c.conflicts.length === 0 ? text('No open conflicts.') : text(`${describeConflicts(c.conflicts)}\n${JSON.stringify(c.conflicts)}`);
	});

	tool(
		'resolve_conflict',
		{
			slug: slugArg,
			conflictId: z.string(),
			choice: z.enum(['current', 'proposed', 'value']),
			value: z.any().optional().describe("for choice 'value'"),
		},
		async (a) => {
			const r = await store.resolve(slugOf(a.slug), a.conflictId, a.choice, a.value, needName());
			return text(`Resolved. rev ${r.rev}.`);
		},
	);

	tool('history', {slug: slugArg, limit: z.number().int().min(1).max(200).optional()}, async (a) =>
		json((await store.history(slugOf(a.slug))).slice(0, a.limit ?? 30)),
	);

	tool('restore_version', {slug: slugArg, commit: z.string()}, async (a) => {
		const r = await store.restore(slugOf(a.slug), a.commit, needName());
		return text(`Restored. rev ${r.rev}.`);
	});

	tool('list_assets', {slug: slugArg}, async (a) => {
		const slug = slugOf(a.slug);
		const c = await store.need(slug);
		const assets = await media.list(slug);
		if (assets.length === 0) return text('No assets yet. Add files with upload_asset (or generate_image / generate_video).');
		const busy = assets.some((x) => x.status === 'pending' || x.status === 'processing');
		return text(
			`${describeAssets(assets, c.state.doc.fps)}\n` +
				(busy ? 'Some files are still being processed; call list_assets again in a moment for their durations.\n' : '') +
				JSON.stringify(assets.map(({name, kind, size, status, meta}) => ({name, kind, size, status, meta}))),
		);
	});

	tool(
		'upload_asset',
		{
			slug: slugArg,
			name: z.string().describe('file name, e.g. logo.png'),
			url: z.string().optional(),
			base64: z.string().optional(),
		},
		async (a) => {
			const author = needName();
			if (!a.url && !a.base64) throw new HttpError(400, 'give url or base64');
			const data = a.url ? await fetchBytes(a.url) : new Uint8Array(Buffer.from(a.base64 as string, 'base64'));
			const info = await store.addAssetBytes(slugOf(a.slug), a.name, data, author);
			return json(info, `Uploaded. Use src "asset:${info.name}". Its duration/size appear in list_assets once processed.`);
		},
	);

	tool('export_link', {slug: slugArg}, async (a) => {
		const c = await store.need(slugOf(a.slug));
		return text(`${origin}/api/c/${c.slug}/export  (add ?key=<password> if your client cannot send the Authorization header)`);
	});

	tool(
		'import_composition',
		{
			slug: z.string().optional().describe('target slug (default: the slug inside the file)'),
			url: z.string().optional(),
			base64: z.string().optional(),
			overwrite: z.boolean().optional(),
		},
		async (a) => {
			const author = needName();
			if (!a.url && !a.base64) throw new HttpError(400, 'give url or base64');
			const data = a.url ? await fetchBytes(a.url) : new Uint8Array(Buffer.from(a.base64 as string, 'base64'));
			const r = await store.importZip(a.slug ?? null, data, a.overwrite ?? false, author);
			return json(r, r.created ? 'Imported as a new composition.' : 'Imported over the existing composition.');
		},
	);

	// ---- ComfyUI ----

	const waitArg = z.number().min(0).max(600).optional().describe('seconds to wait for the result before returning a job id (default 45)');

	tool('generate_status', {jobId: z.string().optional()}, async (a) => {
		if (a.jobId) {
			const j = bridges.jobs.get(a.jobId);
			if (!j) throw new HttpError(404, `No job "${a.jobId}"`);
			return json(j, describeJob(j, 'generate_status'));
		}
		const s = await bridges.comfy.status();
		const lines = [s.message];
		for (const w of s.workflows) lines.push(`- ${w.id} (${w.kind}, ${w.input} input): ${w.ready ? 'ready' : `not ready, missing ${w.missing.join(', ')}`}. ${w.description}`);
		const jobs = bridges.jobs.list('comfy').slice(0, 5);
		if (jobs.length) lines.push('Recent jobs:', ...jobs.map((j) => `- ${j.id} ${j.status}: ${j.what}${j.asset ? ` -> ${j.asset}` : ''}${j.error ? ` (${j.error})` : ''}`));
		return text(`${lines.join('\n')}\n${JSON.stringify({reachable: s.reachable, url: s.url, models: s.models})}`);
	});

	const genShape = {
		slug: slugArg,
		prompt: z.string().describe('what to generate; for video describe subject, motion, camera and light in detail'),
		negative: z.string().optional().describe('what to avoid (ignored by Flux)'),
		width: z.number().int().min(64).max(4096).optional(),
		height: z.number().int().min(64).max(4096).optional(),
		seed: z.number().int().min(0).optional(),
		workflow: z.string().optional().describe('workflow id from generate_status (default: the best ready one)'),
		name: z.string().optional().describe('asset file name (extension added automatically)'),
		wait: waitArg,
	};

	tool('generate_image', genShape, async (a) => {
		const job = await bridges.comfy.generate('image', slugOf(a.slug), needName(), {...a}, a.wait ?? 45);
		return json(job, describeJob(job, 'generate_status'));
	});

	tool(
		'generate_video',
		{
			...genShape,
			frames: z.number().int().min(1).max(1000).optional().describe('clip length in frames (rounded to what the model needs)'),
			fps: z.number().min(1).max(60).optional(),
			from_asset: z.string().optional().describe('animate this image asset (or the first frame of a video asset)'),
		},
		async (a) => {
			const job = await bridges.comfy.generate('video', slugOf(a.slug), needName(), {...a, fromAsset: a.from_asset}, a.wait ?? 45);
			return json(job, describeJob(job, 'generate_status'));
		},
	);

	// ---- Blender ----

	tool('blender_status', {jobId: z.string().optional()}, async (a) => {
		if (a.jobId) {
			const j = bridges.jobs.get(a.jobId);
			if (!j) throw new HttpError(404, `No job "${a.jobId}"`);
			return json(j, describeJob(j, 'blender_status'));
		}
		const s = await bridges.blender.status();
		return text(`${s.message} (port ${s.port})`);
	});

	tool('blender_start', {}, async () => {
		needName();
		const s = await bridges.blender.start();
		return text(`${s.message} (port ${s.port})`);
	});

	tool('blender_scene_info', {}, async () => json(await bridges.blender.sceneInfo()));

	tool('blender_run_python', {code: z.string().describe('Python using bpy; print() what you want back')}, async (a) => {
		needName();
		const out = await bridges.blender.runPython(a.code);
		return text(out ? `Output:\n${out}` : 'Ran (no output).');
	});

	tool(
		'blender_render_to_asset',
		{
			slug: slugArg,
			animation: z.boolean().optional().describe('true: render the frame range to MP4; false (default): a PNG of the current frame'),
			name: z.string().optional().describe('asset file name (extension added automatically)'),
			wait: waitArg,
		},
		async (a) => {
			const job = await bridges.blender.renderToAsset(slugOf(a.slug), needName(), {animation: a.animation, name: a.name}, a.wait ?? 45);
			return json(job, describeJob(job, 'blender_status'));
		},
	);

	return server;
};

// Stateless Streamable HTTP: one server + transport per POST.
export const handleMcp = async (req: IncomingMessage, res: ServerResponse, body: unknown, ctx: Ctx) => {
	if (req.method !== 'POST') {
		res.writeHead(405, {'Content-Type': 'application/json', Allow: 'POST'});
		res.end(JSON.stringify({jsonrpc: '2.0', error: {code: -32000, message: 'Method not allowed (stateless server: POST only).'}, id: null}));
		return;
	}
	const server = buildServer(ctx);
	const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
	res.on('close', () => {
		transport.close().catch(() => undefined);
		server.close().catch(() => undefined);
	});
	await server.connect(transport);
	await transport.handleRequest(req, res, body);
};
