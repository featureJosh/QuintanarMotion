// Motion Canvas-style code blocks: syntax highlighting plus a line-diff morph
// from `props.from` (previous code) to `props.code`.
import {Prism, normalizeTokens, themes, type PrismTheme, type Token} from 'prism-react-renderer';
import React, {useMemo} from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import {easeAt} from './easing';
import {useGoogleFont} from './useFont';
import type {CodeProps} from '../shared/types';

const FONT = 'JetBrains Mono';
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

const tokenize = (code: string, language: string): Token[][] => {
	const grammar = Prism.languages[language.toLowerCase()];
	if (!grammar) return code.split('\n').map((l) => [{types: ['plain'], content: l, empty: l === ''}]);
	return normalizeTokens(Prism.tokenize(code, grammar));
};

const styleDict = (theme: PrismTheme): Map<string, React.CSSProperties> => {
	const m = new Map<string, React.CSSProperties>();
	for (const s of theme.styles) for (const t of s.types) m.set(t, {...m.get(t), ...(s.style as React.CSSProperties)});
	return m;
};

// Longest-common-subsequence match of old lines to new lines: pairs [oldIndex, newIndex].
const matchLines = (a: string[], b: string[]): Map<number, number> => {
	const n = Math.min(a.length, 500);
	const m = Math.min(b.length, 500);
	const dp: Uint16Array[] = Array.from({length: n + 1}, () => new Uint16Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
		}
	}
	const out = new Map<number, number>();
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			out.set(i, j);
			i++;
			j++;
		} else if (dp[i + 1][j] >= dp[i][j + 1]) {
			i++;
		} else {
			j++;
		}
	}
	return out;
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export const CodeBody: React.FC<{props: CodeProps}> = ({props}) => {
	useGoogleFont(FONT, 400);
	const frame = useCurrentFrame();
	const {fps} = useVideoConfig();
	const code = typeof props.code === 'string' ? props.code : '';
	const prev = typeof props.from === 'string' ? props.from : null;
	const language = typeof props.language === 'string' ? props.language : 'plain';
	const theme = props.theme === 'light' ? themes.github : themes.vsDark;
	const dict = useMemo(() => styleDict(theme), [theme]);
	const newTokens = useMemo(() => tokenize(code, language), [code, language]);
	const oldTokens = useMemo(() => (prev === null ? null : tokenize(prev, language)), [prev, language]);
	const match = useMemo(
		() => (prev === null ? new Map<number, number>() : matchLines(prev.split('\n'), code.split('\n'))),
		[prev, code],
	);

	const fontSize = Math.max(4, num(props.fontSize, 28));
	const lh = fontSize * 1.5;
	const pad = fontSize;
	const start = num(props.transitionStart, 0);
	const frames = Math.max(1, num(props.transitionFrames, 20));
	const t = prev === null ? 1 : clamp01((frame - start) / frames);
	const phase = (a: number, b: number) => easeAt('power2.inOut', clamp01((t - a) / (b - a)) * 100, 100, fps);
	const fadeOut = prev === null ? 1 : phase(0, 0.4);
	const move = prev === null ? 1 : phase(0.2, 0.8);
	const fadeIn = prev === null ? 1 : phase(0.6, 1);
	const highlight = Array.isArray(props.highlight) && props.highlight.length > 0 ? new Set(props.highlight) : null;

	const renderLine = (tokens: Token[]) =>
		tokens.map((tok, i) => {
			let style: React.CSSProperties = {};
			for (const ty of tok.types) {
				const s = dict.get(ty);
				if (s) style = {...style, ...s};
			}
			return (
				<span key={i} style={style}>
					{tok.empty ? ' ' : tok.content}
				</span>
			);
		});

	const lines: React.ReactNode[] = [];
	const oldOf = new Map([...match].map(([o, n]) => [n, o]));
	newTokens.forEach((tokens, j) => {
		const oldIndex = oldOf.get(j);
		const dim = highlight && !highlight.has(j + 1) ? 1 - 0.65 * move : 1;
		let y = pad + j * lh;
		let opacity = dim;
		let x = 0;
		if (prev !== null) {
			if (oldIndex !== undefined) {
				y = pad + (oldIndex + (j - oldIndex) * move) * lh;
			} else {
				opacity = fadeIn * dim;
				x = (1 - fadeIn) * fontSize * 1.2;
			}
		}
		lines.push(
			<div key={`n${j}`} style={{position: 'absolute', left: pad, top: y, opacity, transform: x ? `translateX(${x}px)` : undefined}}>
				{renderLine(tokens)}
			</div>,
		);
	});
	if (oldTokens) {
		oldTokens.forEach((tokens, i) => {
			if (match.has(i) || fadeOut >= 1) return;
			lines.push(
				<div
					key={`o${i}`}
					style={{
						position: 'absolute',
						left: pad,
						top: pad + i * lh,
						opacity: 1 - fadeOut,
						transform: `translateX(${-fadeOut * fontSize * 1.2}px)`,
					}}
				>
					{renderLine(tokens)}
				</div>,
			);
		});
	}

	return (
		<div
			style={{
				position: 'relative',
				width: '100%',
				height: '100%',
				boxSizing: 'border-box',
				overflow: 'hidden',
				borderRadius: fontSize * 0.5,
				background: theme.plain.backgroundColor,
				color: theme.plain.color,
				fontFamily: `"${FONT}", Consolas, monospace`,
				fontSize,
				lineHeight: `${lh}px`,
				whiteSpace: 'pre',
			}}
		>
			{lines}
		</div>
	);
};
