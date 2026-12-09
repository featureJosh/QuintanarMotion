import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {strFromU8, strToU8, unzipSync, zipSync, type Zippable} from 'fflate';
import {
	createEmptyDoc,
	processEdit,
	replaceDoc,
	resolveConflict,
	slugProblem,
	validateDoc,
	type DocState,
} from '../shared/doc';
import type {
	AssetInfo,
	Comment,
	CompositionDoc,
	CompositionSummary,
	Conflict,
	EditResult,
	HistoryEntry,
	PathRevs,
} from '../shared/types';
import type {EventHub} from './events';
import {git, gitCommitAll, gitInit, isCommitId} from './git';

export class HttpError extends Error {
	constructor(public status: number, message: string) {
		super(message);
	}
}

export type Comp = {
	slug: string;
	dir: string;
	state: DocState;
	comments: Comment[];
	conflicts: Conflict[];
	updatedAt: string;
	queue: Promise<unknown>;
};

const STATE_FILE = '.qmotion-state.json';
const REPO_GITIGNORE = 'renders/\n.qmotion-state.json\n*.tmp\n';
const DEVICE_NAMES = /^(con|nul|aux|prn|com[0-9]|lpt[0-9])$/i;

export const newId = () => crypto.randomBytes(6).toString('base64url');
const now = () => new Date().toISOString();

// Asset file names: basename only, safe on Windows, no leading dot.
export const assetNameProblem = (name: string): string | null => {
	if (!name) return 'name is required';
	if (name !== path.basename(name) || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) return `"${name}" is not a plain file name`;
	if (name.startsWith('.') || name.endsWith('.') || name.endsWith(' ')) return `"${name}" must not start or end with a dot or space`;
	if (name.length > 128) return 'file name too long (max 128)';
	if (DEVICE_NAMES.test(name.split('.')[0])) return `"${name}" is a reserved name on Windows`;
	return null;
};

const writeJson = async (file: string, value: unknown) => {
	const tmp = `${file}.${process.pid}.tmp`;
	await fsp.writeFile(tmp, JSON.stringify(value, null, '\t') + '\n');
	await fsp.rename(tmp, file);
};

const readJson = async <T>(file: string, fallback: T): Promise<T> => {
	try {
		return JSON.parse(await fsp.readFile(file, 'utf8')) as T;
	} catch {
		return fallback;
	}
};

export class Store {
	private comps = new Map<string, Promise<Comp | null>>();
	private creating = new Set<string>();
	// Called after files were added to a composition's assets (upload, import). Set by MediaService.
	onAssetsChanged: ((slug: string) => void) | null = null;

	constructor(public dataDir: string, private hub: EventHub) {}

	private assetsChanged(slug: string) {
		try {
			this.onAssetsChanged?.(slug);
		} catch {
			// processing is best effort
		}
	}

	dirOf(slug: string) {
		return path.join(this.dataDir, slug);
	}

	// ---- loading -------------------------------------------------------------

	get(slug: string): Promise<Comp | null> {
		if (slugProblem(slug)) return Promise.resolve(null);
		let p = this.comps.get(slug);
		if (!p) {
			p = this.load(slug);
			this.comps.set(slug, p);
			p.then(
				(c) => {
					if (!c) this.comps.delete(slug);
				},
				() => this.comps.delete(slug),
			);
		}
		return p;
	}

	async need(slug: string): Promise<Comp> {
		const c = await this.get(slug);
		if (!c) throw new HttpError(404, `No composition "${slug}". Use list_compositions / GET /api/compositions to see what exists.`);
		return c;
	}

	private async load(slug: string): Promise<Comp | null> {
		const dir = this.dirOf(slug);
		const docFile = path.join(dir, 'composition.json');
		if (!fs.existsSync(docFile)) return null;
		const doc = await readJson<CompositionDoc | null>(docFile, null);
		if (!doc) throw new HttpError(500, `composition.json of "${slug}" cannot be read`);
		doc.slug = slug;
		const saved = await readJson<{rev?: number; pathRevs?: PathRevs} | null>(path.join(dir, STATE_FILE), null);
		let rev = saved?.rev;
		if (typeof rev !== 'number') {
			rev = Number((await git(dir, ['rev-list', '--count', 'HEAD']).catch(() => '0')).trim()) || 0;
		}
		const lastCommit = (await git(dir, ['log', '-1', '--format=%aI']).catch(() => '')).trim();
		const updatedAt = lastCommit ? new Date(lastCommit).toISOString() : now();
		return {
			slug,
			dir,
			state: {doc, rev, pathRevs: saved?.pathRevs ?? {}},
			comments: await readJson<Comment[]>(path.join(dir, 'comments.json'), []),
			conflicts: await readJson<Conflict[]>(path.join(dir, 'conflicts.json'), []),
			updatedAt,
			queue: Promise.resolve(),
		};
	}

	// Runs `fn` after every earlier write of this composition.
	private run<T>(c: Comp, fn: () => Promise<T>): Promise<T> {
		const p = c.queue.then(fn);
		c.queue = p.catch(() => undefined);
		return p;
	}

	// Writes the files of the next state, commits, then swaps it in and broadcasts.
	private async commit(
		c: Comp,
		next: {state?: DocState; comments?: Comment[]; conflicts?: Conflict[]},
		author: string,
		message: string,
	) {
		const state = next.state ?? c.state;
		const comments = next.comments ?? c.comments;
		const conflicts = next.conflicts ?? c.conflicts;
		if (next.state) await writeJson(path.join(c.dir, 'composition.json'), state.doc);
		if (next.comments) await writeJson(path.join(c.dir, 'comments.json'), comments);
		if (next.conflicts) await writeJson(path.join(c.dir, 'conflicts.json'), conflicts);
		await gitCommitAll(c.dir, author, message);
		await writeJson(path.join(c.dir, STATE_FILE), {rev: state.rev, pathRevs: state.pathRevs});
		const docChanged = next.state && next.state.rev !== c.state.rev;
		c.state = state;
		c.comments = comments;
		c.conflicts = conflicts;
		c.updatedAt = now();
		if (docChanged) this.hub.broadcast(c.slug, {type: 'doc', rev: state.rev, doc: state.doc, author, message});
		if (next.comments) this.hub.broadcast(c.slug, {type: 'comments', comments});
		if (next.conflicts) this.hub.broadcast(c.slug, {type: 'conflicts', conflicts});
	}

	// ---- compositions --------------------------------------------------------

	async list(): Promise<CompositionSummary[]> {
		const entries = await fsp.readdir(this.dataDir, {withFileTypes: true}).catch(() => []);
		const out: CompositionSummary[] = [];
		for (const e of entries) {
			if (!e.isDirectory() || e.name.startsWith('.')) continue;
			const c = await this.get(e.name).catch(() => null);
			if (!c) continue;
			const d = c.state.doc;
			out.push({
				slug: c.slug,
				title: d.title,
				width: d.width,
				height: d.height,
				fps: d.fps,
				durationInFrames: d.durationInFrames,
				updatedAt: c.updatedAt,
				openConflicts: c.conflicts.length,
			});
		}
		return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	// Creates a new composition folder + git repo with `doc` (or an empty doc).
	async create(
		slug: string,
		author: string,
		opts: {doc?: CompositionDoc; comments?: Comment[]; assets?: Record<string, Uint8Array>; message?: string; title?: string; width?: number; height?: number; fps?: number; durationInFrames?: number; background?: string},
	): Promise<Comp> {
		const sp = slugProblem(slug);
		if (sp) throw new HttpError(400, sp);
		if (this.creating.has(slug) || (await this.get(slug))) throw new HttpError(409, `Composition "${slug}" already exists`);
		this.creating.add(slug);
		try {
			const doc: CompositionDoc = opts.doc
				? {...opts.doc, slug}
				: createEmptyDoc({
						slug,
						title: typeof opts.title === 'string' && opts.title.trim() ? opts.title.trim() : undefined,
						width: opts.width,
						height: opts.height,
						fps: opts.fps,
						durationInFrames: opts.durationInFrames,
						background: opts.background,
					});
			const errs = validateDoc(doc);
			if (errs.length > 0) throw new HttpError(400, `Invalid composition: ${errs.join('; ')}`);
			const dir = this.dirOf(slug);
			try {
				await fsp.mkdir(dir);
			} catch {
				throw new HttpError(409, `Folder for "${slug}" already exists`);
			}
			try {
				await fsp.mkdir(path.join(dir, 'assets'));
				await fsp.mkdir(path.join(dir, 'renders'));
				await fsp.writeFile(path.join(dir, '.gitignore'), REPO_GITIGNORE);
				await fsp.writeFile(path.join(dir, 'assets', '.gitkeep'), '');
				for (const [name, data] of Object.entries(opts.assets ?? {})) {
					await fsp.writeFile(path.join(dir, 'assets', name), data);
				}
				await writeJson(path.join(dir, 'composition.json'), doc);
				await writeJson(path.join(dir, 'comments.json'), opts.comments ?? []);
				await writeJson(path.join(dir, 'conflicts.json'), []);
				await gitInit(dir);
				await gitCommitAll(dir, author, opts.message ?? `Create ${slug}`);
				await writeJson(path.join(dir, STATE_FILE), {rev: 0, pathRevs: {}});
			} catch (e) {
				await fsp.rm(dir, {recursive: true, force: true}).catch(() => undefined);
				throw e;
			}
			this.comps.delete(slug);
			return await this.need(slug);
		} finally {
			this.creating.delete(slug);
		}
	}

	async remove(slug: string) {
		const c = await this.need(slug);
		await this.run(c, async () => {
			const trash = path.join(this.dataDir, '.trash');
			await fsp.mkdir(trash, {recursive: true});
			const stamp = new Date().toISOString().replace(/[:.]/g, '-');
			await fsp.rename(c.dir, path.join(trash, `${slug}-${stamp}`));
			this.comps.delete(slug);
			this.hub.closeAll(slug);
		});
	}

	// ---- edits ---------------------------------------------------------------

	async edit(slug: string, req: {baseRev: unknown; ops: unknown; message?: unknown}, author: string): Promise<EditResult> {
		const c = await this.need(slug);
		return this.run(c, async () => {
			const out = processEdit(c.state, req, author, {now: now(), newId});
			if (!out.ok) throw new HttpError(400, out.error);
			const message = typeof req.message === 'string' && req.message.trim() ? req.message.trim() : 'Edit';
			const conflicts = out.result.conflicts.length > 0 ? [...c.conflicts, ...out.result.conflicts] : undefined;
			if (out.changed || conflicts) {
				await this.commit(
					c,
					{state: out.changed ? out.state : undefined, conflicts},
					author,
					out.changed ? message : `Held back as conflicts: ${message}`,
				);
			}
			return out.result;
		});
	}

	async resolve(slug: string, conflictId: string, choice: unknown, value: unknown, author: string): Promise<EditResult> {
		const c = await this.need(slug);
		return this.run(c, async () => {
			const conflict = c.conflicts.find((x) => x.id === conflictId);
			if (!conflict) throw new HttpError(404, `No open conflict "${conflictId}" (it may already be resolved)`);
			if (choice !== 'current' && choice !== 'proposed' && choice !== 'value') {
				throw new HttpError(400, "choice must be 'current', 'proposed' or 'value'");
			}
			const out = resolveConflict(c.state, conflict, choice, value, author);
			if (!out.ok) throw new HttpError(400, out.error);
			const conflicts = c.conflicts.filter((x) => x.id !== conflictId);
			await this.commit(
				c,
				{state: out.changed ? out.state : undefined, conflicts},
				author,
				`Resolve conflict at ${conflict.path.join('.')}: keep ${choice}`,
			);
			return {rev: c.state.rev, applied: out.changed ? 1 : 0, conflicts: []};
		});
	}

	// ---- comments ------------------------------------------------------------

	async addComment(slug: string, author: string, body: {text?: unknown; itemId?: unknown; frame?: unknown}): Promise<Comment> {
		const c = await this.need(slug);
		if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'text is required');
		const comment: Comment = {id: newId(), author, text: body.text.trim().slice(0, 4000), createdAt: now()};
		if (typeof body.itemId === 'string' && body.itemId) comment.itemId = body.itemId;
		if (typeof body.frame === 'number' && Number.isFinite(body.frame)) comment.frame = Math.round(body.frame);
		return this.run(c, async () => {
			await this.commit(c, {comments: [...c.comments, comment]}, author, `Comment: ${comment.text.slice(0, 60)}`);
			return comment;
		});
	}

	async replyComment(slug: string, id: string, author: string, text: unknown): Promise<Comment> {
		const c = await this.need(slug);
		if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text is required');
		return this.run(c, async () => {
			const old = c.comments.find((x) => x.id === id);
			if (!old) throw new HttpError(404, `No comment "${id}"`);
			const updated: Comment = {...old, replies: [...(old.replies ?? []), {author, text: text.trim().slice(0, 4000), createdAt: now()}]};
			await this.commit(c, {comments: c.comments.map((x) => (x.id === id ? updated : x))}, author, `Reply to comment ${id}`);
			return updated;
		});
	}

	async resolveComment(slug: string, id: string, author: string, resolved = true): Promise<Comment> {
		const c = await this.need(slug);
		return this.run(c, async () => {
			const old = c.comments.find((x) => x.id === id);
			if (!old) throw new HttpError(404, `No comment "${id}"`);
			const updated: Comment = {...old, resolved};
			await this.commit(c, {comments: c.comments.map((x) => (x.id === id ? updated : x))}, author, `${resolved ? 'Resolve' : 'Reopen'} comment ${id}`);
			return updated;
		});
	}

	// ---- history -------------------------------------------------------------

	async history(slug: string): Promise<HistoryEntry[]> {
		const c = await this.need(slug);
		const out = await git(c.dir, ['log', '-n', '200', '--format=%H%x1f%an%x1f%aI%x1f%s%x1e']);
		return out
			.split('\x1e')
			.map((s) => s.trim())
			.filter(Boolean)
			.map((rec) => {
				const [commit, author, date, message] = rec.split('\x1f');
				return {commit, author, date: new Date(date).toISOString(), message};
			});
	}

	async docAt(slug: string, commit: string): Promise<CompositionDoc> {
		const c = await this.need(slug);
		if (!isCommitId(commit)) throw new HttpError(400, 'commit must be a commit id (hex) from history');
		try {
			const text = await git(c.dir, ['show', `${commit}:composition.json`]);
			return JSON.parse(text) as CompositionDoc;
		} catch {
			throw new HttpError(404, `No version "${commit}" in the history of "${slug}"`);
		}
	}

	async restore(slug: string, commit: string, author: string): Promise<EditResult> {
		const c = await this.need(slug);
		const old = await this.docAt(slug, commit);
		return this.run(c, async () => {
			const out = replaceDoc(c.state, old, author);
			if (!out.ok) throw new HttpError(400, `That version cannot be restored: ${out.error}`);
			if (out.changed) await this.commit(c, {state: out.state}, author, `Restore version ${commit.slice(0, 8)}`);
			return out.result;
		});
	}

	// ---- assets --------------------------------------------------------------

	async listAssets(slug: string): Promise<AssetInfo[]> {
		const c = await this.need(slug);
		const dir = path.join(c.dir, 'assets');
		const entries = await fsp.readdir(dir, {withFileTypes: true}).catch(() => []);
		const out: AssetInfo[] = [];
		for (const e of entries) {
			if (!e.isFile() || e.name.startsWith('.') || e.name.endsWith('.tmp')) continue;
			const st = await fsp.stat(path.join(dir, e.name));
			out.push({name: e.name, size: st.size, url: `/c/${slug}/assets/${encodeURIComponent(e.name)}`});
		}
		return out.sort((a, b) => a.name.localeCompare(b.name));
	}

	assetPath(c: Comp, name: string): string | null {
		if (assetNameProblem(name)) return null;
		return path.join(c.dir, 'assets', name);
	}

	// Moves an already written temp file into assets/ and commits it.
	async addAssetFile(slug: string, name: string, tmpFile: string, author: string): Promise<AssetInfo> {
		const c = await this.need(slug);
		const problem = assetNameProblem(name);
		if (problem) throw new HttpError(400, problem);
		return this.run(c, async () => {
			const dest = path.join(c.dir, 'assets', name);
			await fsp.rename(tmpFile, dest);
			await this.commit(c, {}, author, `Upload asset ${name}`);
			const st = await fsp.stat(dest);
			return {name, size: st.size, url: `/c/${slug}/assets/${encodeURIComponent(name)}`};
		}).then((info) => {
			this.assetsChanged(slug);
			return info;
		});
	}

	async addAssetBytes(slug: string, name: string, data: Uint8Array, author: string): Promise<AssetInfo> {
		const c = await this.need(slug);
		const problem = assetNameProblem(name);
		if (problem) throw new HttpError(400, problem);
		const tmp = path.join(c.dir, 'assets', `${newId()}.upload.tmp`);
		await fsp.writeFile(tmp, data);
		return this.addAssetFile(slug, name, tmp, author);
	}

	// ---- .qmotion ------------------------------------------------------------

	async exportZip(slug: string): Promise<Uint8Array> {
		const c = await this.need(slug);
		const files: Zippable = {
			'composition.json': strToU8(JSON.stringify(c.state.doc, null, '\t')),
			'comments.json': strToU8(JSON.stringify(c.comments, null, '\t')),
		};
		for (const a of await this.listAssets(slug)) {
			files[`assets/${a.name}`] = [new Uint8Array(await fsp.readFile(path.join(c.dir, 'assets', a.name))), {level: 0}];
		}
		return zipSync(files, {level: 6});
	}

	// Imports a .qmotion. New slug -> new composition; existing slug needs overwrite.
	async importZip(slug: string | null, data: Uint8Array, overwrite: boolean, author: string): Promise<{slug: string; created: boolean; rev: number}> {
		let entries: Record<string, Uint8Array>;
		try {
			entries = unzipSync(data);
		} catch {
			throw new HttpError(400, 'Not a valid .qmotion (zip) file');
		}
		const docBytes = entries['composition.json'];
		if (!docBytes) throw new HttpError(400, '.qmotion has no composition.json');
		let doc: CompositionDoc;
		let comments: Comment[] = [];
		try {
			doc = JSON.parse(strFromU8(docBytes));
			if (entries['comments.json']) comments = JSON.parse(strFromU8(entries['comments.json']));
		} catch {
			throw new HttpError(400, 'composition.json or comments.json in the .qmotion is not valid JSON');
		}
		if (!Array.isArray(comments)) comments = [];
		const target = slug || doc.slug;
		const sp = slugProblem(target);
		if (sp) throw new HttpError(400, sp);
		const assets: Record<string, Uint8Array> = {};
		for (const [name, bytes] of Object.entries(entries)) {
			if (!name.startsWith('assets/') || name.endsWith('/')) continue;
			const base = name.slice('assets/'.length);
			if (base.includes('/') || assetNameProblem(base)) continue;
			assets[base] = bytes;
		}
		const existing = await this.get(target);
		if (!existing) {
			const c = await this.create(target, author, {doc: {...doc, slug: target}, comments, assets, message: `Import ${target}`});
			this.assetsChanged(target);
			return {slug: target, created: true, rev: c.state.rev};
		}
		if (!overwrite) throw new HttpError(409, `Composition "${target}" already exists; pass overwrite=1 or pick another slug`);
		return this.run(existing, async () => {
			const out = replaceDoc(existing.state, doc, author);
			if (!out.ok) throw new HttpError(400, out.error);
			for (const [name, bytes] of Object.entries(assets)) {
				await fsp.writeFile(path.join(existing.dir, 'assets', name), bytes);
			}
			await this.commit(existing, {state: out.changed ? out.state : undefined, comments}, author, `Import over ${target}`);
			return {slug: target, created: false, rev: existing.state.rev};
		}).then((r) => {
			this.assetsChanged(target);
			return r;
		});
	}
}
