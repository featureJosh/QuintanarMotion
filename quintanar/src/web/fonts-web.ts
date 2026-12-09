// Browser replacement for src/remotion/fonts.ts: loads Google Fonts from the
// Google Fonts CSS service instead of bundling every font module.
const SYSTEM = new Set(
	[
		'sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
		'arial', 'helvetica', 'times new roman', 'georgia', 'courier new', 'verdana',
		'tahoma', 'trebuchet ms', 'segoe ui', 'impact', 'comic sans ms', 'consolas',
	],
);

export const isGoogleFont = (family: string): boolean =>
	family.trim() !== '' && !SYSTEM.has(family.trim().toLowerCase());

const loads = new Map<string, Promise<void>>();
export const loadGoogleFont = (family: string, weight: number): Promise<void> => {
	const key = `${family.toLowerCase()}@${weight}`;
	const cached = loads.get(key);
	if (cached) return cached;
	const p = new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, 8000);
		const done = () => {
			clearTimeout(timer);
			resolve();
		};
		const link = document.createElement('link');
		link.rel = 'stylesheet';
		link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@${weight}&display=swap`;
		link.onerror = done;
		link.onload = () => {
			document.fonts
				.load(`${weight} 16px "${family}"`)
				.then(done, done);
		};
		document.head.appendChild(link);
	});
	loads.set(key, p);
	return p;
};
