import React from 'react';
import {Composition} from 'remotion';
import type {RendererProps} from '../shared/types';
import {DocRenderer} from './Renderer';
import {sampleProps} from './sample';

const pos = (n: unknown, fallback: number, min = 1): number => {
	const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : fallback;
	return Math.max(min, v);
};

export const RemotionRoot: React.FC = () => {
	return (
		<Composition
			id="Quintanar"
			component={DocRenderer}
			width={sampleProps.doc.width}
			height={sampleProps.doc.height}
			fps={sampleProps.doc.fps}
			durationInFrames={sampleProps.doc.durationInFrames}
			defaultProps={sampleProps as RendererProps}
			calculateMetadata={({props}) => {
				const doc = props.doc;
				return {
					width: pos(doc?.width, 1920),
					height: pos(doc?.height, 1080),
					fps: pos(doc?.fps, 30),
					durationInFrames: pos(doc?.durationInFrames, 30),
				};
			}}
		/>
	);
};
