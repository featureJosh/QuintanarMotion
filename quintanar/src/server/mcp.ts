import type {IncomingMessage, ServerResponse} from 'node:http';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';
import type {Conflict, EditResult} from '../shared/types';
import {ANONYMOUS, NAME_HELP, type Identity} from './auth';
import {APP_VERSION} from './config';
import type {RenderService} from './render';
import {HttpError, type Store} from './store';
import {CONFLICT_GUIDE, DOC_SHAPE, OPS_GUIDE} from './text';

type Ctx = {store: Store; render: RenderService; id: Identity; defaultSlug: string | null; origin: string};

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
	const {store, render, id, defaultSlug, origin} = ctx;
	const server = new McpServer(
		{name: 'quintanar-motion', version: APP_VERSION},
		{
			instructions:
				`QuintanarMotion: a shared, self-hosted video editor (Remotion). ` +
				(defaultSlug ? `This endpoint is for composition "${defaultSlug}" (slug arguments default to it). ` : '') +
				`Workflow: get_composition -> edit_composition with baseRev -> preview_frame to check -> handle conflicts with the user -> add_comment saying what you changed. ` +
				`You are editing as "${id.name}".`,
		},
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

	// Wraps a handler: errors become isError text results.
	const tool = <S extends z.ZodRawShape>(
		name: string,
		description: string,
		shape: S,
		fn: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>,
	) => {
		server.registerTool(name, {description, inputSchema: shape}, (async (args: z.infer<z.ZodObject<S>>) => {
			try {
				return await fn(args);
			} catch (e) {
				return {content: [{type: 'text', text: `Error: ${(e as Error).message}`}], isError: true};
			}
		}) as never);
	};

	tool('list_compositions', 'List all compositions on this server (slug, title, size, fps, length, open conflicts).', {}, async () =>
		json(await store.list()),
	);

	tool(
		'create_composition',
		'Create a new, empty composition. Defaults: 1920x1080, 30 fps, 300 frames, background #000000. Slug: lowercase a-z, 0-9, "-".',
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

	tool(
		'get_composition',
		`Read a composition: returns {rev, doc, openConflicts, unresolvedComments}. Use rev as baseRev for edit_composition.\n${DOC_SHAPE}`,
		{slug: slugArg},
		async (a) => {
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
		},
	);

	tool(
		'edit_composition',
		`Change a composition with a batch of ops (one undoable, attributed edit). Read get_composition first.\n${OPS_GUIDE}\n${CONFLICT_GUIDE}\nItem/prop shapes: see get_composition. Example: {"baseRev":3,"message":"Bigger title","ops":[{"op":"set","path":["items","title1","props","fontSize"],"value":120}]}`,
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
		'Render one frame as a PNG image to check your edit visually. Frame numbers are absolute (0 .. durationInFrames-1). Rendering the first still can take a while (bundling).',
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

	tool('render_video', 'Queue an MP4 render of the composition as it is now. Returns a job; poll render_status.', {slug: slugArg}, async (a) => {
		const job = await render.queueRender(slugOf(a.slug), needName());
		return json(job, `Queued. Check render_status with jobId "${job.id}".`);
	});

	tool(
		'render_status',
		'Status of render jobs (newest first), or one job. Finished files download from /c/<slug>/renders/<file> (same auth).',
		{jobId: z.string().optional()},
		async (a) => {
			if (a.jobId) {
				const job = render.getJob(a.jobId);
				if (!job) throw new HttpError(404, `No render job "${a.jobId}"`);
				return json(job, job.file ? `Download: ${origin}/c/${job.slug}/renders/${job.file}` : undefined);
			}
			return json(render.listJobs().slice(0, 20));
		},
	);

	tool(
		'list_comments',
		'List comments of a composition (unresolved only unless includeResolved).',
		{slug: slugArg, includeResolved: z.boolean().optional()},
		async (a) => {
			const c = await store.need(slugOf(a.slug));
			return json(a.includeResolved ? c.comments : c.comments.filter((x) => !x.resolved));
		},
	);

	tool(
		'add_comment',
		'Add a comment (e.g. to say what you changed and why). Optionally attach it to an item and/or a frame.',
		{slug: slugArg, text: z.string(), itemId: z.string().optional(), frame: z.number().int().optional()},
		async (a) => json(await store.addComment(slugOf(a.slug), needName(), a), 'Comment added.'),
	);

	tool(
		'reply_comment',
		'Reply to a comment.',
		{slug: slugArg, commentId: z.string(), text: z.string()},
		async (a) => json(await store.replyComment(slugOf(a.slug), a.commentId, needName(), a.text), 'Reply added.'),
	);

	tool(
		'resolve_comment',
		'Mark a comment as resolved (when its request has been handled).',
		{slug: slugArg, commentId: z.string()},
		async (a) => json(await store.resolveComment(slugOf(a.slug), a.commentId, needName()), 'Resolved.'),
	);

	tool('list_conflicts', `List open conflicts of a composition.\n${CONFLICT_GUIDE}`, {slug: slugArg}, async (a) => {
		const c = await store.need(slugOf(a.slug));
		return c.conflicts.length === 0 ? text('No open conflicts.') : text(`${describeConflicts(c.conflicts)}\n${JSON.stringify(c.conflicts)}`);
	});

	tool(
		'resolve_conflict',
		`Resolve a conflict after asking the user which side to keep. choice: 'current' keeps what is in the doc, 'proposed' applies the held-back change, 'value' sets "value" at the conflict path (null deletes it).`,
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

	tool(
		'history',
		'Version history (newest first): commit, author, date, message. Use restore_version to go back.',
		{slug: slugArg, limit: z.number().int().min(1).max(200).optional()},
		async (a) => json((await store.history(slugOf(a.slug))).slice(0, a.limit ?? 30)),
	);

	tool(
		'restore_version',
		'Make the doc of an earlier commit the current doc (recorded as a new edit by you; nothing is lost). Ask the user first.',
		{slug: slugArg, commit: z.string()},
		async (a) => {
			const r = await store.restore(slugOf(a.slug), a.commit, needName());
			return text(`Restored. rev ${r.rev}.`);
		},
	);

	tool('list_assets', "List uploaded files of a composition. Use them in items as src 'asset:<name>'.", {slug: slugArg}, async (a) =>
		json(await store.listAssets(slugOf(a.slug))),
	);

	tool(
		'upload_asset',
		"Add a media file (image, video, audio, font) to a composition, from a public URL or base64. Then reference it as 'asset:<name>'.",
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
			return json(info, `Uploaded. Use src "asset:${info.name}".`);
		},
	);

	tool(
		'export_link',
		'Download URL of the composition as a .qmotion file (zip of composition.json, comments.json, assets/). Needs the same auth (Authorization header or &key=<password>).',
		{slug: slugArg},
		async (a) => {
			const c = await store.need(slugOf(a.slug));
			return text(`${origin}/api/c/${c.slug}/export  (add ?key=<password> if your client cannot send the Authorization header)`);
		},
	);

	tool(
		'import_composition',
		'Import a .qmotion file (from a URL or base64) as a cloud composition. Fails if the slug exists unless overwrite is true.',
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
