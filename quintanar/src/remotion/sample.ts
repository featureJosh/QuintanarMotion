import type {CompositionDoc, RendererProps} from '../shared/types';

export const sampleDoc: CompositionDoc = {
	schema: 1,
	slug: 'sample',
	title: 'Sample',
	width: 1280,
	height: 720,
	fps: 30,
	durationInFrames: 180,
	background: '#101820',
	markers: {
		beat: {frame: 30, label: 'Cards in'},
	},
	items: {
		bar: {
			id: 'bar',
			type: 'shape',
			name: 'Accent bar',
			from: 0,
			durationInFrames: 180,
			layout: {x: 0, y: 680, width: 1280, height: 40},
			props: {shape: 'rect', fill: '#e4572e'},
			animations: {
				a1: {
					property: 'y',
					keyframes: [
						{frame: 0, value: 720, easing: 'expo.out'},
						{frame: 20, value: 680},
					],
				},
			},
		},
		title: {
			id: 'title',
			type: 'text',
			name: 'Title',
			from: 0,
			durationInFrames: 180,
			layout: {x: 60, y: 36, width: 560, height: 180},
			props: {
				text: 'Hello from QuintanarMotion\nMotion, made together',
				fontFamily: 'Inter',
				fontSize: 48,
				fontWeight: 700,
				color: '#ffffff',
				align: 'left',
				reveal: {by: 'line', stagger: 10, style: 'mask', duration: 18, easing: 'expo.out'},
			},
			animations: {
				slide: {
					property: 'x',
					keyframes: [
						{frame: 0, value: 20, easing: 'power3.out'},
						{frame: 30, value: 60},
					],
				},
			},
		},
		subtitle: {
			id: 'subtitle',
			type: 'text',
			name: 'Subtitle',
			from: 20,
			durationInFrames: 160,
			layout: {x: 60, y: 222, width: 680, height: 40},
			props: {
				text: 'Easing, reveals, paths, HTML, 3D and code',
				fontFamily: 'Inter',
				fontSize: 26,
				fontWeight: 400,
				color: '#9fb3c8',
				reveal: {by: 'word', stagger: 3, style: 'blur', duration: 12, from: 'center'},
			},
		},
		arrow: {
			id: 'arrow',
			type: 'shape',
			name: 'Path follower',
			from: 0,
			durationInFrames: 180,
			layout: {x: 0, y: 0, width: 56, height: 24},
			props: {shape: 'rect', fill: '#29b6f6', radius: 12},
			animations: {
				along: {
					property: 'path',
					svgPath: 'M 40 640 C 260 520 420 700 640 620 S 1000 520 1200 620',
					autoRotate: true,
					keyframes: [
						{frame: 0, value: 0, easing: 'sine.inOut'},
						{frame: 150, value: 1},
					],
				},
			},
		},
		card: {
			id: 'card',
			type: 'html',
			name: 'Stats card',
			from: 0,
			fromMarker: {marker: 'beat', offset: 0},
			durationInFrames: 150,
			layout: {x: 780, y: 40, width: 440, height: 220},
			props: {
				html:
					'<div class="card"><h2>Weekly views</h2><div class="bars">' +
					'<span class="bar" style="height:40%"></span><span class="bar" style="height:70%"></span>' +
					'<span class="bar" style="height:55%"></span><span class="bar" style="height:90%"></span>' +
					'<span class="bar" style="height:65%"></span></div><i class="dot"></i></div>',
				css:
					'.card{height:100%;box-sizing:border-box;padding:20px 24px;border-radius:20px;background:#1d2b3a;font-family:sans-serif;color:#fff;position:relative}' +
					'h2{margin:0 0 12px;font-size:24px;font-weight:600}' +
					'.bars{display:flex;align-items:flex-end;gap:14px;height:130px}' +
					'.bar{flex:1;background:linear-gradient(#ffb74d,#e4572e);border-radius:6px 6px 0 0}' +
					'.dot{position:absolute;right:24px;top:26px;width:16px;height:16px;border-radius:50%;background:#66bb6a;animation:pulse 1s ease-in-out infinite alternate}' +
					'@keyframes pulse{from{transform:scale(0.4);opacity:.4}to{transform:scale(1.3);opacity:1}}',
				script:
					"timeline.from(root.querySelector('.card'), {y: 40, opacity: 0, duration: 0.5, ease: 'power3.out'});\n" +
					"timeline.from(root.querySelectorAll('.bar'), {scaleY: 0, transformOrigin: '50% 100%', duration: 0.6, stagger: 0.12, ease: 'back.out(2)'}, 0.3);",
			},
		},
		cube: {
			id: 'cube',
			type: 'three',
			name: '3D torus',
			from: 0,
			durationInFrames: 180,
			layout: {x: 60, y: 280, width: 500, height: 360},
			props: {
				camera: {position: [0, 0.6, 3], lookAt: [0, 0, 0], fov: 45},
				lights: {
					amb: {kind: 'ambient', intensity: 0.4},
					key: {kind: 'directional', position: [3, 4, 5], intensity: 2},
					rim: {kind: 'point', color: '#29b6f6', position: [-3, 1, -2], intensity: 3},
				},
				objects: {
					ring: {
						kind: 'torus',
						color: '#e4572e',
						metalness: 0.4,
						roughness: 0.3,
						scale: 1.6,
						rotation: [30, 0, 0],
						animations: {
							spin: {property: 'rotation.y', keyframes: [{frame: 0, value: 0, easing: 'linear'}, {frame: 180, value: 360}]},
							pop: {property: 'scale', keyframes: [{frame: 0, value: 0, easing: 'spring-wobbly'}, {frame: 30, value: 1.6}]},
						},
					},
					label: {kind: 'text', text: '3D', color: '#ffffff', position: [0, 0, 0], scale: 0.4},
				},
			},
		},
		snippet: {
			id: 'snippet',
			type: 'code',
			name: 'Code morph',
			from: 0,
			durationInFrames: 180,
			layout: {x: 620, y: 300, width: 600, height: 200},
			props: {
				language: 'ts',
				fontSize: 22,
				theme: 'dark',
				from: 'const total = items\n  .map((i) => i.price)\n  .reduce((a, b) => a + b, 0);',
				code: 'const total = items\n  .filter((i) => i.inStock)\n  .map((i) => i.price * i.qty)\n  .reduce((a, b) => a + b, 0);',
				transitionStart: 60,
				transitionFrames: 30,
				highlight: [2, 3],
			},
		},
	},
	order: ['bar', 'cube', 'snippet', 'card', 'title', 'subtitle', 'arrow'],
};

export const sampleProps: RendererProps = {
	doc: sampleDoc,
	assetBase: '/assets',
};
