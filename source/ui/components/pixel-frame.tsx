import React, {useMemo, type ReactNode} from 'react';
import {Box, Text} from 'ink';
import chalk from 'chalk';
import {mixColors} from '../../utils/colors.js';

type PixelFrameProperties = {
	/** Of what is inside, in cells */
	readonly width: number;
	readonly height: number;
	/** They fade into each other from the first corner to the last one */
	readonly colors: readonly string[];
	readonly children?: ReactNode;
};

/** A cell is twice as high as it is wide: two of them make a square */
const PIXEL_COLUMNS = 2;

const count = (length: number) => Array.from({length}, (_, index) => index);

/** A thin frame made of coloured dots, one row or column on each side. */
export default function PixelFrame({
	width,
	height,
	colors,
	children,
}: PixelFrameProperties) {
	const {top, left, right, bottom} = useMemo(() => {
		const paint = (column: number, row: number) => {
			const pixel = Math.floor(column / PIXEL_COLUMNS);
			const last = Math.floor((width + 1) / PIXEL_COLUMNS) + height + 1;
			return chalk.hex(mixColors(colors, (pixel + row) / last));
		};

		const columns = count(width).map(column => column + 1);
		const rows = count(height).map(row => row + 1);
		return {
			top: columns.map(column => paint(column, 0)('▂')).join(''),
			left: rows.map(row => paint(0, row)('▐')).join('\n'),
			right: rows.map(row => paint(width + 1, row)('▌')).join('\n'),
			// There is no character with only its top full: this is the opposite one
			bottom: columns
				.map(column => paint(column, height + 1).inverse('▆'))
				.join(''),
		};
	}, [width, height, colors]);

	// The empty corners make it look round
	return (
		<Box flexDirection="column" flexShrink={0} width={width + 2}>
			<Text> {top}</Text>
			<Box>
				<Text>{left}</Text>
				<Box width={width} height={height} flexShrink={0}>
					{children}
				</Box>
				<Text>{right}</Text>
			</Box>
			<Text> {bottom}</Text>
		</Box>
	);
}
