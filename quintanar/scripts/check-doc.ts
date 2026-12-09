// Self-check for src/shared/doc.ts. Run: npx tsx scripts/check-doc.ts
import {createEmptyDoc, itemStart, processEdit, resolveConflict, replaceDoc, validateDoc, type DocState} from '../src/shared/doc';
import type {Conflict, Item} from '../src/shared/types';
import {sampleDoc} from '../src/remotion/sample';

let failures = 0;
let n = 0;
const check = (name: string, cond: boolean, detail?: unknown) => {
	n++;
	if (cond) {
		console.log(`ok   ${name}`);
	} else {
		failures++;
		console.log(`FAIL ${name}`, detail === undefined ? '' : JSON.stringify(detail, null, 1));
	}
};

let counter = 0;
const idt = () => ({now: '2026-01-01T00:00:00.000Z', newId: () => `c${++counter}`});

const text = (id: string, t: string): Item => ({
	id,
	type: 'text',
	from: 0,
	durationInFrames: 60,
	layout: {x: 0, y: 0, width: 400, height: 100},
	props: {text: t},
});

const edit = (s: DocState, author: string, baseRev: number, ops: unknown[]) => {
	const out = processEdit(s, {baseRev, ops, message: `${author} edit`}, author, idt());
	if (!out.ok) throw new Error(`unexpected rejection: ${out.error}`);
	return out;
};

// Setup: Alice adds two items (rev 1).
let s: DocState = {doc: createEmptyDoc({slug: 'demo'}), rev: 0, pathRevs: {}};
check('empty doc is valid', validateDoc(s.doc).length === 0, validateDoc(s.doc));
let o = edit(s, 'Alice', 0, [
	{op: 'add', item: text('a', 'Hello')},
	{op: 'add', item: text('b', 'World')},
]);
s = o.state;
check('setup: rev 1, two items', s.rev === 1 && s.doc.order.join() === 'a,b', s);

// 1. Two authors editing different items from the same base: both apply.
o = edit(s, 'Alice', 1, [{op: 'set', path: ['items', 'a', 'props', 'text'], value: 'Hi'}]);
s = o.state;
o = edit(s, 'Bob', 1, [{op: 'set', path: ['items', 'b', 'props', 'text'], value: 'Earth'}]);
s = o.state;
check(
	'different items, both apply',
	s.rev === 3 && o.result.conflicts.length === 0 &&
		(s.doc.items.a.props as {text: string}).text === 'Hi' &&
		(s.doc.items.b.props as {text: string}).text === 'Earth',
	s,
);

// 2. Same property from a stale baseRev by another author: conflict.
o = edit(s, 'Bob', 1, [{op: 'set', path: ['items', 'a', 'props', 'text'], value: 'Bob says hi'}]);
const conflict1: Conflict | undefined = o.result.conflicts[0];
check(
	'same property, stale baseRev, other author -> conflict',
	o.result.applied === 0 && o.result.conflicts.length === 1 && !o.changed &&
		conflict1.current.author === 'Alice' && conflict1.current.value === 'Hi' &&
		conflict1.proposed.value === 'Bob says hi' && o.state.rev === 3,
	o.result,
);

// 2b. Prefix overlap: Bob replaces Alice's whole layout from a stale base -> conflict.
o = edit(s, 'Alice', 3, [{op: 'set', path: ['items', 'a', 'layout', 'x'], value: 50}]);
s = o.state;
o = edit(s, 'Bob', 3, [{op: 'set', path: ['items', 'a', 'layout'], value: {x: 1, y: 1, width: 10, height: 10}}]);
check('prefix overlap -> conflict', o.result.conflicts.length === 1 && o.result.applied === 0, o.result);

// 3. Same author from a stale base: applies.
o = edit(s, 'Alice', 1, [{op: 'set', path: ['items', 'a', 'props', 'text'], value: 'Hi again'}]);
s = o.state;
check(
	'same author stale -> applies',
	o.result.conflicts.length === 0 && (s.doc.items.a.props as {text: string}).text === 'Hi again',
	o.result,
);

// 4. Edit to an item another author removed after baseRev: conflict.
const baseBeforeRemove = s.rev;
o = edit(s, 'Alice', s.rev, [{op: 'remove', id: 'b'}]);
s = o.state;
o = edit(s, 'Bob', baseBeforeRemove, [{op: 'set', path: ['items', 'b', 'props', 'text'], value: 'Mars'}]);
check(
	'edit to item removed by other -> conflict',
	o.result.conflicts.length === 1 && o.result.conflicts[0].current.value === null &&
		o.result.conflicts[0].current.author === 'Alice',
	o.result,
);
const removedConflict = o.result.conflicts[0];

// 4b. Mixed batch: non-conflicting op applies, conflicting op held, later overlapping op also held.
// Alice changed layout.x at rev 4; Bob (base 3) replaces the layout (conflict), then sets
// layout.y, which only overlaps the held op, so it is held too.
o = edit(s, 'Bob', 3, [
	{op: 'set', path: ['title'], value: 'Bob title'},
	{op: 'set', path: ['items', 'a', 'layout'], value: {x: 5, y: 5, width: 100, height: 100}},
	{op: 'set', path: ['items', 'a', 'layout', 'y'], value: 7},
	{op: 'set', path: ['items', 'a', 'props', 'color'], value: '#fff'},
]);
check(
	'mixed batch: 2 applied, conflicting + dependent held',
	o.result.applied === 2 && o.result.conflicts.length === 2 && o.state.doc.title === 'Bob title' &&
		o.state.doc.items.a.layout.y === 0 && (o.state.doc.items.a.props as {color?: string}).color === '#fff',
	o.result,
);
s = o.state;

// 5. Move is re-applied against the current order (clamped), never a conflict.
o = edit(s, 'Alice', s.rev, [{op: 'add', item: text('c', 'C')}, {op: 'add', item: text('d', 'D')}]);
s = o.state;
o = edit(s, 'Bob', 0, [{op: 'move', id: 'd', index: 0}]);
s = o.state;
check('move from stale base applies', o.result.conflicts.length === 0 && s.doc.order[0] === 'd', s.doc.order);
o = edit(s, 'Bob', 0, [{op: 'move', id: 'd', index: 99}]);
s = o.state;
check('move clamps index', s.doc.order[s.doc.order.length - 1] === 'd', s.doc.order);
o = edit(s, 'Bob', s.rev, [{op: 'move', id: 'zzz', index: 0}]);
check('move of missing item is a note, not an error', o.result.applied === 1 && (o.result.notes?.length ?? 0) === 1, o.result);

// 6. Invalid batch rejected whole.
const bad = processEdit(s, {baseRev: s.rev, ops: [
	{op: 'set', path: ['title'], value: 'Changed'},
	{op: 'set', path: ['items', 'a', 'durationInFrames'], value: -5},
]}, 'Alice', idt());
check('invalid batch rejected whole', !bad.ok && /durationInFrames/.test(bad.error), bad);
const bad2 = processEdit(s, {baseRev: s.rev, ops: [{op: 'set', path: ['slug'], value: 'x'}]}, 'Alice', idt());
check('slug cannot be set', !bad2.ok, bad2);
const bad3 = processEdit(s, {baseRev: s.rev + 5, ops: [{op: 'set', path: ['title'], value: 'x'}]}, 'Alice', idt());
check('baseRev in the future rejected', !bad3.ok, bad3);
const bad4 = processEdit(s, {baseRev: s.rev, ops: [{op: 'set', path: ['items', '__proto__', 'x'], value: 1}]}, 'Alice', idt());
check('unsafe path rejected', !bad4.ok, bad4);

// 7. Resolution.
// current: no change.
let r = resolveConflict(s, conflict1, 'current', undefined, 'Carol');
check('resolve current: doc unchanged', r.ok && !r.changed && r.state === s, r);
// proposed: applies Bob's op.
r = resolveConflict(s, conflict1, 'proposed', undefined, 'Carol');
check(
	'resolve proposed applies op',
	r.ok && r.changed && (r.state.doc.items.a.props as {text: string}).text === 'Bob says hi' && r.state.rev === s.rev + 1,
	r,
);
if (r.ok) {
	const pr = r.state.pathRevs[JSON.stringify(['items', 'a', 'props', 'text'])];
	check('resolution recorded as resolver edit', pr?.author === 'Carol' && pr.rev === r.state.rev, pr);
}
// value: custom value.
r = resolveConflict(s, conflict1, 'value', 'Compromise', 'Carol');
check('resolve value sets custom value', r.ok && (r.state.doc.items.a.props as {text: string}).text === 'Compromise', r);
// proposed on removed item: readable error.
r = resolveConflict(s, removedConflict, 'proposed', undefined, 'Carol');
check('resolve proposed on removed item -> readable error', !r.ok && /does not exist/.test(r.error), r);
// value on removed item path restores the item via add.
const addConflict: Conflict = {...removedConflict, path: ['items', 'b']};
r = resolveConflict(s, addConflict, 'value', text('b', 'Back'), 'Carol');
check('resolve value on removed item path re-adds it', r.ok && !!r.state.doc.items.b && r.state.doc.order.includes('b'), r);

// 8. replaceDoc (restore) records changed items.
const restored = {...s.doc, title: 'Restored', items: {...s.doc.items}};
const rd = replaceDoc(s, restored, 'Alice');
check('replaceDoc applies and records title', rd.ok && rd.state.doc.title === 'Restored' && rd.state.pathRevs['["title"]']?.author === 'Alice', rd);

// 9. New shapes: easing names, reveals, motion paths, markers, html / three / code items.
check('sample doc is valid', validateDoc(sampleDoc).length === 0, validateDoc(sampleDoc));
const withItem = (item: unknown, extra: Record<string, unknown> = {}) => {
	const d = {...createEmptyDoc({slug: 'shapes'}), ...extra} as Record<string, unknown>;
	const it = item as {id: string};
	d.items = {[it.id]: item};
	d.order = [it.id];
	return validateDoc(d);
};
const base = {from: 0, durationInFrames: 30, layout: {x: 0, y: 0, width: 100, height: 100}};
const animated = (easing: unknown) =>
	withItem({...text('e', 'x'), animations: {a: {property: 'x', keyframes: [{frame: 0, value: 0, easing}, {frame: 10, value: 5}]}}});
for (const e of ['ease-out', 'power3.inOut', 'expo.out', 'elastic.in', 'steps(4)', 'cubic-bezier(0.2, 0, 0, 1)', 'spring-wobbly']) {
	check(`easing ${e} accepted`, animated(e).length === 0, animated(e));
}
for (const e of ['power5.out', 'steps(0)', 'cubic-bezier(2,0,0,1)', 'bouncy']) {
	const errs = animated(e);
	check(`easing ${e} rejected with readable message`, errs.length === 1 && /easing .* is unknown/.test(errs[0]), errs);
}
check(
	'line reveal with style/from accepted',
	withItem({...text('r', 'a\nb'), props: {text: 'a\nb', reveal: {by: 'line', stagger: 4, style: 'mask', duration: 10, easing: 'expo.out', from: 'random'}}}).length === 0,
);
check(
	'reveal with unknown style rejected',
	withItem({...text('r', 'a'), props: {text: 'a', reveal: {by: 'word', stagger: 4, style: 'wiggle'}}}).some((e) => /reveal.style/.test(e)),
);
const pathAnim = (svgPath: unknown) =>
	withItem({...text('p', 'x'), animations: {m: {property: 'path', svgPath, autoRotate: true, keyframes: [{frame: 0, value: 0}, {frame: 30, value: 1}]}}});
check('motion path accepted', pathAnim('M 0 0 C 100 0 200 100 300 100').length === 0, pathAnim('M 0 0 C 100 0 200 100 300 100'));
check('garbage motion path rejected', pathAnim('wiggle around').some((e) => /svgPath is not a valid SVG path/.test(e)), pathAnim('wiggle around'));
check('missing motion path rejected', pathAnim(undefined).some((e) => /svgPath must be an SVG path/.test(e)));
check('animation property typo rejected', withItem({...text('p', 'x'), animations: {m: {property: 'pth', keyframes: [{frame: 0, value: 0}]}}}).some((e) => /property must be one of/.test(e)));

// Markers.
const markers = {beat: {frame: 40, label: 'Beat'}};
const marked = {...text('m', 'x'), from: 5, fromMarker: {marker: 'beat', offset: -2}} as Item;
check('fromMarker + markers accepted', withItem(marked, {markers}).length === 0, withItem(marked, {markers}));
check('fromMarker to a missing marker accepted (falls back to from)', withItem(marked).length === 0, withItem(marked));
check('itemStart uses marker frame + offset', itemStart({markers}, marked) === 38, itemStart({markers}, marked));
check('itemStart falls back to from', itemStart({}, marked) === 5);
check('bad marker rejected', withItem(text('t', 'x'), {markers: {beat: {frame: -3}}}).some((e) => /markers.beat must be/.test(e)));
check('bad fromMarker rejected', withItem({...text('t', 'x'), fromMarker: {offset: 2}}).some((e) => /fromMarker must be/.test(e)));
{
	let ms: DocState = {doc: createEmptyDoc({slug: 'mk'}), rev: 0, pathRevs: {}};
	ms = edit(ms, 'Alice', 0, [{op: 'set', path: ['markers', 'intro'], value: {frame: 12, label: 'Intro'}}]).state;
	check('markers settable by op', ms.doc.markers?.intro?.frame === 12, ms.doc);
	ms = edit(ms, 'Alice', ms.rev, [{op: 'delete', path: ['markers']}]).state;
	check('markers deletable by op', ms.doc.markers === undefined, ms.doc);
	const badMk = processEdit(ms, {baseRev: ms.rev, ops: [{op: 'set', path: ['markers', 'x'], value: {frame: 'soon'}}]}, 'Alice', idt());
	check('invalid marker edit rejected', !badMk.ok && /markers.x/.test(badMk.error), badMk);
}

// html
check('html item accepted', withItem({id: 'h', type: 'html', ...base, props: {html: '<b>hi</b>', css: 'b{color:red}', script: 'timeline.to(root, {x: 10})'}}).length === 0);
check('html without html rejected', withItem({id: 'h', type: 'html', ...base, props: {css: ''}}).some((e) => /props.html must be/.test(e)));

// three
const three = (props: unknown) => withItem({id: 'th', type: 'three', ...base, props});
const okThree = {
	camera: {position: [0, 0, 5], lookAt: [0, 0, 0], fov: 45},
	lights: {a: {kind: 'ambient', intensity: 0.4}, d: {kind: 'directional', position: [1, 2, 3]}},
	objects: {
		t: {kind: 'torus', color: '#f00', rotation: [30, 0, 0], scale: 1.5, animations: {s: {property: 'rotation.y', keyframes: [{frame: 0, value: 0}, {frame: 30, value: 360}]}}},
		m: {kind: 'model', src: 'asset:robot.glb', scale: [1, 2, 1]},
		l: {kind: 'text', text: 'Hi'},
	},
};
check('three item accepted', three(okThree).length === 0, three(okThree));
check('three without camera rejected', three({objects: {}}).some((e) => /camera must be/.test(e)));
check('three model without src rejected', three({...okThree, objects: {m: {kind: 'model'}}}).some((e) => /src is required for kind model/.test(e)));
check('three unknown object kind rejected', three({...okThree, objects: {x: {kind: 'teapot'}}}).some((e) => /kind one of/.test(e)));
check('three bad vector rejected', three({...okThree, objects: {x: {kind: 'box', position: [1, 2]}}}).some((e) => /position must be \[x,y,z\]/.test(e)));
check(
	'three bad animation property rejected',
	three({...okThree, objects: {x: {kind: 'box', animations: {a: {property: 'spin', keyframes: [{frame: 0, value: 1}]}}}}}).some((e) => /property must be one of position.x/.test(e)),
);
check('three bad light rejected', three({...okThree, lights: {x: {kind: 'laser'}}}).some((e) => /lights.x must be/.test(e)));

// code
const code = (props: unknown) => withItem({id: 'c', type: 'code', ...base, props});
check('code item accepted', code({code: 'a()\nb()', language: 'ts', from: 'a()', highlight: [2], theme: 'light', transitionFrames: 20}).length === 0);
check('code without language rejected', code({code: 'x'}).some((e) => /props.language must be/.test(e)));
check('code bad highlight rejected', code({code: 'x', language: 'js', highlight: [0, 'two']}).some((e) => /highlight must be/.test(e)));
check('code bad theme rejected', code({code: 'x', language: 'js', theme: 'neon'}).some((e) => /theme must be/.test(e)));
check('unknown item type lists the new types', withItem({id: 'z', type: 'lottie', ...base, props: {}}).some((e) => /html, three, code/.test(e)));

console.log(`\n${n - failures}/${n} checks passed`);
if (failures > 0) process.exit(1);
