import type {CompositionDoc, RendererProps} from '../shared/types';

export const sampleDoc: CompositionDoc = {
	schema: 1,
	slug: 'sample',
	title: 'Sample',
	width: 1280,
	height: 720,
	fps: 30,
	durationInFrames: 120,
	background: '#101820',
	items: {
		bar: {
			id: 'bar',
			type: 'shape',
			name: 'Accent bar',
			from: 0,
			durationInFrames: 120,
			layout: {x: 0, y: 600, width: 1280, height: 120},
			props: {shape: 'rect', fill: '#e4572e'},
			animations: {
				a1: {
					property: 'y',
					keyframes: [
						{frame: 0, value: 720, easing: 'ease-out'},
						{frame: 20, value: 600},
					],
				},
			},
		},
		dot: {
			id: 'dot',
			type: 'shape',
			name: 'Dot',
			from: 10,
			durationInFrames: 110,
			layout: {x: 1000, y: 120, width: 160, height: 160},
			props: {shape: 'circle', fill: '#29b6f6', stroke: '#ffffff', strokeWidth: 6},
			animations: {
				a1: {
					property: 'scale',
					keyframes: [
						{frame: 0, value: 0, easing: 'spring'},
						{frame: 30, value: 1},
					],
				},
				a2: {
					property: 'rotation',
					keyframes: [
						{frame: 0, value: 0, easing: 'linear'},
						{frame: 110, value: 180},
					],
				},
			},
		},
		title: {
			id: 'title',
			type: 'text',
			name: 'Title',
			from: 0,
			durationInFrames: 120,
			layout: {x: 100, y: 240, width: 1000, height: 200},
			props: {
				text: 'Hello from QuintanarMotion',
				fontFamily: 'Inter',
				fontSize: 84,
				fontWeight: 700,
				color: '#ffffff',
				align: 'left',
				reveal: {by: 'word', stagger: 6},
			},
		},
	},
	order: ['bar', 'dot', 'title'],
};

export const sampleProps: RendererProps = {
	doc: sampleDoc,
	assetBase: '/assets',
};
