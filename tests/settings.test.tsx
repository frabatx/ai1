/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs';
import process from 'node:process';
import React from 'react';
import test from 'ava';
import {render} from 'ink-testing-library';
import {FakeConnector, delay} from './_fake-chat.js';
import {configFile} from './_temporary-home.js';

const {default: SettingsView} =
	await import('../source/ui/components/settings-view.js');
const {ConnectorContext} =
	await import('../source/ui/context/connector-context.js');
const {default: Config} = await import('../source/commands/config.js');
const {ConfigManager} = await import('../source/config.js');

const RIGHT = '\u001B[C';

// The file is written after the screen changes
const isSaved = async (text: string) => {
	for (let attempt = 0; attempt < 30; attempt++) {
		if (fs.readFileSync(configFile, 'utf8').includes(text)) return true;
		// eslint-disable-next-line no-await-in-loop -- wait and look again
		await delay(100);
	}

	return false;
};

test.serial('settings change with the arrows, and at once', async t => {
	await ConfigManager.getInstance().initialize();
	let isClosed = false;
	const connector = Object.assign(new FakeConnector(), {
		settings: [
			{
				key: 'service.color',
				label: 'Color',
				help: 'Only here',
				defaultValue: 'red',
				options: ['red', 'blue'].map(value => ({value, label: value})),
			},
		],
	});
	const {lastFrame, stdin, unmount} = render(
		<ConnectorContext.Provider value={connector}>
			<SettingsView
				onClose={() => {
					isClosed = true;
				}}
			/>
		</ConnectorContext.Provider>,
	);
	const getFrame = () => String(lastFrame());
	const press = async (...keys: string[]) => {
		for (const key of keys) {
			stdin.write(key);
			// eslint-disable-next-line no-await-in-loop -- one key at a time
			await delay(100);
		}
	};

	await delay(100);
	t.regex(getFrame(), /❯ Thumbnails +‹ small ›/);
	t.true(getFrame().includes('All is well'));
	await press(RIGHT);
	t.true(getFrame().includes('‹ large ›'));
	t.true(await isSaved('previews: large'));

	// The options go round
	await press(RIGHT);
	t.true(getFrame().includes('‹ off ›'));

	await press('j', ' ');
	t.regex(getFrame(), /❯ Reels +‹ off ›/);
	t.true(await isSaved('reels: false'));

	// Those of the service come last
	await press(...Array.from({length: 20}, () => 'j'), RIGHT);
	t.regex(getFrame(), /❯ Color +‹ blue ›/);
	t.true(await isSaved('color: blue'));

	await press('q');
	t.true(isClosed);
	unmount();
});

test.serial('the config command changes only what it knows', async t => {
	const run = async (key?: string, value?: string) => {
		const {lastFrame, unmount} = render(<Config args={[key, value]} />);
		await delay(100);
		const frame = String(lastFrame());
		unmount();
		return frame;
	};

	t.regex(await run('chat.voiceSpeed', '1.5x'), /^chat.voiceSpeed: 1.5$/);
	t.regex(await run('chat.voiceSpeed', '1.25'), /^chat.voiceSpeed: 1.25$/);
	t.regex(await run('chat.voiceSpeed', 'default'), /^chat.voiceSpeed: 1$/);
	t.regex(await run('instagram.gifs', 'on'), /^instagram.gifs: true$/);
	t.true(await isSaved('gifs: true'));
	t.regex(await run('instagram.gifs', 'perhaps'), /can be true, false/);
	t.regex(await run('instagram.gifs'), /true/);
	t.regex(await run('chat.none', '1'), /"chat.none" is not a setting/);
	t.false(fs.readFileSync(configFile, 'utf8').includes('none'));
	t.is(process.exitCode, 1);
	process.exitCode = undefined;

	const all = await run();
	t.regex(all, /^chat.previews: /m);
	t.regex(all, /^advanced.dataDir: automatic$/m);
});
