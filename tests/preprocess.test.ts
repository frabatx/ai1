/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'ava';
import type {Photo} from '../source/media/photo.js';
import {normalizeDroppedPath} from '../source/utils/path-utils.js';
import {
	hasPhotoPath,
	onePhotoMessage,
	preprocessMessage,
} from '../source/chat/preprocess.js';

// ── Helpers ──────────────────────────────────────────────────────────────────

// Smallest valid 1x1 PNG, so file-type detects it as an image.
const pngBytes = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64',
);

let directory = '';

test.before(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai1-drop-'));
	await fs.writeFile(path.join(directory, 'notes.txt'), 'plain');
	await fs.writeFile(path.join(directory, 'drop test.txt'), 'spaced');
	await fs.writeFile(path.join(directory, "it's here.txt"), 'single');
	await fs.writeFile(path.join(directory, 'say "hi".txt'), 'double');
	await fs.writeFile(path.join(directory, 'photo one.png'), pngBytes);
});

test.after.always(async () => {
	await fs.rm(directory, {recursive: true, force: true});
});

function makeConnector() {
	const photos: string[] = [];
	return {
		photos,
		connector: {
			async sendPhoto(_threadId: string, {width, height}: Photo) {
				photos.push(`${width}x${height}`);
				return 'sent';
			},
		},
	};
}

// Mirrors how Ghostty / Terminal.app insert a dropped file.
const dropped = (name: string) =>
	`${directory}/${name}`.replaceAll(' ', String.raw`\ `);

// ── normalizeDroppedPath ─────────────────────────────────────────────────────

test('dropped path without spaces becomes #"path"', async t => {
	t.is(
		await normalizeDroppedPath(dropped('notes.txt')),
		`#"${directory}/notes.txt"`,
	);
});

test('dropped path with escaped spaces is decoded', async t => {
	t.is(
		await normalizeDroppedPath(dropped('drop test.txt')),
		`#"${directory}/drop test.txt"`,
	);
});

test('dropped path with a single quote uses #"path"', async t => {
	t.is(
		await normalizeDroppedPath(dropped("it's here.txt")),
		`#"${directory}/it's here.txt"`,
	);
});

test("dropped path with a double quote uses #'path'", async t => {
	t.is(
		await normalizeDroppedPath(dropped('say "hi".txt')),
		`#'${directory}/say "hi".txt'`,
	);
});

test('path inside normal text is left unchanged', async t => {
	const text = `check ${dropped('notes.txt')}`;
	t.is(await normalizeDroppedPath(text), text);
});

test('non-existent path is left unchanged', async t => {
	const text = dropped('missing.txt');
	t.is(await normalizeDroppedPath(text), text);
});

test('directory path is left unchanged', async t => {
	t.is(await normalizeDroppedPath(directory), directory);
});

test('relative path is left unchanged', async t => {
	t.is(await normalizeDroppedPath('notes.txt'), 'notes.txt');
});

test('slash-prefixed text that is not a file is left unchanged', async t => {
	t.is(await normalizeDroppedPath('/shrug'), '/shrug');
});

test('existing #path syntax is left unchanged', async t => {
	const text = `#${directory}/notes.txt`;
	t.is(await normalizeDroppedPath(text), text);
});

// Mirrors how VS Code's terminal inserts a dropped file.
const quoted = (name: string, quote = "'") =>
	`${quote}${directory}/${name}${quote}`;

test('single-quoted dropped path becomes #"path"', async t => {
	t.is(
		await normalizeDroppedPath(quoted('drop test.txt')),
		`#"${directory}/drop test.txt"`,
	);
});

test('double-quoted dropped path becomes #"path"', async t => {
	t.is(
		await normalizeDroppedPath(quoted('drop test.txt', '"')),
		`#"${directory}/drop test.txt"`,
	);
});

test("single-quoted dropped path with a double quote uses #'path'", async t => {
	t.is(
		await normalizeDroppedPath(quoted('say "hi".txt')),
		`#'${directory}/say "hi".txt'`,
	);
});

test('mismatched quotes are left unchanged', async t => {
	const text = `'${directory}/notes.txt"`;
	t.is(await normalizeDroppedPath(text), text);
});

test('quoted text that is not just a path is left unchanged', async t => {
	const text = `'check ${directory}/notes.txt'`;
	t.is(await normalizeDroppedPath(text), text);
});

test('quoted non-existent path is left unchanged', async t => {
	const text = quoted('missing.txt');
	t.is(await normalizeDroppedPath(text), text);
});

test('backslashes inside quotes are taken literally', async t => {
	const text = `'${dropped('drop test.txt')}'`;
	t.is(await normalizeDroppedPath(text), text);
});

// ── preprocessMessage ────────────────────────────────────────────────────────

test('a text that goes with its own photo sends no other', async t => {
	const {connector, photos} = makeConnector();
	const text = `look #"${path.join(directory, 'photo one.png')}"`;
	await t.throwsAsync(
		preprocessMessage(text, {connector, threadId: 'thread', hasPhoto: true}),
		{message: onePhotoMessage},
	);
	t.deepEqual(photos, []);

	t.true(await hasPhotoPath(text));
	t.false(await hasPhotoPath(`#${path.join(directory, 'notes.txt')} hi`));
});

test('dropped image path is uploaded and removed from the message', async t => {
	const {connector, photos} = makeConnector();
	const result = await preprocessMessage(dropped('photo one.png'), {
		connector,
		threadId: 'thread_1',
	});
	t.deepEqual(photos, ['1x1']);
	t.is(result, '');
});

test('single-quoted dropped image is uploaded and removed from the message', async t => {
	const {connector, photos} = makeConnector();
	const result = await preprocessMessage(quoted('photo one.png'), {
		connector,
		threadId: 'thread_1',
	});
	t.deepEqual(photos, ['1x1']);
	t.is(result, '');
});

test('no other file is read, wherever its path comes from', async t => {
	const {connector, photos} = makeConnector();
	const send = async (text: string) =>
		preprocessMessage(text, {connector, threadId: 'thread_1'});

	// What was sent by mistake must not leave with what is in it
	for (const text of [
		dropped('drop test.txt'),
		dropped('say "hi".txt'),
		`see #"${directory}/drop test.txt"`,
		`(#${directory}/notes.txt)`,
		`#"${directory}/photo one.png" and #${directory}/notes.txt`,
	]) {
		// eslint-disable-next-line no-await-in-loop
		await t.throwsAsync(send(text), {message: /^With # only photos/});
	}

	t.deepEqual(photos, []);

	for (const text of [
		`https://example.com/#${directory}/notes.txt`,
		String.raw`https://example.com/#${directory}/photo\ one.png`,
		'it is #1.5 or #no.such.file',
	]) {
		// eslint-disable-next-line no-await-in-loop
		t.is(await send(text), text);
	}

	t.deepEqual(photos, []);
});

test('path inside normal text is only text', async t => {
	const {connector, photos} = makeConnector();
	const text = `check ${directory}/notes.txt`;
	const result = await preprocessMessage(text, {
		connector,
		threadId: 'thread_1',
	});
	t.deepEqual(photos, []);
	t.is(result, text);
});

test('a photo that cannot be uploaded does not become a message', async t => {
	const connector = {
		async sendPhoto(): Promise<string> {
			throw new Error('No connection');
		},
	};
	await t.throwsAsync(
		preprocessMessage(`look #"${directory}/photo one.png"`, {
			connector,
			threadId: 't',
		}),
		{message: 'No connection'},
	);
});

test('what is left to send is known after each photo, as it was written', async t => {
	const left: string[] = [];
	const {connector} = makeConnector();
	const photo = `#"${directory}/photo one.png"`;
	const sent = await preprocessMessage(`${photo} and ${photo} :heart:`, {
		connector,
		threadId: 't',
		onPhotoSent(rest) {
			left.push(rest);
		},
	});
	t.deepEqual(left, [`and ${photo} :heart:`, 'and :heart:']);
	t.is(sent, 'and ❤️');
});
