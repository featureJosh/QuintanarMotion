import React, {useEffect, useState} from 'react';
import type {CompositionSummary} from '../shared/types';
import {readBundle, type LocalBundle} from './bundle';
import {ConnectPanel} from './Panels';
import {api, ApiError, getName, navigate, setName, setPassword, slugify} from './util';

// Hand-off of a file opened from this device to the /_local route.
export const pending: {bundle: LocalBundle | null} = {bundle: null};

// ---- login -----------------------------------------------------------------------------

export const Login: React.FC<{onDone: () => void}> = ({onDone}) => {
	const [pw, setPw] = useState('');
	const [name, setNm] = useState(getName());
	const [err, setErr] = useState('');
	const [busy, setBusy] = useState(false);
	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		setErr('');
		try {
			await api('/api/login', {json: {password: pw, name: name.trim()}});
			setName(name.trim());
			setPassword(pw);
			onDone();
		} catch (e2) {
			setErr(e2 instanceof ApiError && e2.status === 401 ? 'Wrong password.' : (e2 as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="login-back">
			<form className="login" onSubmit={submit}>
				<h2>QuintanarMotion</h2>
				<p className="muted">Enter the password for this editor.</p>
				<label className="field wide">
					<span>Your name (shown to others and in the edit history)</span>
					<input value={name} onChange={(e) => setNm(e.target.value)} placeholder="Alice" autoFocus={!name} />
				</label>
				<label className="field wide">
					<span>Password</span>
					<input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus={!!name} />
				</label>
				{err && <div className="err">{err}</div>}
				<button className="primary" type="submit" disabled={busy || !pw || !name.trim()}>Log in</button>
			</form>
		</div>
	);
};

// ---- home --------------------------------------------------------------------------------

const PRESETS: [string, number, number][] = [
	['1920x1080 (landscape)', 1920, 1080],
	['1080x1920 (vertical)', 1080, 1920],
	['1080x1080 (square)', 1080, 1080],
];

// ---- invites -----------------------------------------------------------------------------

type InviteInfo = {token: string; name: string; createdAt: string};

const CopyButton: React.FC<{text: string}> = ({text}) => {
	const [done, setDone] = useState(false);
	return (
		<button
			className="small"
			onClick={() => {
				navigator.clipboard
					?.writeText(text)
					.then(() => {
						setDone(true);
						setTimeout(() => setDone(false), 1500);
					})
					.catch(() => window.prompt('Copy this link', text));
			}}
		>
			{done ? 'Copied' : 'Copy link'}
		</button>
	);
};

const InviteLinks: React.FC<{invite: InviteInfo}> = ({invite}) => {
	const link = `${window.location.origin}/join/${invite.token}`;
	return (
		<div className="invite-links">
			<div className="row wrap">
				<input className="invite-url" readOnly value={link} onFocus={(e) => e.target.select()} />
				<CopyButton text={link} />
			</div>
			<div className="row wrap">
				<a className="button" href={`/pack/${invite.token}/windows.zip`}>Download for Windows</a>
				<a className="button" href={`/pack/${invite.token}/mac.zip`}>Download for Mac</a>
			</div>
		</div>
	);
};

// Invites are only for people with the editor password; someone who joined through an invite gets a 403 and sees nothing.
const InviteCard: React.FC = () => {
	const [list, setList] = useState<InviteInfo[] | null>(null);
	const [hidden, setHidden] = useState(false);
	const [name, setNm] = useState('');
	const [fresh, setFresh] = useState<InviteInfo | null>(null);
	const [err, setErr] = useState('');
	const [busy, setBusy] = useState(false);
	const load = () =>
		api<InviteInfo[]>('/api/invites')
			.then((l) => setList(Array.isArray(l) ? l : []))
			.catch((e) => (e instanceof ApiError && e.status === 403 ? setHidden(true) : setErr((e as Error).message)));
	useEffect(() => {
		load();
	}, []);
	if (hidden) return null;
	const create = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		setErr('');
		try {
			const inv = await api<InviteInfo>('/api/invites', {json: {name: name.trim()}});
			setFresh(inv);
			setNm('');
			load();
		} catch (e2) {
			setErr((e2 as Error).message);
		} finally {
			setBusy(false);
		}
	};
	const revoke = async (inv: InviteInfo) => {
		if (!window.confirm(`Turn off the invite for ${inv.name}? Their link and their Claude setup stop working.`)) return;
		try {
			await api(`/api/invites/${encodeURIComponent(inv.token)}`, {method: 'DELETE'});
			if (fresh?.token === inv.token) setFresh(null);
			load();
		} catch (e) {
			setErr((e as Error).message);
		}
	};
	return (
		<section>
			<h2>Invite someone</h2>
			<div className="card invite-card">
				<p className="small-text">
					Make a personal link for someone. They need no password: the link opens the editor for them, and the download sets up the Claude app on
					their computer with one double-click. Send them the link and the download for their computer.
				</p>
				<form className="row wrap" onSubmit={create}>
					<label className="field">
						<span>Their name (shown on their edits)</span>
						<input value={name} onChange={(e) => setNm(e.target.value)} placeholder="Bob" />
					</label>
					<button className="primary" type="submit" disabled={busy || !name.trim()}>Create invite</button>
				</form>
				{err && <div className="err">{err}</div>}
				{fresh && (
					<div className="invite-fresh">
						<strong>Invite for {fresh.name}</strong>
						<InviteLinks invite={fresh} />
						<p className="muted small-text">
							On a Mac, the first time, they Control-click "Set up QuintanarMotion" and choose Open (the download includes a short how-to).
						</p>
					</div>
				)}
				{list && list.length > 0 && (
					<details className="invite-list">
						<summary>Existing invites ({list.length})</summary>
						{list.map((inv) => (
							<div key={inv.token} className="invite-row">
								<div className="row between">
									<span>
										<strong>{inv.name}</strong> <span className="muted small-text">since {new Date(inv.createdAt).toLocaleDateString()}</span>
									</span>
									<button className="danger small" onClick={() => revoke(inv)}>Revoke</button>
								</div>
								<InviteLinks invite={inv} />
							</div>
						))}
					</details>
				)}
			</div>
		</section>
	);
};

export const Home: React.FC = () => {
	const [list, setList] = useState<CompositionSummary[] | null>(null);
	const [me, setMe] = useState(getName());
	// People who came in through an invite link have a session cookie but no stored name yet.
	useEffect(() => {
		api<{name: string; authenticated: boolean}>('/api/me')
			.then((s) => {
				if (s.authenticated && s.name && s.name !== 'anonymous' && s.name !== getName()) {
					setName(s.name);
					setMe(s.name);
				}
			})
			.catch(() => undefined);
	}, []);
	const [err, setErr] = useState('');
	const [slug, setSlug] = useState('');
	const [title, setTitle] = useState('');
	const [preset, setPreset] = useState(0);
	const [fps, setFps] = useState(30);
	const [seconds, setSeconds] = useState(10);
	const [busy, setBusy] = useState(false);

	const load = () =>
		api<CompositionSummary[]>('/api/compositions')
			.then((l) => setList(Array.isArray(l) ? l : []))
			.catch((e: Error) => setErr(e.message));
	useEffect(() => {
		load();
	}, []);

	const create = async (e: React.FormEvent) => {
		e.preventDefault();
		const s = slugify(slug || title);
		if (!s) {
			setErr('Enter a name for the composition.');
			return;
		}
		setBusy(true);
		setErr('');
		try {
			const [, width, height] = PRESETS[preset];
			await api('/api/compositions', {
				json: {slug: s, title: title || s, width, height, fps, durationInFrames: Math.max(1, Math.round(fps * seconds))},
			});
			navigate(`/${s}`);
		} catch (e2) {
			setErr((e2 as Error).message);
		} finally {
			setBusy(false);
		}
	};

	const openLocal = async (f: File | undefined) => {
		if (!f) return;
		try {
			pending.bundle = await readBundle(f);
			navigate('/_local');
		} catch (e) {
			setErr(`Cannot open ${f.name}: ${(e as Error).message}`);
		}
	};

	const uploadCloud = async (f: File | undefined) => {
		if (!f) return;
		const s = slugify(window.prompt('Name (slug) for the cloud copy', slugify(f.name.replace(/\.qmotion$/i, ''))) ?? '');
		if (!s) return;
		const send = (overwrite: number) =>
			api(`/api/import?slug=${encodeURIComponent(s)}&overwrite=${overwrite}`, {
				method: 'POST',
				body: f,
				headers: {'Content-Type': 'application/zip'},
			});
		try {
			try {
				await send(0);
			} catch (e) {
				if (e instanceof ApiError && e.status === 409 && window.confirm(`"${s}" already exists. Replace it?`)) await send(1);
				else throw e;
			}
			navigate(`/${s}`);
		} catch (e) {
			setErr(`Upload failed: ${(e as Error).message}`);
		}
	};

	const remove = async (c: CompositionSummary) => {
		if (!window.confirm(`Delete "${c.title}"? It is moved to the trash folder on the host.`)) return;
		try {
			await api(`/api/c/${encodeURIComponent(c.slug)}`, {method: 'DELETE'});
			load();
		} catch (e) {
			setErr((e as Error).message);
		}
	};

	return (
		<div className="page">
			<header className="home-head">
				<h1>QuintanarMotion</h1>
				<span className="muted">Signed in as {me || 'unknown'}</span>
				<a href="/setup" onClick={(e) => {e.preventDefault(); navigate('/setup');}}>Connect an AI</a>
			</header>
			{err && <div className="err pad" onClick={() => setErr('')}>{err}</div>}
			<section>
				<h2>Compositions in the cloud</h2>
				{list === null && <div className="muted">Loading...</div>}
				{list && list.length === 0 && <div className="muted">None yet. Create one below.</div>}
				<div className="cards">
					{list?.map((c) => (
						<div key={c.slug} className="card">
							<a href={`/${c.slug}`} onClick={(e) => {e.preventDefault(); navigate(`/${c.slug}`);}}>
								<strong>{c.title}</strong>
								<div className="muted small-text">/{c.slug}</div>
								<div className="muted small-text">{c.width}x{c.height}, {c.fps} fps, {(c.durationInFrames / Math.max(1, c.fps)).toFixed(1)} s</div>
								<div className="muted small-text">Updated {new Date(c.updatedAt).toLocaleString()}</div>
								{c.openConflicts > 0 && <div className="badge warn">{c.openConflicts} conflict{c.openConflicts === 1 ? '' : 's'}</div>}
							</a>
							<button className="danger small" onClick={() => remove(c)}>Delete</button>
						</div>
					))}
				</div>
			</section>
			<section>
				<h2>New composition</h2>
				<form className="newform" onSubmit={create}>
					<label className="field"><span>Title</span><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="My video" /></label>
					<label className="field"><span>Address (slug)</span><input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder={slugify(title) || 'my-video'} /></label>
					<label className="field"><span>Size</span>
						<select value={preset} onChange={(e) => setPreset(Number(e.target.value))}>
							{PRESETS.map((p, i) => <option key={p[0]} value={i}>{p[0]}</option>)}
						</select>
					</label>
					<label className="field"><span>FPS</span><input type="number" min={1} max={120} value={fps} onChange={(e) => setFps(Number(e.target.value) || 30)} /></label>
					<label className="field"><span>Seconds</span><input type="number" min={1} value={seconds} onChange={(e) => setSeconds(Number(e.target.value) || 1)} /></label>
					<button className="primary" type="submit" disabled={busy}>Create</button>
				</form>
			</section>
			<section>
				<h2>Files on this device</h2>
				<div className="row wrap">
					<label className="button">
						Open from this device
						<input type="file" accept=".qmotion,application/zip" hidden onChange={(e) => {openLocal(e.target.files?.[0]); e.target.value = '';}} />
					</label>
					<label className="button">
						Upload to cloud
						<input type="file" accept=".qmotion,application/zip" hidden onChange={(e) => {uploadCloud(e.target.files?.[0]); e.target.value = '';}} />
					</label>
				</div>
				<p className="muted small-text">Opening from this device keeps the file in your browser: nothing is uploaded, and no one else can edit it.</p>
			</section>
			<InviteCard />
		</div>
	);
};

// ---- setup help ------------------------------------------------------------------------------

export const Setup: React.FC = () => {
	return (
		<div className="page">
			<header className="home-head">
				<h1>Connect an AI</h1>
				<a href="/" onClick={(e) => {e.preventDefault(); navigate('/');}}>Back to compositions</a>
			</header>
			<p>
				Any AI that speaks MCP can read and edit a composition here: Claude Code, Codex CLI, Gemini CLI and others. It edits as you, with
				the name you logged in with. Overlapping edits become conflicts that someone resolves in the editor.
			</p>
			<label className="field">
				<span>One line per computer; your name is filled in.</span>
			</label>
			<ConnectPanel />
			<p>
				Each composition also has its own Connect an AI tab in the editor. The AI instructions are at <a href="/skill.md">/skill.md</a>.
			</p>
		</div>
	);
};
