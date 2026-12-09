import {applyOps, validateDoc as validateProblems} from '../shared/doc';
import type {CompositionDoc, Op} from '../shared/types';

// LOCAL mode (no server): the same pure op logic the server uses.

export const validateDoc = (doc: unknown): void => {
	const problems = validateProblems(doc);
	if (problems.length > 0) throw new Error(problems.slice(0, 5).join('; '));
};

export const applyOpsLocal = (doc: CompositionDoc, ops: Op[]): CompositionDoc => {
	const next = applyOps(doc, ops);
	validateDoc(next);
	return next;
};
