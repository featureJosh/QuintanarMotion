import React, {useEffect, useState} from 'react';
import {
	AbsoluteFill,
	Audio,
	Easing,
	Img,
	OffthreadVideo,
	Sequence,
	continueRender,
	delayRender,
	interpolate,
	spring,
	useCurrentFrame,
	useVideoConfig,
} from 'remotion';
import {isGoogleFont, loadGoogleFont} from './fonts';
import type {
	Animation,
	AnimatableProperty,
	EasingName,
	Item,
	Keyframe,
	RendererProps,
	TextProps,
} from '../shared/types';

// ---- helpers -------------------------------------------------------------

const num = (v: unknown, fallback: number): number =>
	typeof v === 'number' && Number.isFinite(v) ? v : fallback;

export const resolveSrc = (src: unknown, assetBase: string): string | null => {
	if (typeof src !== 'string' || src.length === 0) return null;
	if (src.startsWith('asset:')) {
		const name = src.slice('asset:'.length);
		if (!name) return null;
		return `${assetBase}/${encodeURIComponent(name)}`;
	}
	// blob: and data: are used by the browser app's local mode.
	if (/^(https?:|blob:|data:)/i.test(src)) return src;
	return null;
};

const easingFn = (name: EasingName | undefined): ((t: number) => number) => {
	switch (name) {
		case 'linear':
			return Easing.linear;
		case 'ease-in':
			return Easing.in(Easing.quad);
		case 'ease-out':
			return Easing.out(Easing.quad);
		case 'back-out':
			return Easing.out(Easing.back(1.7));
		case 'bounce-out':
			return Easing.bounce;
		case 'elastic-out':
			return Easing.out(Easing.elastic(1));
		case 'ease-in-out':
		default:
			return Easing.inOut(Easing.quad);
	}
};

const evalAnimation = (
	anim: Animation,
	frame: number,
	fps: number,
): number | null => {
	const kfs: Keyframe[] = (Array.isArray(anim?.keyframes) ? anim.keyframes : [])
		.filter(
			(k) =>
				k && typeof k.frame === 'number' && typeof k.value === 'number' &&
				Number.isFinite(k.frame) && Number.isFinite(k.value),
		)
		.slice()
		.sort((a, b) => a.frame - b.frame);
	if (kfs.length === 0) return null;
	const first = kfs[0];
	const last = kfs[kfs.length - 1];
	if (frame <= first.frame) return first.value;
	if (frame >= last.frame) return last.value;
	for (let i = 0; i < kfs.length - 1; i++) {
		const a = kfs[i];
		const b = kfs[i + 1];
		if (frame >= a.frame && frame < b.frame) {
			const span = b.frame - a.frame;
			if (span <= 0) return b.value;
			if (a.easing === 'spring') {
				const p = spring({
					frame: frame - a.frame,
					fps,
					durationInFrames: span,
				});
				return a.value + (b.value - a.value) * p;
			}
			return interpolate(frame, [a.frame, b.frame], [a.value, b.value], {
				easing: easingFn(a.easing),
				extrapolateLeft: 'clamp',
				extrapolateRight: 'clamp',
			});
		}
	}
	return last.value;
};

const animatedValues = (
	item: Item,
	frame: number,
	fps: number,
): Partial<Record<AnimatableProperty, number>> => {
	const out: Partial<Record<AnimatableProperty, number>> = {};
	const anims = item.animations;
	if (!anims || typeof anims !== 'object') return out;
	for (const key of Object.keys(anims)) {
		const a = anims[key];
		if (!a || typeof a.property !== 'string') continue;
		const v = evalAnimation(a, frame, fps);
		if (v !== null) out[a.property] = v;
	}
	return out;
};

// ---- fonts ---------------------------------------------------------------

const useGoogleFont = (family: string | undefined, weight: number) => {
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

// ---- item bodies ----------------------------------------------------------

const fitOf = (fit: unknown): React.CSSProperties['objectFit'] =>
	fit === 'contain' || fit === 'fill' || fit === 'cover' ? fit : 'cover';

const Reveal: React.FC<{text: string; by: 'word' | 'letter'; stagger: number}> = ({
	text,
	by,
	stagger,
}) => {
	const frame = useCurrentFrame();
	const parts =
		by === 'word' ? text.split(/(\s+)/) : Array.from(text);
	let unit = 0;
	return (
		<>
			{parts.map((part, i) => {
				if (part === '' ) return null;
				if (/^\s+$/.test(part) && by === 'word') {
					return <span key={i}>{part}</span>;
				}
				if (part === '\n') return <br key={i} />;
				const idx = unit++;
				const p = interpolate(frame - idx * stagger, [0, 8], [0, 1], {
					extrapolateLeft: 'clamp',
					extrapolateRight: 'clamp',
					easing: Easing.out(Easing.quad),
				});
				return (
					<span
						key={i}
						style={{
							display: 'inline-block',
							whiteSpace: 'pre',
							opacity: p,
							transform: `translateY(${(1 - p) * 0.4}em)`,
						}}
					>
						{part}
					</span>
				);
			})}
		</>
	);
};

const TextBody: React.FC<{props: TextProps}> = ({props}) => {
	const weight = num(props.fontWeight, 400);
	useGoogleFont(props.fontFamily, weight);
	const text = typeof props.text === 'string' ? props.text : '';
	const family = props.fontFamily
		? `"${props.fontFamily}", sans-serif`
		: 'sans-serif';
	const reveal =
		props.reveal && (props.reveal.by === 'word' || props.reveal.by === 'letter')
			? props.reveal
			: null;
	return (
		<div
			style={{
				width: '100%',
				height: '100%',
				fontFamily: family,
				fontSize: num(props.fontSize, 64),
				fontWeight: weight,
				color: typeof props.color === 'string' ? props.color : '#ffffff',
				textAlign:
					props.align === 'center' || props.align === 'right' ? props.align : 'left',
				lineHeight: num(props.lineHeight, 1.2),
				letterSpacing: num(props.letterSpacing, 0),
				whiteSpace: 'pre-wrap',
				overflowWrap: 'break-word',
			}}
		>
			{reveal ? (
				<Reveal text={text} by={reveal.by} stagger={Math.max(0, num(reveal.stagger, 3))} />
			) : (
				text
			)}
		</div>
	);
};

class Guard extends React.Component<
	{children: React.ReactNode},
	{failed: boolean}
> {
	state = {failed: false};
	static getDerivedStateFromError() {
		return {failed: true};
	}
	componentDidCatch() {
		// skip the item that cannot be drawn
	}
	render() {
		return this.state.failed ? null : this.props.children;
	}
}

const ItemBody: React.FC<{item: Item; assetBase: string}> = ({item, assetBase}) => {
	const [broken, setBroken] = useState(false);
	if (broken) return null;
	switch (item.type) {
		case 'text':
			return <TextBody props={item.props ?? {text: ''}} />;
		case 'image': {
			const src = resolveSrc(item.props?.src, assetBase);
			if (!src) return null;
			return (
				<Img
					src={src}
					onError={() => setBroken(true)}
					style={{width: '100%', height: '100%', objectFit: fitOf(item.props.fit)}}
				/>
			);
		}
		case 'video': {
			const src = resolveSrc(item.props?.src, assetBase);
			if (!src) return null;
			const p = item.props;
			return (
				<OffthreadVideo
					src={src}
					volume={p.muted ? 0 : Math.min(1, Math.max(0, num(p.volume, 1)))}
					trimBefore={Math.max(0, Math.round(num(p.startFrom, 0)))}
					playbackRate={num(p.playbackRate, 1) > 0 ? num(p.playbackRate, 1) : 1}
					onError={() => setBroken(true)}
					style={{width: '100%', height: '100%', objectFit: fitOf(p.fit)}}
				/>
			);
		}
		case 'shape': {
			const p = item.props;
			if (!p) return null;
			const stroke = typeof p.stroke === 'string' && p.stroke ? p.stroke : null;
			return (
				<div
					style={{
						width: '100%',
						height: '100%',
						boxSizing: 'border-box',
						background: typeof p.fill === 'string' ? p.fill : 'transparent',
						borderRadius: p.shape === 'circle' ? '50%' : num(p.radius, 0),
						border: stroke ? `${num(p.strokeWidth, 1)}px solid ${stroke}` : undefined,
					}}
				/>
			);
		}
		default:
			return null;
	}
};

const ItemView: React.FC<{item: Item; assetBase: string}> = ({item, assetBase}) => {
	const frame = useCurrentFrame();
	const {fps} = useVideoConfig();

	if (item.type === 'audio') {
		const src = resolveSrc(item.props?.src, assetBase);
		if (!src) return null;
		return (
			<Audio
				src={src}
				volume={Math.min(1, Math.max(0, num(item.props.volume, 1)))}
				trimBefore={Math.max(0, Math.round(num(item.props.startFrom, 0)))}
			/>
		);
	}

	const l = item.layout;
	if (!l) return null;
	const a = animatedValues(item, frame, fps);
	const x = a.x ?? num(l.x, 0);
	const y = a.y ?? num(l.y, 0);
	const scale = a.scale ?? num(l.scale, 1);
	const rotation = a.rotation ?? num(l.rotation, 0);
	const opacity = Math.min(1, Math.max(0, a.opacity ?? num(l.opacity, 1)));
	const blur = Math.max(0, a.blur ?? 0);
	return (
		<div
			style={{
				position: 'absolute',
				left: x,
				top: y,
				width: Math.max(0, num(l.width, 0)),
				height: Math.max(0, num(l.height, 0)),
				transform: `rotate(${rotation}deg) scale(${scale})`,
				transformOrigin: '50% 50%',
				opacity,
				filter: blur > 0 ? `blur(${blur}px)` : undefined,
			}}
		>
			<ItemBody item={item} assetBase={assetBase} />
		</div>
	);
};

// ---- the composition ---------------------------------------------------------

export const DocRenderer: React.FC<RendererProps> = ({doc, assetBase}) => {
	const base = typeof assetBase === 'string' ? assetBase.replace(/\/+$/, '') : '';
	const order = Array.isArray(doc?.order) ? doc.order : [];
	return (
		<AbsoluteFill
			style={{
				background: typeof doc?.background === 'string' ? doc.background : '#000',
				overflow: 'hidden',
			}}
		>
			{order.map((id) => {
				const item = doc.items?.[id];
				if (
					!item ||
					typeof item !== 'object' ||
					!Number.isFinite(item.from) ||
					!Number.isFinite(item.durationInFrames) ||
					item.durationInFrames < 1
				) {
					return null;
				}
				return (
					<Sequence
						key={id}
						from={Math.round(item.from)}
						durationInFrames={Math.round(item.durationInFrames)}
						layout="none"
						name={item.name || item.id}
					>
						<Guard>
							<ItemView item={item} assetBase={base} />
						</Guard>
					</Sequence>
				);
			})}
		</AbsoluteFill>
	);
};
