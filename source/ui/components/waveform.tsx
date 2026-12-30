import React, {useMemo} from 'react';
import {Text} from 'ink';
import {getWaveBars} from '../../media/waveform.js';

type WaveformProperties = {
	readonly samples: readonly number[] | undefined;
	/** In characters */
	readonly width: number;
	/** How much was heard, from 0 to 1; missing when it is not playing */
	readonly progress?: number;
};

/** The sound wave of a voice message, with what was heard in color. */
export default function Waveform({
	samples,
	width,
	progress,
}: WaveformProperties) {
	const bars = useMemo(() => getWaveBars(samples, width), [samples, width]);
	if (progress === undefined) return <Text>{bars}</Text>;
	const heard = Math.floor(progress * width);
	return (
		<Text>
			<Text color="cyan">{bars.slice(0, heard)}</Text>
			<Text dimColor>{bars.slice(heard)}</Text>
		</Text>
	);
}
