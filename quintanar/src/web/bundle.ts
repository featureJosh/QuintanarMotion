import {strFromU8, strToU8, unzipSync, zipSync} from 'fflate';
import type {Comment, CompositionDoc} from '../shared/types';
import {validateDoc} from './localdoc';

export type LocalBundle = {
	doc: CompositionDoc;
	comments: Comment[];
	assets: Record<string, Uint8Array>;
	fileName: string;
};

export const readBundle = async (file: File): Promise<LocalBundle> => {
	const files = unzipSync(new Uint8Array(await file.arrayBuffer()));
	const compJson = files['composition.json'];
	if (!compJson) throw new Error('This file has no composition.json, it is not a .qmotion bundle.');
	const doc = JSON.parse(strFromU8(compJson)) as CompositionDoc;
	validateDoc(doc);
	let comments: Comment[] = [];
	if (files['comments.json']) {
		try {
			const c = JSON.parse(strFromU8(files['comments.json']));
			if (Array.isArray(c)) comments = c as Comment[];
		} catch {
			comments = [];
		}
	}
	const assets: Record<string, Uint8Array> = {};
	for (const [path, data] of Object.entries(files)) {
		if (path.startsWith('assets/') && path.length > 'assets/'.length && !path.endsWith('/')) {
			assets[path.slice('assets/'.length)] = data;
		}
	}
	return {doc, comments, assets, fileName: file.name};
};

export const writeBundle = (
	doc: CompositionDoc,
	comments: Comment[],
	assets: Record<string, Uint8Array>,
): Uint8Array => {
	const files: Record<string, Uint8Array> = {
		'composition.json': strToU8(JSON.stringify(doc, null, 2)),
		'comments.json': strToU8(JSON.stringify(comments, null, 2)),
	};
	for (const [name, data] of Object.entries(assets)) files[`assets/${name}`] = data;
	// Media files are already compressed.
	return zipSync(files, {level: 0});
};
