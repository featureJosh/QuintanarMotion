// HyperFrames-style HTML items: author HTML + CSS (+ an optional GSAP script),
// drawn in a shadow root so its CSS cannot leak into the page or other items.
// Everything is seeked to the item's local time each frame:
//  - CSS animations are paused (animation-play-state) and every animated element
//    gets animation-delay = <authored delay> - <local time>, so @keyframes are
//    frame-exact. (Seeking with the Web Animations API is not used: Chrome keeps a
//    stale compositor copy of paused transform/opacity animations in screenshots.)
//    CSS transitions are not seeked; animate with @keyframes or GSAP instead.
//  - the script's GSAP timeline is paused and seeked to frame / fps.
import {gsap} from 'gsap';
import React, {useLayoutEffect, useRef} from 'react';
import {continueRender, delayRender, useCurrentFrame, useVideoConfig} from 'remotion';
import type {HtmlProps} from '../shared/types';

type Built = {root: HTMLElement; tl: gsap.core.Timeline | null; ctx: gsap.Context | null};

const BASE_CSS =
	':host{display:block;width:100%;height:100%;overflow:hidden;contain:content}' +
	'.qm-root{width:100%;height:100%;position:relative;box-sizing:border-box}' +
	// Nothing may run on wall-clock time; the renderer seeks every animation.
	'*,*::before,*::after{animation-play-state:paused!important}';

const runScript = (script: string, root: HTMLElement): {tl: gsap.core.Timeline | null; ctx: gsap.Context | null} => {
	const tl = gsap.timeline({paused: true});
	const before = new Set(gsap.globalTimeline.getChildren(false, true, true));
	let ctx: gsap.Context | null = null;
	try {
		// eslint-disable-next-line no-new-func
		const fn = new Function('gsap', 'root', 'timeline', script) as (g: typeof gsap, r: HTMLElement, t: gsap.core.Timeline) => void;
		ctx = gsap.context(() => fn(gsap, root, tl));
		// Tweens the script made outside `timeline` would run on the clock: move them into it.
		for (const child of gsap.globalTimeline.getChildren(false, true, true)) {
			if (child !== tl && !before.has(child)) tl.add(child, 0);
		}
		return {tl, ctx};
	} catch (e) {
		console.warn('[quintanar] html item script failed, skipped:', e);
		try {
			ctx?.revert();
		} catch {
			// ignore
		}
		tl.kill();
		return {tl: null, ctx: null};
	}
};

const parseTime = (d: string): number => {
	const s = d.trim();
	const v = parseFloat(s);
	if (!Number.isFinite(v)) return 0;
	return s.endsWith('ms') ? v / 1000 : v;
};

const seek = (b: Built | null, seconds: number) => {
	if (!b) return;
	if (b.tl) {
		try {
			b.tl.seek(seconds, true);
		} catch (e) {
			console.warn('[quintanar] html item timeline failed:', e);
			b.tl = null;
		}
	}
	// CSS animations: paused, with animation-delay = authored delay - local time.
	for (const el of Array.from(b.root.querySelectorAll<HTMLElement>('*'))) {
		let authored = el.dataset.qmDelay;
		if (authored === undefined) {
			const cs = getComputedStyle(el);
			if (!cs.animationName || cs.animationName === 'none') continue;
			authored = cs.animationDelay;
			el.dataset.qmDelay = authored;
		}
		el.style.animationDelay = authored
			.split(',')
			.map((d) => `${parseTime(d) - seconds}s`)
			.join(',');
	}
};

export const HtmlBody: React.FC<{props: HtmlProps}> = ({props}) => {
	const frame = useCurrentFrame();
	const {fps} = useVideoConfig();
	const hostRef = useRef<HTMLDivElement>(null);
	const built = useRef<Built | null>(null);
	const html = typeof props.html === 'string' ? props.html : '';
	const css = typeof props.css === 'string' ? props.css : '';
	const script = typeof props.script === 'string' ? props.script : '';
	const seconds = Math.max(0, frame) / fps;
	const secondsRef = useRef(seconds);
	secondsRef.current = seconds;

	useLayoutEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const shadow = host.shadowRoot ?? host.attachShadow({mode: 'open'});
		shadow.innerHTML = '';
		const base = document.createElement('style');
		base.textContent = BASE_CSS;
		const user = document.createElement('style');
		user.textContent = css;
		const root = document.createElement('div');
		root.className = 'qm-root';
		root.innerHTML = html; // <script> tags inside html do not run; use the script prop
		shadow.append(base, user, root);

		// Wait for images inside the block before the frame is captured.
		const pending = Array.from(root.querySelectorAll('img')).filter((img) => !img.complete);
		if (pending.length > 0) {
			const handle = delayRender('html item images', {timeoutInMilliseconds: 30000});
			Promise.all(
				pending.map((img) => new Promise<void>((res) => {
					img.addEventListener('load', () => res(), {once: true});
					img.addEventListener('error', () => res(), {once: true});
				})),
			).then(() => continueRender(handle));
		}

		const {tl, ctx} = script.trim() ? runScript(script, root) : {tl: null, ctx: null};
		const b: Built = {root, tl, ctx};
		built.current = b;
		seek(b, secondsRef.current);
		return () => {
			built.current = null;
			try {
				ctx?.revert();
			} catch {
				// ignore
			}
			tl?.kill();
		};
	}, [html, css, script]);

	useLayoutEffect(() => {
		seek(built.current, seconds);
	});

	return (
		<div
			ref={hostRef}
			style={{
				width: '100%',
				height: '100%',
				background: typeof props.background === 'string' ? props.background : undefined,
			}}
		/>
	);
};
