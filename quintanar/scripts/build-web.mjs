// Bundles the browser app (src/web/main.tsx) into dist/web/: index.html, app.js (ES module entry),
// chunk-*.js (lazy parts such as the 3D renderer) and app.css.
import {build} from 'esbuild';
import {copyFileSync, mkdirSync, readdirSync, rmSync, statSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'web');

rmSync(out, {recursive: true, force: true});
mkdirSync(out, {recursive: true});

await build({
	entryPoints: {app: join(root, 'src/web/main.tsx')},
	bundle: true,
	minify: true,
	format: 'esm',
	splitting: true,
	chunkNames: 'chunk-[hash]',
	target: 'es2022',
	platform: 'browser',
	jsx: 'automatic',
	outdir: out,
	plugins: [
		{
			// Do not ship all @remotion/google-fonts modules to the browser.
			name: 'web-fonts',
			setup(b) {
				b.onResolve({filter: /(^|\/)fonts$/}, (args) =>
					args.importer.replace(/\\/g, '/').includes('/src/remotion/')
						? {path: join(root, 'src/web/fonts-web.ts')}
						: undefined,
				);
			},
		},
		{
			// Load the 3D renderer lazily in the browser: Renderer.tsx's './Three' import is swapped
			// for a React.lazy wrapper. Only this web bundle is affected; renders on the server use
			// src/remotion/Three.tsx directly. The wrapper's own import of the real module is left alone.
			name: 'lazy-three',
			setup(b) {
				b.onResolve({filter: /^\.\/Three$/}, (args) =>
					args.importer.replace(/\\/g, '/').endsWith('/src/remotion/Renderer.tsx')
						? {path: join(root, 'src/web/three-lazy.tsx')}
						: undefined,
				);
			},
		},
	],
	define: {'process.env.NODE_ENV': '"production"'},
	logLevel: 'warning',
	legalComments: 'none',
});

copyFileSync(join(root, 'src/web/index.html'), join(out, 'index.html'));
copyFileSync(join(root, 'src/web/app.css'), join(out, 'app.css'));

for (const f of readdirSync(out).sort()) {
	console.log(`dist/web/${f}  ${(statSync(join(out, f)).size / 1024).toFixed(0)} KB`);
}
