import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {evalKeyframes} from '../remotion/animate';
import {itemStart} from '../shared/doc';
import type {CompositionDoc, Item, Op} from '../shared/types';
import {lanesOf, type KfSel, type Lane} from './anim';
import type {AssetInfo} from './store';
import {genId, useWave} from './util';

type Drag =
	| {kind: 'bar'; id: string; mode: 'move' | 'left' | 'right'; startX: number; origFrom: number; origDur: number; from: number; dur: number}
	| {kind: 'kf'; lane: Lane; index: number; startX: number; orig: number; cur: number}
	| {kind: 'marker'; id: string; startX: number; orig: number; cur: number};

const LABEL_W = 150;
const BAR_H = 20;

const assetOf = (item: Item, assets: AssetInfo[]): AssetInfo | undefined => {
	if (item.type !== 'video' && item.type !== 'audio') return undefined;
	const src = (item.props as {src?: unknown}).src;
	if (typeof src !== 'string' || !src.startsWith('asset:')) return undefined;
	return assets.find((a) => a.name === src.slice(6));
};

// Thumbnails (video) and waveform (audio and video) drawn inside a timeline bar.
const BarMedia: React.FC<{item: Item; asset: AssetInfo; width: number; ppf: number; fps: number}> = ({item, asset, width, ppf, fps}) => {
	const wave = useWave(asset.waveUrl);
	const p = item.props as {startFrom?: number; playbackRate?: number};
	const startFrom = typeof p.startFrom === 'number' ? p.startFrom : 0;
	const rate = typeof p.playbackRate === 'number' && p.playbackRate > 0 ? p.playbackRate : 1;
	const thumbs = asset.meta?.thumbs;
	const tiles = useMemo(() => {
		if (item.type !== 'video' || !asset.thumbsUrl || !thumbs || thumbs.count < 1) return [];
		const tw = Math.max(8, Math.round((BAR_H * thumbs.frameWidth) / Math.max(1, thumbs.frameHeight)));
		const n = Math.min(80, Math.ceil(width / tw));
		const out: {left: number; w: number; x: number; y: number; sizeW: number; sizeH: number}[] = [];
		for (let k = 0; k < n; k++) {
			const sec = (startFrom + ((k * tw) / ppf) * rate) / fps;
			const i = Math.max(0, Math.min(thumbs.count - 1, Math.floor(sec / Math.max(0.001, thumbs.interval))));
			out.push({left: k * tw, w: tw, x: (i % thumbs.columns) * tw, y: Math.floor(i / thumbs.columns) * BAR_H, sizeW: thumbs.columns * tw, sizeH: thumbs.rows * BAR_H});
		}
		return out;
	}, [item.type, asset.thumbsUrl, thumbs, width, ppf, rate, startFrom, fps]);
	const wavePath = useMemo(() => {
		if (!wave || wave.peaks.length === 0 || wave.duration <= 0) return '';
		const step = Math.max(2, width / 700);
		const mid = BAR_H / 2;
		let d = '';
		for (let x = 0; x < width; x += step) {
			const t0 = (startFrom + (x / ppf) * rate) / fps;
			const t1 = (startFrom + ((x + step) / ppf) * rate) / fps;
			const i0 = Math.floor((t0 / wave.duration) * wave.peaks.length);
			const i1 = Math.max(i0 + 1, Math.ceil((t1 / wave.duration) * wave.peaks.length));
			if (i0 >= wave.peaks.length) break;
			let peak = 0;
			for (let i = Math.max(0, i0); i < Math.min(wave.peaks.length, i1); i++) peak = Math.max(peak, wave.peaks[i]);
			const h = Math.max(0.5, peak * (mid - 1));
			d += `M${x.toFixed(1)} ${(mid - h).toFixed(1)}V${(mid + h).toFixed(1)}`;
		}
		return d;
	}, [wave, width, ppf, rate, startFrom, fps]);
	return (
		<div className="tl-media" aria-hidden="true">
			{tiles.map((t, i) => (
				<div
					key={i}
					className="tl-tile"
					style={{left: t.left, width: t.w, height: BAR_H, backgroundImage: `url("${asset.thumbsUrl}")`, backgroundSize: `${t.sizeW}px ${t.sizeH}px`, backgroundPosition: `-${t.x}px -${t.y}px`}}
				/>
			))}
			{wavePath && (
				<svg width={width} height={BAR_H} className="tl-wave">
					<path d={wavePath} />
				</svg>
			)}
		</div>
	);
};

const CurveView: React.FC<{lane: Lane; start: number; dur: number; trackW: number; ppf: number; fps: number; sel: KfSel; frame: number}> = ({lane, start, dur, trackW, ppf, fps, sel, frame}) => {
	const H = 96;
	const padY = 10;
	const pts = useMemo(() => {
		const n = Math.max(2, Math.min(400, Math.round((dur * ppf) / 2)));
		const out: [number, number][] = [];
		for (let i = 0; i <= n; i++) {
			const f = (i / n) * dur;
			const v = evalKeyframes(lane.keyframes, f, fps);
			if (v !== null) out.push([start + f, v]);
		}
		return out;
	}, [lane.keyframes, dur, ppf, fps, start]);
	const vals = [...pts.map((p) => p[1]), ...lane.keyframes.map((k) => k.value)];
	const lo = Math.min(...vals, 0);
	const hi = Math.max(...vals, lo + 1e-6);
	const sy = (v: number) => H - padY - ((v - lo) / (hi - lo)) * (H - padY * 2);
	return (
		<svg className="tl-curve" width={trackW} height={H}>
			<line x1={0} x2={trackW} y1={sy(0)} y2={sy(0)} className="axis" />
			<polyline fill="none" points={pts.map(([f, v]) => `${(f * ppf).toFixed(1)},${sy(v).toFixed(1)}`).join(' ')} />
			{lane.keyframes.map((k, i) => (
				<circle key={i} cx={(start + k.frame) * ppf} cy={sy(k.value)} r={sel && sel.laneId === lane.id && sel.index === i ? 5 : 3.5} className={sel && sel.laneId === lane.id && sel.index === i ? 'sel' : ''} />
			))}
			<text x={start * ppf + 4} y={12}>{hi.toFixed(2)}</text>
			<text x={start * ppf + 4} y={H - 3}>{lo.toFixed(2)}</text>
			<line x1={frame * ppf} x2={frame * ppf} y1={0} y2={H} className="head" />
		</svg>
	);
};

export const Timeline: React.FC<{
	doc: CompositionDoc;
	assets: AssetInfo[];
	selectedId: string | null;
	frame: number;
	readOnly: boolean;
	kfSel: KfSel;
	onKfSel: (s: KfSel) => void;
	onSelect: (id: string | null) => void;
	onSeek: (frame: number) => void;
	onCommit: (id: string, start: number, dur: number) => void;
	onEdit: (ops: Op[], message: string) => void;
}> = ({doc, assets, selectedId, frame, readOnly, kfSel, onKfSel, onSelect, onSeek, onCommit, onEdit}) => {
	const wrapRef = useRef<HTMLDivElement>(null);
	const [wrapW, setWrapW] = useState(800);
	const [zoom, setZoom] = useState(1);
	const [drag, setDrag] = useState<Drag | null>(null);
	const dragRef = useRef<Drag | null>(null);
	const [selMarker, setSelMarker] = useState<string | null>(null);
	const [curves, setCurves] = useState(false);
	const [labelDraft, setLabelDraft] = useState('');

	useLayoutEffect(() => {
		const el = wrapRef.current;
		if (!el) return;
		const ro = new ResizeObserver(() => setWrapW(el.clientWidth));
		ro.observe(el);
		setWrapW(el.clientWidth);
		return () => ro.disconnect();
	}, []);

	const total = Math.max(1, doc.durationInFrames);
	const trackW = Math.max(100, wrapW - LABEL_W - 16) * zoom;
	const ppf = trackW / total;
	const fps = Math.max(1, doc.fps);
	const markers = doc.markers ?? {};
	const marker = selMarker ? markers[selMarker] : undefined;

	useEffect(() => setLabelDraft(marker?.label ?? ''), [selMarker, marker?.label]);
	useEffect(() => {
		if (selMarker && !markers[selMarker]) setSelMarker(null);
	}, [markers, selMarker]);

	useEffect(() => {
		if (!drag) return;
		const onMove = (e: MouseEvent) => {
			const d = dragRef.current;
			if (!d) return;
			const df = Math.round((e.clientX - d.startX) / ppf);
			let nd: Drag;
			if (d.kind === 'bar') {
				let from = d.origFrom;
				let dur = d.origDur;
				if (d.mode === 'move') from = Math.max(0, d.origFrom + df);
				else if (d.mode === 'left') {
					const nf = Math.min(d.origFrom + d.origDur - 1, Math.max(0, d.origFrom + df));
					dur = d.origDur - (nf - d.origFrom);
					from = nf;
				} else dur = Math.max(1, d.origDur + df);
				nd = {...d, from, dur};
			} else {
				nd = {...d, cur: Math.max(0, d.orig + df)};
			}
			dragRef.current = nd;
			setDrag(nd);
		};
		const onUp = () => {
			const d = dragRef.current;
			dragRef.current = null;
			setDrag(null);
			if (!d) return;
			if (d.kind === 'bar') {
				if (d.from !== d.origFrom || d.dur !== d.origDur) onCommit(d.id, d.from, d.dur);
			} else if (d.kind === 'kf') {
				if (d.cur !== d.orig) {
					onEdit([{op: 'set', path: [...d.lane.path, 'keyframes', String(d.index), 'frame'], value: d.cur}], `Retime ${d.lane.label} keyframe to frame ${d.cur}`);
				}
			} else if (d.cur !== d.orig) {
				const label = doc.markers?.[d.id]?.label || d.id;
				onEdit([{op: 'set', path: ['markers', d.id, 'frame'], value: d.cur}], `Move marker ${label} to frame ${d.cur}`);
			}
		};
		window.addEventListener('mousemove', onMove);
		window.addEventListener('mouseup', onUp);
		return () => {
			window.removeEventListener('mousemove', onMove);
			window.removeEventListener('mouseup', onUp);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [drag !== null, ppf, onCommit, onEdit]);

	const begin = (d: Drag) => {
		dragRef.current = d;
		setDrag(d);
	};

	const startDrag = (e: React.MouseEvent, id: string, mode: 'move' | 'left' | 'right') => {
		e.stopPropagation();
		onSelect(id);
		if (readOnly) return;
		const it = doc.items[id];
		const s = itemStart(doc, it);
		begin({kind: 'bar', id, mode, startX: e.clientX, origFrom: s, origDur: it.durationInFrames, from: s, dur: it.durationInFrames});
	};

	const seekFromEvent = (e: React.MouseEvent) => {
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const f = Math.round((e.clientX - rect.left) / ppf);
		onSeek(Math.max(0, Math.min(total - 1, f)));
	};

	const secStep = ppf * fps < 40 ? Math.ceil(40 / (ppf * fps)) : 1;
	const ticks: number[] = [];
	for (let s = 0; s * fps <= total; s += secStep) ticks.push(s);

	const rows = doc.order.slice().reverse();
	const selItem = selectedId ? doc.items[selectedId] : undefined;
	const lanes = selItem ? lanesOf(selItem) : [];
	const curveLane = lanes.find((l) => kfSel && l.id === kfSel.laneId) ?? lanes[0];

	const addMarker = () => {
		const id = genId('m');
		const n = Object.keys(markers).length + 1;
		onEdit([{op: 'set', path: ['markers', id], value: {frame: Math.max(0, Math.round(frame)), label: `Marker ${n}`}}], `Add marker at frame ${frame}`);
		setSelMarker(id);
	};

	const addKeyframe = (lane: Lane, start: number) => {
		if (readOnly) return;
		const rel = Math.max(0, Math.round(frame - start));
		const hit = lane.keyframes.findIndex((k) => k.frame === rel);
		if (hit >= 0) return onKfSel({laneId: lane.id, index: hit});
		const v = evalKeyframes(lane.keyframes, rel, fps) ?? 0;
		onEdit(
			[{op: 'set', path: [...lane.path, 'keyframes'], value: [...lane.keyframes, {frame: rel, value: Math.round(v * 10000) / 10000, easing: 'ease-in-out'}]}],
			`Add ${lane.label} keyframe at frame ${rel}`,
		);
		onKfSel({laneId: lane.id, index: lane.keyframes.length});
	};

	return (
		<div className="timeline">
			<div className="timeline-bar">
				<span>Timeline</span>
				<button className="small" disabled={readOnly} onClick={addMarker} title="Add a marker at the playhead">+ Marker</button>
				{marker && selMarker && (
					<span className="marker-edit">
						<input
							value={labelDraft}
							disabled={readOnly}
							placeholder="Marker name"
							onChange={(e) => setLabelDraft(e.target.value)}
							onBlur={() => labelDraft !== (marker.label ?? '') && onEdit([{op: 'set', path: ['markers', selMarker, 'label'], value: labelDraft}], `Rename marker to ${labelDraft}`)}
							onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
						/>
						<span className="muted">frame {marker.frame}</span>
						<button className="danger small" disabled={readOnly} onClick={() => onEdit([{op: 'delete', path: ['markers', selMarker]}], `Delete marker ${marker.label || selMarker}`)}>Delete</button>
					</span>
				)}
				<span className="spacer" />
				<label className="check inline" title="Show the value-over-time curve of the selected animation">
					<input type="checkbox" checked={curves} onChange={(e) => setCurves(e.target.checked)} /> Curves
				</label>
				<label>
					Zoom{' '}
					<input type="range" min={1} max={10} step={0.5} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
				</label>
			</div>
			<div className="timeline-scroll" ref={wrapRef}>
				<div style={{width: LABEL_W + trackW + 16, position: 'relative'}}>
					<div className="tl-head">
						<div className="tl-row tl-markers">
							<div className="tl-label" style={{width: LABEL_W, cursor: 'default'}}>Markers</div>
							<div className="tl-track" style={{width: trackW}} onMouseDown={(e) => {setSelMarker(null); seekFromEvent(e);}}>
								{Object.entries(markers).map(([mid, m]) => {
									const live = drag && drag.kind === 'marker' && drag.id === mid ? drag.cur : m.frame;
									return (
										<div
											key={mid}
											className={'tl-marker' + (mid === selMarker ? ' selected' : '')}
											style={{left: live * ppf}}
											title={`${m.label || mid} (frame ${live}). Drag to move.`}
											onMouseDown={(e) => {
												e.stopPropagation();
												setSelMarker(mid);
												if (!readOnly) begin({kind: 'marker', id: mid, startX: e.clientX, orig: m.frame, cur: m.frame});
											}}
										>
											<span>{m.label || mid}</span>
										</div>
									);
								})}
							</div>
						</div>
						<div className="tl-row tl-ruler">
							<div className="tl-label" style={{width: LABEL_W}} />
							<div className="tl-track" style={{width: trackW}} onMouseDown={seekFromEvent}>
								{ticks.map((s) => (
									<div key={s} className="tl-tick" style={{left: s * fps * ppf}}>
										<span>{s}s</span>
									</div>
								))}
							</div>
						</div>
					</div>
					{rows.map((id) => {
						const it = doc.items[id];
						if (!it) return null;
						const live = drag && drag.kind === 'bar' && drag.id === id ? drag : null;
						const start = itemStart(doc, it);
						const from = live ? live.from : start;
						const dur = live ? live.dur : it.durationInFrames;
						const asset = assetOf(it, assets);
						const barW = Math.max(4, dur * ppf);
						const itemLanes = id === selectedId ? lanes : [];
						return (
							<React.Fragment key={id}>
								<div className={'tl-row' + (id === selectedId ? ' selected' : '')}>
									<div className="tl-label" style={{width: LABEL_W}} onClick={() => onSelect(id)} title={it.name || it.id}>
										<span className={`dot t-${it.type}`} />
										{it.name || it.id}
									</div>
									<div className="tl-track" style={{width: trackW}} onMouseDown={seekFromEvent}>
										<div
											className={`tl-bar t-${it.type}`}
											style={{left: from * ppf, width: barW}}
											onMouseDown={(e) => startDrag(e, id, 'move')}
										>
											{asset && <BarMedia item={it} asset={asset} width={barW} ppf={ppf} fps={fps} />}
											<div className="tl-handle l" onMouseDown={(e) => startDrag(e, id, 'left')} />
											<span className="tl-bar-text">{it.type}{it.fromMarker && doc.markers?.[it.fromMarker.marker] ? ' @ marker' : ''}</span>
											<div className="tl-handle r" onMouseDown={(e) => startDrag(e, id, 'right')} />
										</div>
									</div>
								</div>
								{itemLanes.map((lane) => (
									<div key={lane.id} className={'tl-row tl-lane' + (kfSel && kfSel.laneId === lane.id ? ' active' : '')}>
										<div className="tl-label" style={{width: LABEL_W}} onClick={() => onKfSel({laneId: lane.id, index: -1})} title={`${lane.label} animation`}>
											{lane.label}
										</div>
										<div
											className="tl-track"
											style={{width: trackW}}
											onMouseDown={seekFromEvent}
											onDoubleClick={() => addKeyframe(lane, start)}
											title="Double-click to add a keyframe at the playhead"
										>
											<div className="tl-lane-span" style={{left: start * ppf, width: Math.max(4, it.durationInFrames * ppf)}} />
											{lane.keyframes.map((k, i) => {
												const fr = drag && drag.kind === 'kf' && drag.lane.id === lane.id && drag.index === i ? drag.cur : k.frame;
												const selected = !!kfSel && kfSel.laneId === lane.id && kfSel.index === i;
												return (
													<div
														key={i}
														className={'tl-kf' + (selected ? ' selected' : '')}
														style={{left: (start + fr) * ppf}}
														title={`frame ${fr}, value ${k.value}${k.easing ? `, ${k.easing}` : ''}`}
														onMouseDown={(e) => {
															e.stopPropagation();
															onKfSel({laneId: lane.id, index: i});
															if (!readOnly) begin({kind: 'kf', lane, index: i, startX: e.clientX, orig: k.frame, cur: k.frame});
														}}
														onDoubleClick={(e) => e.stopPropagation()}
													/>
												);
											})}
										</div>
									</div>
								))}
								{id === selectedId && curves && (
									<div className="tl-row tl-curve-row">
										<div className="tl-label" style={{width: LABEL_W, cursor: 'default'}}>{curveLane ? `curve: ${curveLane.label}` : 'curve'}</div>
										<div className="tl-track" style={{width: trackW, cursor: 'default'}}>
											{curveLane ? (
												<CurveView lane={curveLane} start={start} dur={it.durationInFrames} trackW={trackW} ppf={ppf} fps={fps} sel={kfSel} frame={frame} />
											) : (
												<span className="muted small-text pad">This item has no animation to plot.</span>
											)}
										</div>
									</div>
								)}
							</React.Fragment>
						);
					})}
					{rows.length === 0 && <div className="muted pad">No items yet. Use the Add buttons above the preview.</div>}
					<div
						className="tl-playhead"
						style={{left: LABEL_W + Math.min(frame, total) * ppf, pointerEvents: 'none'}}
					/>
				</div>
			</div>
		</div>
	);
};
