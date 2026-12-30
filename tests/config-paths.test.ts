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
	t.is(config.get('chat.previews', 'small'), 'small');
	t.is(config.getDownloadDir(), path.join(dataDir, 'downloads'));

	await Promise.all([
		config.set('chat.previews', 'large'),
		config.set('advanced.downloadDir', '~/photos'),
		config.set('chat.reels', false),
	]);
	t.is(config.get('chat.previews', 'small'), 'large');
	t.regex(config.getDownloadDir(), /^\/.*\/photos$/);
	const {mode} = await fs.stat(configFile);
	t.is(mode & 0o777, 0o600);

	await config.set('advanced.downloadDir', undefined);
	await config.set('chat.reels', undefined);
	t.is(await fs.readFile(configFile, 'utf8'), 'chat:\n  previews: large\n');
	// Not something that every object has
	t.is(config.get('chat.constructor', 'none'), 'none');
	await t.throwsAsync(config.set('previews', 1), {message: /section.name/});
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
