/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'ava';
import {configFile, dataDir} from './_temporary-home.js';

const {ConfigManager, getDefaultPaths} = await import('../source/config.js');

test('the files go where the XDG variables say', t => {
	t.deepEqual(
		getDefaultPaths(
			{
				XDG_CONFIG_HOME: '/xdg/config',
				XDG_DATA_HOME: '/xdg/data',
				XDG_STATE_HOME: '/xdg/state',
			},
			'/home/me',
		),
		{
			configFile: '/xdg/config/ai1/config.yaml',
			dataDir: '/xdg/data/ai1',
			logsDir: '/xdg/state/ai1/logs',
		},
	);
	// Missing, empty and relative ones do not count
	t.deepEqual(
		getDefaultPaths(
			{XDG_CONFIG_HOME: '', XDG_DATA_HOME: 'relative/data'},
			'/home/me',
		),
		{
			configFile: '/home/me/.config/ai1/config.yaml',
			dataDir: '/home/me/.local/share/ai1',
			logsDir: '/home/me/.local/state/ai1/logs',
		},
	);
});

test.serial('only what was changed is written, for its owner', async t => {
	const config = ConfigManager.getInstance();
	await config.initialize();
	t.is(config.get('chat.previews'), undefined);
	t.is(config.getDownloadDir(), path.join(dataDir, 'downloads'));

	await Promise.all([
		config.set('chat.previews', 'large'),
		config.set('advanced.downloadDir', '~/photos'),
		config.set('chat.reels', false),
	]);
	t.is(config.get('chat.previews'), 'large');
	t.regex(config.getDownloadDir(), /^\/.*\/photos$/);
	const {mode} = await fs.stat(configFile);
	t.is(mode & 0o777, 0o600);

	await config.set('advanced.downloadDir', undefined);
	await config.set('chat.reels', undefined);
	t.is(await fs.readFile(configFile, 'utf8'), 'chat:\n  previews: large\n');
	// Not something that every object has
	t.is(config.get('chat.constructor'), undefined);
	await t.throwsAsync(config.set('previews', 1), {message: /section.name/});
});

test.serial('what another window has changed stays', async t => {
	const config = ConfigManager.getInstance();
	await fs.mkdir(path.dirname(configFile), {recursive: true});
	await fs.writeFile(configFile, 'instagram:\n  username: alice\n');
	await config.initialize();
	// Logged out, and something of a newer version of the app
	await fs.writeFile(configFile, 'version: 2\nchat:\n  sound: false\n');
	await config.set('chat.reels', false);
	t.is(
		await fs.readFile(configFile, 'utf8'),
		'version: 2\nchat:\n  sound: false\n  reels: false\n',
	);

	// Broken in the meantime: it is not written over
	await fs.writeFile(configFile, 'chat: {');
	await t.throwsAsync(config.set('chat.reels', true), {
		message: /^Cannot read/,
	});
	t.is(await fs.readFile(configFile, 'utf8'), 'chat: {');

	// Kept somewhere else, with only a link here
	const elsewhere = path.join(dataDir, 'my-settings.yaml');
	await fs.mkdir(dataDir, {recursive: true});
	await fs.writeFile(elsewhere, '');
	await fs.rm(configFile);
	await fs.symlink(elsewhere, configFile);
	await config.set('chat.reels', false);
	t.is(await fs.readFile(elsewhere, 'utf8'), 'chat:\n  reels: false\n');
	await fs.rm(configFile);
	t.deepEqual(await fs.readdir(path.dirname(configFile)), []);
});

test.serial('two windows that change something at once keep both', async t => {
	const open = (): ConfigManager => {
		const window: unknown = Reflect.construct(ConfigManager, []);
		return window as ConfigManager;
	};

	for (let turn = 0; turn < 20; turn++) {
		const [first, second] = [open(), open()];
		/* eslint-disable no-await-in-loop -- one race at a time */
		await fs.mkdir(path.dirname(configFile), {recursive: true});
		await fs.writeFile(configFile, 'instagram:\n  username: alice\n');
		await Promise.all([first.initialize(), second.initialize()]);
		await Promise.all([
			first.set('chat.voiceSpeed', 2),
			second.set('instagram.username', undefined),
		]);
		t.is(await fs.readFile(configFile, 'utf8'), 'chat:\n  voiceSpeed: 2\n');
		/* eslint-enable no-await-in-loop */
	}

	await fs.rm(configFile);
});

test.serial('a file that cannot be read is not written over', async t => {
	const config = ConfigManager.getInstance();
	await fs.mkdir(path.dirname(configFile), {recursive: true});
	for (const broken of ['chat: {', 'just some words', '- a\n- b']) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await fs.writeFile(configFile, broken);
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await t.throwsAsync(config.initialize(), {message: /^Cannot read/});
		// eslint-disable-next-line no-await-in-loop -- one at a time
		t.is(await fs.readFile(configFile, 'utf8'), broken);
	}
});
