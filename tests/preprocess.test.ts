/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'ava';
import {normalizeDroppedPath} from '../source/utils/path-utils.js';
import {
	hasPhotoPath,
	onePhotoMessage,
	prepareText,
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

// ── prepareText ──────────────────────────────────────────────────────────────

const prepare = async (text: string) => {
	const {photo, rest} = await prepareText(text);
	return {photo: photo && `${photo.width}x${photo.height}`, rest};
};

test('a photo named in a text goes before the rest of it', async t => {
	const photo = `#"${directory}/photo one.png"`;
	for (const [text, rest] of [
		[dropped('photo one.png'), ''],
		[quoted('photo one.png'), ''],
		[`${photo} and :heart:`, 'and :heart:'],
		[`look ${photo} here`, 'look here'],
		// Only that one, and not the same words in an address
		[`https://example.com/${photo} ${photo}`, `https://example.com/${photo}`],
	] as const) {
		// eslint-disable-next-line no-await-in-loop
		t.deepEqual(await prepare(text), {photo: '1x1', rest});
		// eslint-disable-next-line no-await-in-loop
		t.true(await hasPhotoPath(text));
	}
});

test('with a text goes only one photo', async t => {
	const photo = `#"${directory}/photo one.png"`;
	await t.throwsAsync(prepare(`${photo} ${photo}`), {message: onePhotoMessage});
});

test('no other file is read, wherever its path comes from', async t => {
	// What was sent by mistake must not leave with what is in it
	for (const text of [
		dropped('drop test.txt'),
		`see #"${directory}/drop test.txt"`,
		`(#${directory}/notes.txt)`,
		`#"${directory}/photo one.png" and #${directory}/notes.txt`,
	]) {
		// eslint-disable-next-line no-await-in-loop
		await t.throwsAsync(prepare(text), {message: /^With # only photos/});
	}

	// Part of an address, or only a # in a text
	for (const text of [
		`https://example.com/#${directory}/notes.txt`,
		String.raw`https://example.com/#${directory}/photo\ one.png`,
		'it is #1.5 or #no.such.file',
		`check ${directory}/notes.txt`,
	]) {
		// eslint-disable-next-line no-await-in-loop
		t.deepEqual(await prepare(text), {photo: undefined, rest: text});
	}

	t.false(await hasPhotoPath(`#${path.join(directory, 'notes.txt')} hi`));
});
