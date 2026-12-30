/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs';
import React from 'react';
import test from 'ava';
import {render} from 'ink-testing-library';
import {configFile} from './_temporary-home.js';

const {default: SettingsView} =
	await import('../source/ui/components/settings-view.js');
const {ConfigManager} = await import('../source/config.js');

const tick = async () =>
	new Promise(resolve => {
		setTimeout(resolve, 100);
	});

// The file is written after the screen changes
const isSaved = async (text: string) => {
	for (let attempt = 0; attempt < 30; attempt++) {
		if (fs.readFileSync(configFile, 'utf8').includes(text)) return true;
		// eslint-disable-next-line no-await-in-loop -- wait and look again
		await tick();
	}

	return false;
};

test('settings change with the arrows and are saved at once', async t => {
	await ConfigManager.getInstance().initialize();
	let isClosed = false;
	const {lastFrame, stdin, unmount} = render(
		<SettingsView
			usage={{lastHour: 7, background: 2, total: 30}}
			onClose={() => {
				isClosed = true;
			}}
		/>,
	);
	await tick();
	const getFrame = () => String(lastFrame());
	t.regex(getFrame(), /❯ Compact view +‹ off ›/);
	t.regex(getFrame(), /Thumbnails +large/);
	t.true(getFrame().includes('7 in the last hour (2 automatic), 30 since'));

	// Until it is chosen, the size of the thumbnails depends on the layout
	stdin.write('\u001B[C');
	await tick();
	t.regex(getFrame(), /❯ Compact view +‹ on ›/);
	t.regex(getFrame(), /Thumbnails +small/);
	t.true(await isSaved('compact: true'));

	stdin.write('j');
	await tick();
	stdin.write('\u001B[C');
	await tick();
	t.true(getFrame().includes('‹ large ›'));
	t.true(await isSaved('previews: large'));

	// The options go round
	stdin.write('\u001B[C');
	await tick();
	t.true(getFrame().includes('‹ off ›'));

	stdin.write('j');
	await tick();
	stdin.write(' ');
	await tick();
	t.regex(getFrame(), /❯ Reels +‹ off ›/);
	t.true(await isSaved('reels: false'));

	stdin.write('q');
	await tick();
	t.true(isClosed);
	unmount();
});
