/* eslint-disable @typescript-eslint/no-unsafe-call */

import {setInterval} from 'node:timers/promises';
import {stripVTControlCharacters} from 'node:util';
import React from 'react';
import test from 'ava';
import {Box, Text} from 'ink';
import {InkPictureProvider} from 'ink-picture';
import {Jimp} from 'jimp';
import {render} from 'ink-testing-library';
import {Hub} from '../source/chat/hub.js';
import {HubContext} from '../source/ui/context/hub-context.js';
import {keepPhoto} from '../source/ui/hooks/use-photo-file.js';
import PixelFrame from '../source/ui/components/pixel-frame.js';
import {mixColors} from '../source/utils/colors.js';
// eslint-disable-next-line import-x/no-unassigned-import -- keep settings in a temporary home
import './_temporary-home.js';

const {default: MediaPreview} =
	await import('../source/ui/components/media-preview.js');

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

const makePhoto = async (
	hub: Hub,
	ref: string,
	width: number,
	height: number,
) => {
	const photo = new Jimp({width, height, color: 0xff_00_00_ff});
	const data: Parameters<typeof keepPhoto>[2] =
		await photo.getBuffer('image/png');
	keepPhoto(hub, ref, data);
};

async function waitFor(frames: string[], command: string) {
	const end = performance.now() + 2000;
	for await (const _ of setInterval(10)) {
		if (frames.some(frame => frame.includes(command))) return;
		if (performance.now() > end) break;
	}

	throw new Error(`Missing terminal image command ${command}`);
}

for (const protocol of ['kitty', 'iterm2']) {
	test(`${protocol} places each thumbnail in exactly the cells inside its frame`, async t => {
		const hub = new Hub([]);
		await makePhoto(hub, 'wide', 160, 90);
		await makePhoto(hub, 'tall', 90, 160);
		const preview = (ref: string, rows: number) => (
			<MediaPreview
				label="Photo"
				viewNumber={1}
				image={{ref, width: 1, height: 1}}
				colors={['#ff0000']}
				size="medium"
				viewportRows={rows}
			/>
		);
		const chat = (columns: number, rows = 28) => (
			<InkPictureProvider
				terminalInfo={{
					cellWidth: 17,
					cellHeight: 41,
					supportsKittyGraphics: protocol === 'kitty',
					supportsITerm2Graphics: protocol === 'iterm2',
				}}
			>
				<HubContext.Provider value={hub}>
					<Box flexDirection="column" width={columns}>
						<Text>Header</Text>
						{preview('wide', rows)}
						{preview('tall', rows)}
						<Text>Next message</Text>
					</Box>
				</HubContext.Provider>
			</InkPictureProvider>
		);
		const app = render(chat(60));
		t.teardown(app.unmount);
		const {frames}: {frames: string[]} = app;
		const getFrame = () =>
			stripVTControlCharacters(
				[...frames].reverse().find(frame => frame.includes('Next message')) ??
					'',
			);
		const placement = (width: number, height: number) =>
			protocol === 'kitty'
				? `,c=${width},r=${height},`
				: `;width=${width};height=${height};`;
		await waitFor(frames, placement(34, 8));
		await waitFor(frames, placement(17, 12));
		const lines = getFrame().split('\n');
		t.is(lines[1]?.trim(), '▂'.repeat(34));
		t.is(lines[10]?.trim(), '▆'.repeat(34));
		t.is(lines[11]?.trim(), '▂'.repeat(17));
		t.is(lines[24]?.trim(), '▆'.repeat(17));
		t.is(lines[25], 'Next message');
		t.is(getFrame().split('[1] Photo').length, 3);

		frames.length = 0;
		app.rerender(chat(33));
		await waitFor(frames, placement(18, 5));
		t.is(getFrame().split('\n')[1]?.trim(), '▂'.repeat(18));
		t.true(getFrame().includes('[1] Photo'));

		// The composer can grow, leaving just six rows for the picture and frame.
		frames.length = 0;
		app.rerender(chat(60, 6));
		await waitFor(frames, placement(18, 4));
		t.is(getFrame().split('\n')[6]?.trim(), '▆'.repeat(18));
	});
}
