import React, {useMemo} from 'react';
import {Box, Text} from 'ink';
import {encode} from 'uqr';

/** What a phone needs around it to find where it starts */
const BORDER = 2;
const BLOCKS = {
	true: {true: '█', false: '▀'},
	false: {true: '▄', false: ' '},
} as const;

/** A code to frame with a phone: each character has two of its rows. */
export default function QrCode({text}: {readonly text: string}) {
	const lines = useMemo(() => {
		const {data, size} = encode(text, {ecc: 'L', border: BORDER});
		return Array.from({length: Math.ceil(size / 2)}, (_, line) =>
			data[line * 2]!.map((isDark, column) => {
				const isDarkBelow = data[line * 2 + 1]?.[column] ?? false;
				return BLOCKS[`${isDark}`][`${isDarkBelow}`];
			}).join(''),
		);
	}, [text]);

	return (
		<Box flexDirection="column" flexShrink={0}>
			{lines.map((line, index) => (
				// Dark on light, whatever the colours of the terminal: some phones do
				// not read it the other way round
				<Text key={index} color="#000000" backgroundColor="#ffffff">
					{line}
				</Text>
			))}
		</Box>
	);
}
