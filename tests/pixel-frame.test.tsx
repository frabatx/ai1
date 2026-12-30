/* eslint-disable @typescript-eslint/no-unsafe-call */

import {stripVTControlCharacters} from 'node:util';
import React from 'react';
import test from 'ava';
import {Text} from 'ink';
import {render} from 'ink-testing-library';
import PixelFrame from '../source/ui/components/pixel-frame.js';
import {mixColors} from '../source/utils/colors.js';

test('colours fade into each other along a line', t => {
	const colors = ['#000000', '#ffffff', '#ff0000'];
	t.is(mixColors(colors, 0), '#000000');
	t.is(mixColors(colors, 0.25), '#808080');
	t.is(mixColors(colors, 0.5), '#ffffff');
	t.is(mixColors(colors, 1), '#ff0000');
	// Never out of it
	t.is(mixColors(colors, -1), '#000000');
	t.is(mixColors(colors, 2), '#ff0000');
	t.is(mixColors(['#123456'], 0.7), '#123456');
});

test('the frame goes all around what is inside', t => {
	const {lastFrame, unmount} = render(
		<PixelFrame width={4} height={2} colors={['#ff0000', '#0000ff']}>
			<Text>abcd</Text>
		</PixelFrame>,
	);
	t.is(
		stripVTControlCharacters(String(lastFrame())),
		[' ▂▂▂▂', '▐abcd▌', '▐    ▌', ' ▆▆▆▆'].join('\n'),
	);
	unmount();
});
