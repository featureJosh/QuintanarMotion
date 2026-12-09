import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Editor} from './Editor';
import {Home, Login, Setup, pending} from './Pages';
import {useCloudStore, useLocalStore} from './store';
import {UNAUTHORIZED_EVENT, api, navigate, usePath} from './util';

const CloudEditor: React.FC<{slug: string}> = ({slug}) => <Editor store={useCloudStore(slug)} />;

const LocalEditor: React.FC = () => {
	const bundle = pending.bundle;
	useEffect(() => {
		if (!bundle) navigate('/', true);
	}, [bundle]);
	if (!bundle) return null;
	return <LocalInner bundle={bundle} />;
};
const LocalInner: React.FC<{bundle: NonNullable<typeof pending.bundle>}> = ({bundle}) => (
	<Editor store={useLocalStore(bundle)} localFileName={bundle.fileName} />
);

const App: React.FC = () => {
	const path = usePath();
	const [authed, setAuthed] = useState<boolean | null>(null);
	const [authKey, setAuthKey] = useState(0);

	useEffect(() => {
		const on = () => setAuthed(false);
		window.addEventListener(UNAUTHORIZED_EVENT, on);
		api('/api/compositions')
			.then(() => setAuthed(true))
			.catch(() => undefined);
		return () => window.removeEventListener(UNAUTHORIZED_EVENT, on);
	}, []);

	useEffect(() => {
		const first = path.split('/').filter(Boolean)[0];
		if (path === '/') document.title = 'QuintanarMotion';
		else if (first) document.title = `${first} - QuintanarMotion`;
	}, [path]);

	// /setup is plain help text: no login needed.
	if (path === '/setup') return <Setup />;
	if (authed === false) {
		return (
			<Login
				onDone={() => {
					setAuthed(true);
					setAuthKey((k) => k + 1);
				}}
			/>
		);
	}
	if (authed === null) return <div className="center-page muted">Loading...</div>;

	const first = path.split('/').filter(Boolean)[0] ?? '';
	if (first === '') return <Home key={authKey} />;
	if (first === '_local') return <LocalEditor />;
	if (!/^[a-z0-9-]+$/.test(first)) {
		return (
			<div className="center-page">
				<h2>Not found</h2>
				<a href="/" onClick={(e) => {e.preventDefault(); navigate('/');}}>Back to all compositions</a>
			</div>
		);
	}
	return <CloudEditor key={`${first}-${authKey}`} slug={first} />;
};

createRoot(document.getElementById('root') as HTMLElement).render(<App />);
