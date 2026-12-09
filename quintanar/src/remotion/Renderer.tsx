import React, {useState} from 'react';
import {
	AbsoluteFill,
	Audio,
	Img,
	OffthreadVideo,
	Sequence,
	useCurrentFrame,
	useVideoConfig,
} from 'remotion';
import {itemStart} from '../shared/doc';
import type {Item, RendererProps} from '../shared/types';
import {animatedValues} from './animate';
import {CodeBody} from './Code';
import {HtmlBody} from './Html';
import {TextBody} from './Text';
import {ThreeBody} from './Three';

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

// ---- item bodies ----------------------------------------------------------

const fitOf = (fit: unknown): React.CSSProperties['objectFit'] =>
	fit === 'contain' || fit === 'fill' || fit === 'cover' ? fit : 'cover';

class Guard extends React.Component<
	{children: React.ReactNode},
	{failed: boolean}
> {
	state = {failed: false};
	static getDerivedStateFromError() {
		return {failed: true};
	}
	componentDidCatch(e: unknown) {
		// skip the item that cannot be drawn
		console.warn('[quintanar] item skipped:', e);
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
			return <TextBody props={item.props ?? {text: ''}} seed={item.id} />;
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
		case 'html':
			return item.props ? <HtmlBody props={item.props} /> : null;
		case 'three':
			return item.props ? (
				<ThreeBody
					props={item.props}
					width={num(item.layout?.width, 0)}
					height={num(item.layout?.height, 0)}
					resolve={(src) => resolveSrc(src, assetBase)}
				/>
			) : null;
		case 'code':
			return item.props ? <CodeBody props={item.props} /> : null;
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
	const rotation = (a.rotation ?? num(l.rotation, 0)) + (a.pathAngle ?? 0);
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
						from={Math.round(itemStart(doc, item))}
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
