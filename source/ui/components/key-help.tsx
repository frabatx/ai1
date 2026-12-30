import React from 'react';
import {Box, Text, useWindowSize} from 'ink';
import stringWidth from 'string-width';
import type {KeyHint} from '../../utils/key-hints.js';

type KeyHelpProperties = {
	/** From the most to the least useful: the last ones go when space ends */
	readonly hints: readonly KeyHint[];
	/** How to go back, always there, on the right */
	readonly back?: KeyHint;
	/** Takes the place of the keys for as long as it is there */
	readonly message?: string;
	readonly isError?: boolean;
};

const GAP = 3;
const getWidth = ([key, action]: KeyHint) =>
	stringWidth(key) + 1 + stringWidth(action);

function Hint({hint: [key, action]}: {readonly hint: KeyHint}) {
	return (
		<Text dimColor>
			<Text bold>{key}</Text> {action}
		</Text>
	);
}

/** As many keys as fit in a space: the last ones go first. */
export function HintRow({
	hints,
	space,
	isAtEnd = false,
}: {
	readonly hints: readonly KeyHint[];
	/** In characters */
	readonly space: number;
	readonly isAtEnd?: boolean;
}) {
	const visible: KeyHint[] = [];
	let left = space;
	for (const hint of hints) {
		if (getWidth(hint) <= left) visible.push(hint);
		left -= getWidth(hint) + GAP;
	}

	return (
		<Box
			flexGrow={1}
			flexShrink={1}
			flexBasis={0}
			columnGap={GAP}
			overflow="hidden"
			justifyContent={isAtEnd ? 'flex-end' : undefined}
		>
			{visible.map(hint => (
				<Hint key={hint[0]} hint={hint} />
			))}
		</Box>
	);
}

/** Last row of the screen: what can be done now, or what just happened. */
export default function KeyHelp({
	hints,
	back,
	message,
	isError = false,
}: KeyHelpProperties) {
	const {columns} = useWindowSize();
	const space = columns - 1 - (back ? getWidth(back) + GAP : 0);

	return (
		<Box
			width="100%"
			height={1}
			flexShrink={0}
			columnGap={GAP}
			paddingRight={1}
		>
			{message ? (
				<Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
					<Text wrap="truncate" color={isError ? 'red' : 'yellow'}>
						{message}
					</Text>
				</Box>
			) : (
				<HintRow hints={hints} space={space} />
			)}
			{back && (
				<Box flexShrink={0}>
					<Hint hint={back} />
				</Box>
			)}
		</Box>
	);
}
