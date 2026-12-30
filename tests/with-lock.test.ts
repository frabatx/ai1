/* eslint-disable @typescript-eslint/no-unsafe-call */

import {fork} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {setTimeout} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import test, {type ExecutionContext} from 'ava';
import {dataDir} from './_temporary-home.js';

const {withLock} = await import('../source/storage/with-lock.js');
const {WindowLock} =
	await import('../source/connectors/whatsapp/window-lock.js');

const holder = fileURLToPath(new URL('_lock-holder.ts', import.meta.url));

/** Another program, a real one, that has already taken a place */
async function startHolder(
	t: ExecutionContext,
	kind: 'file' | 'window',
	filePath: string,
) {
	const child = fork(holder, [kind, filePath], {silent: true});
	const exit = once(child, 'exit');
	const kill = async () => {
		child.kill('SIGKILL');
		await exit;
	};

	t.teardown(kill);
	await once(child, 'message');
	return {child, kill};
}

/** As after hours with the computer closed */
const age = async (place: string) => fs.lutimes(place, 1, 1);

/** Works on a file, and says whether it could within some time */
function tryToWork(filePath: string) {
	let isDone = false;
	const work = withLock(filePath, async () => {
		isDone = true;
	});
	return {work, isDone: () => isDone};
}

test('a file is not taken from a program that is only suspended', async t => {
	const filePath = path.join(dataDir, 'suspended');
	const {child, kill} = await startHolder(t, 'file', filePath);
	child.kill('SIGSTOP');
	await age(`${filePath}.lock`);
	const {work, isDone} = tryToWork(filePath);
	await setTimeout(1000);
	t.false(isDone());

	// Once it is over for real it does not stop the others
	await kill();
	await work;
	t.true(isDone());
});

test('nor is a window, however long the pause', async t => {
	const filePath = path.join(dataDir, 'window');
	const {child, kill} = await startHolder(t, 'window', filePath);
	child.kill('SIGSTOP');
	await age(filePath);
	const window = new WindowLock(filePath);
	await t.throwsAsync(window.take(), {name: 'OtherWindowError'});
	await kill();
	await window.take();
	await t.throwsAsync(new WindowLock(filePath).take(), {
		name: 'OtherWindowError',
	});
	await window.leave();
	await t.throwsAsync(fs.lstat(filePath), {code: 'ENOENT'});
});

test('a number that passed to another program does not hold a place', async t => {
	const filePath = path.join(dataDir, 'restarted');
	const {kill} = await startHolder(t, 'window', filePath);
	const left = await fs.readlink(filePath);
	await kill();
	// After the computer started again its number is of another program
	const owner = JSON.parse(left) as Record<string, unknown>;
	t.is(typeof owner['pid'], 'number');
	const start = 'Thu Jan  1 00:00:00 1970';
	const place = JSON.stringify({...owner, pid: process.ppid, start});
	await fs.unlink(filePath);
	await fs.symlink(place, filePath);
	const window = new WindowLock(filePath);
	await window.take();
	await window.leave();

	// But if it is not known when it started it could be the same one
	const unknown = JSON.stringify({...owner, pid: process.ppid, start: ''});
	await fs.symlink(unknown, filePath);
	await t.throwsAsync(window.take(), {name: 'OtherWindowError'});
	await fs.unlink(filePath);
});

test('of many that find the place of who crashed, one at a time gets it', async t => {
	const filePath = path.join(dataDir, 'crashed');
	const lock = `${filePath}.lock`;
	const {kill} = await startHolder(t, 'file', filePath);
	const left = await fs.readlink(lock);
	await kill();
	let working = 0;
	let most = 0;
	const work = async () => {
		working++;
		most = Math.max(most, working);
		await setTimeout(1);
		working--;
	};

	/* eslint-disable no-await-in-loop -- one round after the other */
	for (let round = 0; round < 20; round++) {
		await fs.symlink(left, lock).catch(() => undefined);
		await Promise.all(
			Array.from({length: 10}, async () => withLock(filePath, work)),
		);
	}
	/* eslint-enable no-await-in-loop */

	t.is(most, 1);
	const names = await fs.readdir(dataDir);
	t.deepEqual(
		names.filter(name => name.startsWith('crashed')),
		[],
	);
});

test('who waits for too long is told, and takes nothing', async t => {
	const filePath = path.join(dataDir, 'busy');
	await startHolder(t, 'file', filePath);
	const work = withLock(
		filePath,
		async () => {
			t.fail();
		},
		{attempts: 5},
	);
	await t.throwsAsync(work, {message: /another window .*close it/i});
	t.regex(await fs.readlink(`${filePath}.lock`), /pid/);
});
