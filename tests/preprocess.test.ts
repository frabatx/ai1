/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'ava';
import {findDroppedFiles} from '../source/utils/path-utils.js';
import {findMedia} from '../source/chat/preprocess.js';
import {notMediaMessage} from '../source/media/to-send.js';
import {makeVideo} from './_made-up-video.js';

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
	await fs.writeFile(path.join(directory, 'at 9.41\u202FAM.png'), pngBytes);
	await fs.writeFile(path.join(directory, 'clip.mp4'), makeVideo());
});

test.after.always(async () => {
	await fs.rm(directory, {recursive: true, force: true});
});

// Mirrors how Ghostty / Terminal.app insert a dropped file.
const dropped = (name: string) =>
	`${directory}/${name}`.replaceAll(' ', String.raw`\ `);

// Mirrors how VS Code's terminal inserts a dropped file.
const quoted = (name: string, quote = "'") =>
	`${quote}${directory}/${name}${quote}`;

// ── findDroppedFiles ─────────────────────────────────────────────────────────

const inDirectory = (...names: string[]) =>
	names.map(name => path.join(directory, name));

test('a dropped file is found however its path is written', async t => {
	for (const [text, name] of [
		[dropped('notes.txt'), 'notes.txt'],
		[dropped('drop test.txt'), 'drop test.txt'],
		[String.raw`${directory}/it\'s\ here.txt`, "it's here.txt"],
		[String.raw`${directory}/say\ \"hi\".txt`, 'say "hi".txt'],
		[quoted('drop test.txt'), 'drop test.txt'],
		[quoted('drop test.txt', '"'), 'drop test.txt'],
		[quoted('say "hi".txt'), 'say "hi".txt'],
		// Some terminals add a space after it
		[`${dropped('notes.txt')} `, 'notes.txt'],
		// The name of a screenshot has another kind of space
		[
			`${directory}/at 9.41\u202FAM.png`.replaceAll(' ', String.raw`\ `),
			'at 9.41\u202FAM.png',
		],
	] as const) {
		// eslint-disable-next-line no-await-in-loop
		t.deepEqual(await findDroppedFiles(text), inDirectory(name), `for ${text}`);
	}
});

test('several files are dropped together', async t => {
	t.deepEqual(
		await findDroppedFiles(
			`${dropped('drop test.txt')} ${quoted('photo one.png')} ${dropped('notes.txt')}`,
		),
		inDirectory('drop test.txt', 'photo one.png', 'notes.txt'),
	);
});

test('anything else is a text', async t => {
	for (const text of [
		`check ${dropped('notes.txt')}`,
		`${dropped('notes.txt')} please`,
		`'check ${directory}/notes.txt'`,
		// Not a file, or not one that is there
		dropped('missing.txt'),
		quoted('missing.txt'),
		`${dropped('notes.txt')} ${dropped('missing.txt')}`,
		directory,
		'/shrug',
		'notes.txt',
		`#${directory}/notes.txt`,
		`'${directory}/notes.txt"`,
		// Inside quotes a backslash is part of the name
		`'${dropped('drop test.txt')}'`,
		'',
	]) {
		// eslint-disable-next-line no-await-in-loop
		t.is(await findDroppedFiles(text), undefined, `for ${text}`);
	}
});

// ── findMedia ────────────────────────────────────────────────────────────────

const find = async (text: string) => {
	const {paths, rest} = await findMedia(text);
	return {names: paths.map(name => path.basename(name)), rest};
};

test('photos and videos named in a text go before the rest of it', async t => {
	const photo = `#"${directory}/photo one.png"`;
	const video = `#${directory}/clip.mp4`;
	const one = ['photo one.png'];
	for (const [text, names, rest] of [
		[dropped('photo one.png'), one, ''],
		[quoted('photo one.png'), one, ''],
		[
			`${dropped('photo one.png')} ${dropped('clip.mp4')}`,
			[...one, 'clip.mp4'],
			'',
		],
		[`${photo} and :heart:`, one, 'and :heart:'],
		[`look ${photo} here`, one, 'look here'],
		[`look ${photo} and ${video}, nice`, [...one, 'clip.mp4'], 'look and nice'],
		// Only that one, and not the same words in an address
		[
			`https://example.com/${photo} ${photo}`,
			one,
			`https://example.com/${photo}`,
		],
	] as const) {
		// eslint-disable-next-line no-await-in-loop
		t.deepEqual(await find(text), {names: [...names], rest}, `for ${text}`);
	}
});

test('no other file is read, wherever its path comes from', async t => {
	// What was sent by mistake must not leave with what is in it
	for (const text of [
		dropped('drop test.txt'),
		`${dropped('photo one.png')} ${dropped('notes.txt')}`,
		`see #"${directory}/drop test.txt"`,
		`(#${directory}/notes.txt)`,
		`#"${directory}/photo one.png" and #${directory}/notes.txt`,
	]) {
		// eslint-disable-next-line no-await-in-loop
		await t.throwsAsync(find(text), {message: notMediaMessage});
	}

	// Part of an address, or only a # in a text
	for (const text of [
		`https://example.com/#${directory}/notes.txt`,
		String.raw`https://example.com/#${directory}/photo\ one.png`,
		'it is #1.5 or #no.such.file',
		`check ${directory}/notes.txt`,
	]) {
		// eslint-disable-next-line no-await-in-loop
		t.deepEqual(await find(text), {names: [], rest: text});
	}
});
