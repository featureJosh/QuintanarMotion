// Declarative 3D items through @remotion/three (frame-synced React Three Fiber).
// Models load through useLoader (Suspense); ThreeCanvas holds the frame until they resolve.
import {useLoader, useThree} from '@react-three/fiber';
import {ThreeCanvas} from '@remotion/three';
import React, {useLayoutEffect, useMemo} from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {evalKeyframes} from './animate';
import type {ThreeLight, ThreeObject, ThreeProps, Vec3} from '../shared/types';

const DEG = Math.PI / 180;
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
const vec = (v: unknown, fallback: Vec3): Vec3 => (isVec3(v) ? v : fallback);
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

class Skip extends React.Component<{children: React.ReactNode}, {failed: boolean}> {
	state = {failed: false};
	static getDerivedStateFromError() {
		return {failed: true};
	}
	componentDidCatch(e: unknown) {
		console.warn('[quintanar] 3D object skipped:', e);
	}
	render() {
		return this.state.failed ? null : this.props.children;
	}
}

const CameraRig: React.FC<{camera: ThreeProps['camera']}> = ({camera}) => {
	const cam = useThree((s) => s.camera) as THREE.PerspectiveCamera;
	const [px, py, pz] = vec(camera?.position, [0, 0, 5]);
	const [lx, ly, lz] = vec(camera?.lookAt, [0, 0, 0]);
	const fov = num(camera?.fov, 50);
	useLayoutEffect(() => {
		cam.position.set(px, py, pz);
		cam.lookAt(lx, ly, lz);
		if (cam.fov !== fov) {
			cam.fov = fov;
			cam.updateProjectionMatrix();
		}
	});
	return null;
};

const Light: React.FC<{light: ThreeLight}> = ({light}) => {
	const color = typeof light.color === 'string' ? light.color : '#ffffff';
	const position = vec(light.position, [5, 5, 5]);
	switch (light.kind) {
		case 'ambient':
			return <ambientLight color={color} intensity={num(light.intensity, 0.5)} />;
		case 'directional':
			return <directionalLight color={color} intensity={num(light.intensity, 1.5)} position={position} />;
		case 'point':
			return <pointLight color={color} intensity={num(light.intensity, 1.5)} position={position} decay={0} />;
		case 'spot':
			return <spotLight color={color} intensity={num(light.intensity, 1.5)} position={position} decay={0} angle={0.6} penumbra={0.3} />;
		default:
			return null;
	}
};

// Text drawn onto a canvas texture (no font download, same pixels on every render).
const useTextTexture = (text: string, color: string) =>
	useMemo(() => {
		const size = 128;
		const font = `bold ${size}px sans-serif`;
		const lines = text.split('\n');
		const c = document.createElement('canvas');
		const ctx = c.getContext('2d')!;
		ctx.font = font;
		const w = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
		const lh = size * 1.2;
		c.width = Math.ceil(w + size * 0.2);
		c.height = Math.ceil(lh * lines.length);
		ctx.font = font;
		ctx.fillStyle = color;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		lines.forEach((l, i) => ctx.fillText(l, c.width / 2, lh * (i + 0.5)));
		const tex = new THREE.CanvasTexture(c);
		tex.colorSpace = THREE.SRGBColorSpace;
		tex.anisotropy = 4;
		return {tex, aspect: c.width / c.height, lines: lines.length};
	}, [text, color]);

const TextMesh: React.FC<{o: ThreeObject}> = ({o}) => {
	const {tex, aspect, lines} = useTextTexture(typeof o.text === 'string' ? o.text : '', typeof o.color === 'string' ? o.color : '#ffffff');
	return (
		<mesh>
			<planeGeometry args={[aspect * lines, lines]} />
			<meshBasicMaterial map={tex} transparent side={THREE.DoubleSide} toneMapped={false} />
		</mesh>
	);
};

// A model that cannot load becomes an empty group (with a warning) instead of an
// uncaught error, which would fail the whole render.
class SafeGLTFLoader extends GLTFLoader {
	load(...args: Parameters<GLTFLoader['load']>) {
		const [url, onLoad, onProgress] = args;
		super.load(url, onLoad, onProgress, (err) => {
			console.warn(`[quintanar] 3D model ${url} could not load, skipped:`, err);
			onLoad({scene: new THREE.Group()} as unknown as Parameters<typeof onLoad>[0]);
		});
	}
}

const Model: React.FC<{url: string}> = ({url}) => {
	const gltf = useLoader(SafeGLTFLoader, url);
	const scene = useMemo(() => gltf.scene.clone(true), [gltf]);
	return <primitive object={scene} />;
};

const Geometry: React.FC<{kind: ThreeObject['kind']}> = ({kind}) => {
	switch (kind) {
		case 'sphere':
			return <sphereGeometry args={[0.5, 64, 32]} />;
		case 'cylinder':
			return <cylinderGeometry args={[0.5, 0.5, 1, 64]} />;
		case 'torus':
			return <torusGeometry args={[0.35, 0.15, 48, 128]} />;
		case 'plane':
			return <planeGeometry args={[1, 1]} />;
		case 'box':
		default:
			return <boxGeometry args={[1, 1, 1]} />;
	}
};

const Obj: React.FC<{o: ThreeObject; resolve: (src: unknown) => string | null}> = ({o, resolve}) => {
	const frame = useCurrentFrame();
	const {fps} = useVideoConfig();
	const pos = [...vec(o.position, [0, 0, 0])] as Vec3;
	const rot = [...vec(o.rotation, [0, 0, 0])] as Vec3;
	const sc: Vec3 = isVec3(o.scale) ? [...o.scale] : ([num(o.scale, 1), num(o.scale, 1), num(o.scale, 1)] as Vec3);
	if (o.animations && typeof o.animations === 'object') {
		for (const a of Object.values(o.animations)) {
			if (!a || typeof a.property !== 'string') continue;
			const v = evalKeyframes(a.keyframes, frame, fps);
			if (v === null) continue;
			const [group, axis] = a.property.split('.');
			const i = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
			if (group === 'position') pos[i] = v;
			else if (group === 'rotation') rot[i] = v;
			else if (group === 'scale') sc[0] = sc[1] = sc[2] = v;
		}
	}
	let body: React.ReactNode;
	if (o.kind === 'model') {
		const url = resolve(o.src);
		body = url ? <Model url={url} /> : null;
	} else if (o.kind === 'text') {
		body = <TextMesh o={o} />;
	} else {
		body = (
			<mesh>
				<Geometry kind={o.kind} />
				<meshStandardMaterial
					color={typeof o.color === 'string' ? o.color : '#cccccc'}
					metalness={num(o.metalness, 0.1)}
					roughness={num(o.roughness, 0.5)}
					wireframe={o.wireframe === true}
					side={o.kind === 'plane' ? THREE.DoubleSide : THREE.FrontSide}
				/>
			</mesh>
		);
	}
	return (
		<group position={pos} rotation={[rot[0] * DEG, rot[1] * DEG, rot[2] * DEG]} scale={sc}>
			<Skip>{body}</Skip>
		</group>
	);
};

export const ThreeBody: React.FC<{
	props: ThreeProps;
	width: number;
	height: number;
	resolve: (src: unknown) => string | null;
}> = ({props, width, height, resolve}) => {
	const lights = props.lights && typeof props.lights === 'object' ? Object.entries(props.lights) : null;
	const objects = props.objects && typeof props.objects === 'object' ? Object.entries(props.objects) : [];
	const w = Math.max(1, Math.round(width));
	const h = Math.max(1, Math.round(height));
	return (
		<ThreeCanvas
			width={w}
			height={h}
			camera={{position: vec(props.camera?.position, [0, 0, 5]), fov: num(props.camera?.fov, 50)}}
			style={{background: typeof props.background === 'string' ? props.background : 'transparent'}}
			gl={{antialias: true, alpha: true, preserveDrawingBuffer: true}}
		>
			<CameraRig camera={props.camera} />
			{lights
				? lights.map(([id, l]) => (l && typeof l === 'object' ? <Light key={id} light={l} /> : null))
				: (
					<>
						<ambientLight intensity={0.5} />
						<directionalLight position={[5, 5, 5]} intensity={1.5} />
					</>
				)}
			{objects.map(([id, o]) => (o && typeof o === 'object' ? <Obj key={id} o={o} resolve={resolve} /> : null))}
		</ThreeCanvas>
	);
};
