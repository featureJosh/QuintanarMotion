// Browser replacement for src/remotion/Three.tsx (swapped in by scripts/build-web.mjs, only for
// the web bundle): the 3D renderer (three.js + react-three-fiber, about 1 MB) is loaded the first
// time a 3D item is drawn. Server renders import the real module and are not affected.
import React, {Suspense} from 'react';
import type {ThreeBody as RealThreeBody} from '../remotion/Three';

const Lazy = React.lazy(() => import('../remotion/Three').then((m) => ({default: m.ThreeBody})));

export const ThreeBody: typeof RealThreeBody = (props) => (
	<Suspense fallback={null}>
		<Lazy {...props} />
	</Suspense>
);
