// Text items, including SplitText-style reveals (by line, word or letter).
import React, {useLayoutEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {continueRender, delayRender, useCurrentFrame, useVideoConfig} from 'remotion';
import {easeAt} from './easing';
import {fontSettled, useGoogleFont} from './useFont';
import type {RevealStyle, TextProps, TextReveal} from '../shared/types';

const num = (v: unknown, fallback: number): number =>
	typeof v === 'number' && Number.isFinite(v) ? v : fallback;

// Small seeded PRNG (mulberry32) so 'random' order is the same on every render.
const hashString = (s: string): number => {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
};
const seededOrder = (n: number, seed: string): number[] => {
	let a = hashString(seed) || 1;
	const rand = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const idx = Array.from({length: n}, (_, i) => i);
	for (let i = n - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[idx[i], idx[j]] = [idx[j], idx[i]];
	}
	// idx[k] = unit that goes k-th; invert to unit -> slot.
	const slot = new Array<number>(n);
	idx.forEach((unit, k) => (slot[unit] = k));
	return slot;
};

// Start slot (in staggers) of unit i of n.
const slotsFor = (n: number, from: TextReveal['from'], seed: string): number[] => {
	if (from === 'random') return seededOrder(n, seed);
	return Array.from({length: n}, (_, i) =>
		from === 'end' ? n - 1 - i : from === 'center' ? Math.abs(i - (n - 1) / 2) : i,
	);
};

const unitStyle = (style: RevealStyle, p: number): {outer?: React.CSSProperties; inner: React.CSSProperties} => {
	const o = Math.min(1, Math.max(0, p));
	switch (style) {
		case 'fade':
			return {inner: {opacity: o}};
		case 'blur':
			return {inner: {opacity: o, filter: p < 1 ? `blur(${(1 - Math.min(1, p)) * 0.3}em)` : undefined}};
		case 'scale':
			return {inner: {opacity: o, transform: `scale(${0.3 + 0.7 * p})`}};
		case 'typewriter':
			return {inner: {visibility: p > 0 ? 'visible' : 'hidden'}};
		case 'mask':
			return {
				outer: {display: 'inline-block', overflow: 'hidden', verticalAlign: 'top'},
				inner: {transform: `translateY(${(1 - p) * 110}%)`},
			};
		case 'rise':
		default:
			return {inner: {opacity: o, transform: `translateY(${(1 - p) * 0.4}em)`}};
	}
};

type Word = {text: string; hardLine: number};
type Token = {kind: 'word'; word: number} | {kind: 'space'; text: string} | {kind: 'br'};

const tokenize = (text: string): {words: Word[]; tokens: Token[]} => {
	const words: Word[] = [];
	const tokens: Token[] = [];
	text.split('\n').forEach((line, li) => {
		if (li > 0) tokens.push({kind: 'br'});
		for (const part of line.split(/(\s+)/)) {
			if (part === '') continue;
			if (/^\s+$/.test(part)) {
				tokens.push({kind: 'space', text: part});
			} else {
				tokens.push({kind: 'word', word: words.length});
				words.push({text: part, hardLine: li});
			}
		}
	});
	return {words, tokens};
};

const RevealText: React.FC<{
	text: string;
	reveal: TextReveal;
	seed: string;
	family: string | undefined;
	weight: number;
}> = ({text, reveal, seed, family, weight}) => {
	const frame = useCurrentFrame();
	const {fps} = useVideoConfig();
	const ref = useRef<HTMLSpanElement>(null);
	const {words, tokens} = tokenize(text);
	const byLine = reveal.by === 'line';

	// Line of each word as laid out (wrapping + explicit \n). Measured from the DOM.
	const [lineOf, setLineOf] = useState<number[] | null>(null);
	const [handle] = useState(() => (byLine ? delayRender('measure text lines', {timeoutInMilliseconds: 30000}) : null));
	const measure = (): number[] | null => {
		const root = ref.current;
		if (!root) return null;
		const tops: number[] = [];
		root.querySelectorAll<HTMLElement>('[data-qw]').forEach((el) => tops.push(el.offsetTop));
		if (tops.length !== words.length) return null;
		const lines: number[] = [];
		let line = 0;
		for (let i = 0; i < tops.length; i++) {
			if (i > 0 && (tops[i] > tops[i - 1] + 2 || words[i].hardLine !== words[i - 1].hardLine)) line++;
			lines.push(line);
		}
		return lines;
	};
	const update = () => {
		const next = measure();
		if (next && (!lineOf || next.join() !== lineOf.join())) setLineOf(next);
	};
	useLayoutEffect(() => {
		if (byLine) update();
	});
	useLayoutEffect(() => {
		if (handle === null) return;
		let alive = true;
		fontSettled(family, weight).then(() => {
			if (alive) {
				const next = measure();
				if (next) flushSync(() => setLineOf(next));
			}
			try {
				continueRender(handle);
			} catch {
				// already continued
			}
		});
		return () => {
			alive = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [handle]);

	const style: RevealStyle = reveal.style ?? 'rise';
	const stagger = Math.max(0, num(reveal.stagger, 3));
	const duration = Math.max(0, num(reveal.duration, 8));
	const easing = reveal.easing ?? 'power2.out';

	// Unit index of each word / letter.
	const lines = byLine ? (lineOf ?? words.map((w) => w.hardLine)) : null;
	const letterCount = words.reduce((n, w) => n + Array.from(w.text).length, 0);
	const unitCount = byLine ? (lines!.length ? lines![lines!.length - 1] + 1 : 0) : reveal.by === 'word' ? words.length : letterCount;
	const slots = slotsFor(unitCount, reveal.from, seed);
	const progress = (unit: number) => {
		const t = frame - (slots[unit] ?? 0) * stagger;
		if (style === 'typewriter') return t >= 0 ? 1 : 0;
		return easeAt(easing, t, duration, fps);
	};
	// One animated unit. `mark` tags the element measured for line breaks.
	const piece = (content: string, unit: number, key: React.Key, mark: boolean) => {
		const s = unitStyle(style, progress(unit));
		const tag = mark ? {'data-qw': ''} : {};
		if (!s.outer) {
			return (
				<span key={key} style={{display: 'inline-block', whiteSpace: 'pre', ...s.inner}} {...tag}>
					{content}
				</span>
			);
		}
		return (
			<span key={key} style={s.outer} {...tag}>
				<span style={{display: 'inline-block', whiteSpace: 'pre', ...s.inner}}>{content}</span>
			</span>
		);
	};

	let letter = 0;
	return (
		<span ref={ref}>
			{tokens.map((tok, i) => {
				if (tok.kind === 'br') return <br key={i} />;
				if (tok.kind === 'space') return <span key={i}>{tok.text}</span>;
				const w = words[tok.word];
				if (reveal.by === 'letter') {
					const chars = Array.from(w.text);
					return (
						<span key={i} data-qw="" style={{display: 'inline-block', whiteSpace: 'pre'}}>
							{chars.map((c, ci) => piece(c, letter++, ci, false))}
						</span>
					);
				}
				const unit = byLine ? (lines![tok.word] ?? 0) : tok.word;
				return piece(w.text, unit, i, true);
			})}
		</span>
	);
};

export const TextBody: React.FC<{props: TextProps; seed: string}> = ({props, seed}) => {
	const weight = num(props.fontWeight, 400);
	useGoogleFont(props.fontFamily, weight);
	const text = typeof props.text === 'string' ? props.text : '';
	const family = props.fontFamily ? `"${props.fontFamily}", sans-serif` : 'sans-serif';
	const r = props.reveal;
	const reveal = r && (r.by === 'line' || r.by === 'word' || r.by === 'letter') ? r : null;
	return (
		<div
			style={{
				width: '100%',
				height: '100%',
				fontFamily: family,
				fontSize: num(props.fontSize, 64),
				fontWeight: weight,
				color: typeof props.color === 'string' ? props.color : '#ffffff',
				textAlign: props.align === 'center' || props.align === 'right' ? props.align : 'left',
				lineHeight: num(props.lineHeight, 1.2),
				letterSpacing: num(props.letterSpacing, 0),
				whiteSpace: 'pre-wrap',
				overflowWrap: 'break-word',
			}}
		>
			{reveal ? (
				<RevealText text={text} reveal={reveal} seed={seed} family={props.fontFamily} weight={weight} />
			) : (
				text
			)}
		</div>
	);
};
