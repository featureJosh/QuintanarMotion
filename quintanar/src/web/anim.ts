import type {Item, Keyframe} from '../shared/types';

// One animation of an item (or of a 3D object inside a three item), as the timeline
// and the properties panel both see it.
export type Lane = {
	id: string; // 'a:<animId>' or 'o:<objectId>:<animId>'
	label: string;
	path: string[]; // path of the animation object in the doc
	property: string;
	keyframes: Keyframe[];
};

// Selected keyframe (index -1 = the animation only).
export type KfSel = {laneId: string; index: number} | null;

export const lanesOf = (item: Item): Lane[] => {
	const out: Lane[] = [];
	for (const [aid, a] of Object.entries(item.animations ?? {})) {
		if (!a || typeof a !== 'object') continue;
		out.push({
			id: `a:${aid}`,
			label: String(a.property),
			path: ['items', item.id, 'animations', aid],
			property: String(a.property),
			keyframes: Array.isArray(a.keyframes) ? a.keyframes : [],
		});
	}
	if (item.type === 'three') {
		for (const [oid, o] of Object.entries(item.props?.objects ?? {})) {
			for (const [aid, a] of Object.entries(o?.animations ?? {})) {
				if (!a || typeof a !== 'object') continue;
				out.push({
					id: `o:${oid}:${aid}`,
					label: `${oid} ${a.property}`,
					path: ['items', item.id, 'props', 'objects', oid, 'animations', aid],
					property: String(a.property),
					keyframes: Array.isArray(a.keyframes) ? a.keyframes : [],
				});
			}
		}
	}
	return out;
};

export const byFrame = (kfs: Keyframe[]): Keyframe[] => kfs.slice().sort((a, b) => a.frame - b.frame);
