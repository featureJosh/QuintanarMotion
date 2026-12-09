import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {CompositionDoc} from '../shared/types';

type Drag = {
	id: string;
	mode: 'move' | 'left' | 'right';
	startX: number;
	origFrom: number;
	origDur: number;
	from: number;
	dur: number;
};

const LABEL_W = 150;

export const Timeline: React.FC<{
	doc: CompositionDoc;
	selectedId: string | null;
	frame: number;
	readOnly: boolean;
	onSelect: (id: string | null) => void;
	onSeek: (frame: number) => void;
	onCommit: (id: string, from: number, dur: number) => void;
}> = ({doc, selectedId, frame, readOnly, onSelect, onSeek, onCommit}) => {
	const wrapRef = useRef<HTMLDivElement>(null);
	const [wrapW, setWrapW] = useState(800);
	const [zoom, setZoom] = useState(1);
	const [drag, setDrag] = useState<Drag | null>(null);
	const dragRef = useRef<Drag | null>(null);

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

	useEffect(() => {
		if (!drag) return;
		const onMove = (e: MouseEvent) => {
			const d = dragRef.current;
			if (!d) return;
			const df = Math.round((e.clientX - d.startX) / ppf);
			let from = d.origFrom;
			let dur = d.origDur;
			if (d.mode === 'move') from = Math.max(0, d.origFrom + df);
			else if (d.mode === 'left') {
				const nf = Math.min(d.origFrom + d.origDur - 1, Math.max(0, d.origFrom + df));
				dur = d.origDur - (nf - d.origFrom);
				from = nf;
			} else dur = Math.max(1, d.origDur + df);
			const nd = {...d, from, dur};
			dragRef.current = nd;
			setDrag(nd);
		};
		const onUp = () => {
			const d = dragRef.current;
			dragRef.current = null;
			setDrag(null);
			if (d && (d.from !== d.origFrom || d.dur !== d.origDur)) onCommit(d.id, d.from, d.dur);
		};
		window.addEventListener('mousemove', onMove);
		window.addEventListener('mouseup', onUp);
		return () => {
			window.removeEventListener('mousemove', onMove);
			window.removeEventListener('mouseup', onUp);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [drag !== null, ppf, onCommit]);

	const startDrag = (e: React.MouseEvent, id: string, mode: Drag['mode']) => {
		e.stopPropagation();
		onSelect(id);
		if (readOnly) return;
		const it = doc.items[id];
		const d: Drag = {
			id,
			mode,
			startX: e.clientX,
			origFrom: it.from,
			origDur: it.durationInFrames,
			from: it.from,
			dur: it.durationInFrames,
		};
		dragRef.current = d;
		setDrag(d);
	};

	const seekFromEvent = (e: React.MouseEvent) => {
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const f = Math.round((e.clientX - rect.left) / ppf);
		onSeek(Math.max(0, Math.min(total - 1, f)));
	};

	const fps = Math.max(1, doc.fps);
	const secStep = ppf * fps < 40 ? Math.ceil(40 / (ppf * fps)) : 1;
	const ticks: number[] = [];
	for (let s = 0; s * fps <= total; s += secStep) ticks.push(s);

	const rows = doc.order.slice().reverse();

	return (
		<div className="timeline">
			<div className="timeline-bar">
				<span>Timeline</span>
				<label>
					Zoom{' '}
					<input
						type="range"
						min={1}
						max={10}
						step={0.5}
						value={zoom}
						onChange={(e) => setZoom(Number(e.target.value))}
					/>
				</label>
			</div>
			<div className="timeline-scroll" ref={wrapRef}>
				<div style={{width: LABEL_W + trackW + 16, position: 'relative'}}>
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
					{rows.map((id) => {
						const it = doc.items[id];
						if (!it) return null;
						const live = drag && drag.id === id ? drag : null;
						const from = live ? live.from : it.from;
						const dur = live ? live.dur : it.durationInFrames;
						return (
							<div key={id} className={'tl-row' + (id === selectedId ? ' selected' : '')}>
								<div className="tl-label" style={{width: LABEL_W}} onClick={() => onSelect(id)} title={it.name || it.id}>
									<span className={`dot t-${it.type}`} />
									{it.name || it.id}
								</div>
								<div className="tl-track" style={{width: trackW}} onMouseDown={seekFromEvent}>
									<div
										className={`tl-bar t-${it.type}`}
										style={{left: from * ppf, width: Math.max(4, dur * ppf)}}
										onMouseDown={(e) => startDrag(e, id, 'move')}
									>
										<div className="tl-handle l" onMouseDown={(e) => startDrag(e, id, 'left')} />
										<span className="tl-bar-text">{it.type}</span>
										<div className="tl-handle r" onMouseDown={(e) => startDrag(e, id, 'right')} />
									</div>
								</div>
							</div>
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
