import React, {useEffect, useState} from 'react';
import {Box, Text} from 'ink';
import {mixColors} from '../../utils/colors.js';

type LoaderProperties = {
	/** What is being waited for */
	readonly text: string;
	/** They run along the bar */
	readonly colors: readonly string[];
	readonly title?: string;
};

const FRAME_MS = 120;
/** Two columns each, to look like pixels */
const PIXELS = 12;

/** What there is to look at while something loads, in the middle of the space. */
export default function Loader({text, colors, title}: LoaderProperties) {
	const [frame, setFrame] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => {
			setFrame(previous => previous + 1);
		}, FRAME_MS);
		return () => {
			clearInterval(timer);
		};
	}, []);

	// There and back, so that it never jumps from the last colour to the first
	const wave = [...colors, ...colors.slice(1, -1).toReversed(), colors[0]!];
	return (
		<Box
			flexGrow={1}
			flexDirection="column"
			alignItems="center"
			justifyContent="center"
		>
			{title && (
				<Box marginBottom={1}>
					<Text bold>{title}</Text>
				</Box>
			)}
			<Text>
				{Array.from({length: PIXELS}, (_, index) => {
					const place = ((index + frame) % PIXELS) / PIXELS;
					return (
						<Text key={index} color={mixColors(wave, place)}>
							▀▀
						</Text>
					);
				})}
			</Text>
			<Box marginTop={1}>
				<Text dimColor>{text}</Text>
			</Box>
		</Box>
	);
}
