import {useEffect, useState} from 'react';
import {continueRender, delayRender} from 'remotion';
import {isGoogleFont, loadGoogleFont} from './fonts';

// Resolves when the font (if it is a Google Font) is loaded and the document's fonts are settled.
export const fontSettled = (family: string | undefined, weight: number): Promise<void> =>
	Promise.resolve(typeof family === 'string' && isGoogleFont(family) ? loadGoogleFont(family, weight) : undefined)
		.then(() => document.fonts?.ready)
		.then(
			() => undefined,
			() => undefined,
		);

// Holds the render until a Google Font is loaded.
export const useGoogleFont = (family: string | undefined, weight: number) => {
	const isGoogle = typeof family === 'string' && isGoogleFont(family);
	const [handle] = useState(() =>
		isGoogle ? delayRender(`font ${family}`, {timeoutInMilliseconds: 30000}) : null,
	);
	useEffect(() => {
		if (handle === null || !family) return;
		loadGoogleFont(family, weight).finally(() => {
			try {
				continueRender(handle);
			} catch {
				// already continued
			}
		});
	}, [handle, family, weight]);
};
