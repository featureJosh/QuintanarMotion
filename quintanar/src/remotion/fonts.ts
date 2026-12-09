// Google Font loading for the Remotion bundle (server renders). The browser app
// swaps this module for src/web/fonts-web.ts at build time so that the roughly
// 1500 font modules of @remotion/google-fonts are not shipped to every browser.
import {getAvailableFonts} from '@remotion/google-fonts';

let index: Map<string, () => Promise<unknown>> | null = null;
const getIndex = () => {
	if (!index) {
		index = new Map();
		for (const f of getAvailableFonts()) index.set(f.fontFamily.toLowerCase(), f.load);
	}
	return index;
};

export const isGoogleFont = (family: string): boolean => getIndex().has(family.toLowerCase());

const loads = new Map<string, Promise<void>>();
export const loadGoogleFont = (family: string, weight: number): Promise<void> => {
	const key = `${family.toLowerCase()}@${weight}`;
	const cached = loads.get(key);
	if (cached) return cached;
	const loader = getIndex().get(family.toLowerCase());
	const p = (async () => {
		if (!loader) return;
		const mod = (await loader()) as {
			loadFont: (
				style?: string,
				options?: Record<string, unknown>,
			) => {waitUntilDone: () => Promise<unknown>};
		};
		try {
			await mod.loadFont('normal', {weights: [String(weight)], subsets: ['latin']}).waitUntilDone();
		} catch {
			await mod.loadFont('normal').waitUntilDone();
		}
	})().catch(() => undefined);
	loads.set(key, p);
	return p;
};
