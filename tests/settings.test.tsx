/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs';
import process from 'node:process';
import React from 'react';
import test from 'ava';
import {render} from 'ink-testing-library';
import {FakeConnector, delay, makeHub} from './_fake-chat.js';
import {configFile} from './_temporary-home.js';

const {default: SettingsView} =
	await import('../source/ui/components/settings-view.js');
const {HubContext} = await import('../source/ui/context/hub-context.js');
const {default: Config} = await import('../source/commands/config.js');
const {ConfigManager} = await import('../source/config.js');
const {areGifsShown, getBackgroundLimit, isStrictConnectionWanted} =
	await import('../source/connectors/instagram/settings.js');
const {getChatSettings} = await import('../source/utils/chat-settings.js');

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
		<HubContext.Provider value={makeHub(connector)}>
			<SettingsView
				onClose={() => {
					isClosed = true;
				}}
			/>
		</HubContext.Provider>,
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
	t.regex(getFrame(), /❯ Thumbnails +‹ medium ›/);
	t.true(getFrame().includes('All is well'));
	await press(RIGHT);
	t.true(getFrame().includes('‹ large ›'));
	t.true(await isSaved('previews: large'));

	// The options go round
	await press(RIGHT);
	t.true(getFrame().includes('‹ off ›'));

	await press('j', 'j', 'j', ' ');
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

test.serial(
	'settings that do not fit scroll with the selected one',
	async t => {
		const connector = Object.assign(new FakeConnector(), {
			settings: Array.from({length: 30}, (_, index) => ({
				key: `service.number${index}`,
				label: `Number ${index}`,
				help: `About ${index}`,
				defaultValue: true,
				options: [{value: true, label: 'on'}],
			})),
		});
		const {lastFrame, stdin, unmount} = render(
			<HubContext.Provider value={makeHub(connector)}>
				<SettingsView onClose={() => undefined} />
			</HubContext.Provider>,
		);
		const getFrame = () => String(lastFrame());
		await delay(100);
		t.regex(getFrame(), /❯ Thumbnails/);
		t.regex(getFrame(), /All is well/);
		t.regex(getFrame(), /Esc: close/);
		for (let count = 0; count < 60; count++) stdin.write('j');
		await delay(200);
		t.regex(getFrame(), /❯ Number 29/);
		t.regex(getFrame(), /About 29/);
		t.regex(getFrame(), /Esc: close/);
		t.false(getFrame().includes('Thumbnails'));
		unmount();
	},
);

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

	// Written by hand, and wrong: never what protects less
	const config = ConfigManager.getInstance();
	for (const wrong of ['false', 'off', '', null, 0, {}]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await config.set('instagram.strictConnection', wrong);
		t.true(isStrictConnectionWanted());
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await config.set('chat.viewOnce', wrong);
		t.false(getChatSettings().viewOnce);
	}

	for (const key of ['chat.previews', 'chat.sound', 'chat.voiceAutoplay']) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await config.set(key, 'false');
	}

	t.like(getChatSettings(), {
		previews: 'off',
		sound: false,
		voiceAutoplay: false,
	});

	for (const wrong of ['true', 'false', 1, []]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await config.set('instagram.gifs', wrong);
		t.false(areGifsShown());
	}

	for (const wrong of ['0', -1, Number.NaN, null]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await config.set('instagram.backgroundLimit', wrong);
		t.is(getBackgroundLimit(), 20);
	}

	await config.set('instagram.strictConnection', 'false');
	t.regex(
		await run('instagram.strictConnection'),
		/: true \(the file says "false", which means nothing\)/,
	);
	await run('instagram.strictConnection', 'false');
	t.false(isStrictConnectionWanted());

	const all = await run();
	t.regex(all, /^chat.previews: /m);
	t.regex(all, /^advanced.dataDir: automatic$/m);
});
