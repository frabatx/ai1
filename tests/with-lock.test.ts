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

// For those that change the disk under everyone
const {serial} = test;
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

serial('who waits for too long is told, and takes nothing', async t => {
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

/** The disk does not answer for some files */
function breakDisk(
	t: ExecutionContext,
	name: 'readlink' | 'unlink' | 'rmdir',
	isBroken: (place: string, count: number) => boolean,
) {
	const original = fs[name] as (place: string) => Promise<unknown>;
	let count = 0;
	const broken = async (place: string) => {
		if (!isBroken(place, count + 1)) return original(place);
		count++;
		throw Object.assign(new Error('Made up'), {code: 'EIO'});
	};

	Object.assign(fs, {[name]: broken});
	t.teardown(() => {
		Object.assign(fs, {[name]: original});
	});
	return () => count;
}

test('a window that takes its place twice leaves it once', async t => {
	const filePath = path.join(dataDir, 'twice');
	const window = new WindowLock(filePath);
	await Promise.all([window.take(), window.take()]);
	await window.leave();
	await t.throwsAsync(fs.lstat(filePath), {code: 'ENOENT'});

	// Also if it leaves before it is there, or takes it again at once
	const taking = window.take();
	await window.leave();
	await taking;
	await t.throwsAsync(fs.lstat(filePath), {code: 'ENOENT'});
	await window.take();
	await Promise.all([window.leave(), window.take()]);
	t.regex(await fs.readlink(filePath), /pid/);
	await window.leave();
	await t.throwsAsync(fs.lstat(filePath), {code: 'ENOENT'});

	// Two together that find someone else: both are told, and it can try again
	await startHolder(t, 'window', filePath);
	const results = await Promise.allSettled([window.take(), window.take()]);
	t.deepEqual(
		results.map(({status}) => status),
		['rejected', 'rejected'],
	);
	await t.throwsAsync(window.take(), {name: 'OtherWindowError'});
	await window.leave();
	t.regex(await fs.readlink(filePath), /pid/);
});

serial(
	'a disk that does not answer is told, and not asked over and over',
	async t => {
		const filePath = path.join(dataDir, 'broken');
		const lock = `${filePath}.lock`;
		await fs.mkdir(dataDir, {recursive: true});
		await fs.symlink('of someone', lock);
		const getCount = breakDisk(
			t,
			'readlink',
			(place, count) => place === lock && count <= 20,
		);
		await t.throwsAsync(
			withLock(filePath, async () => undefined, {attempts: 1}),
			{code: 'EIO'},
		);
		t.is(getCount(), 1);
		await t.throwsAsync(new WindowLock(lock).take(), {code: 'EIO'});
		await fs.unlink(lock);

		// Nor is a folder left by an older version taken for another window
		await fs.mkdir(lock);
		await fs.utimes(lock, 1, 1);
		breakDisk(t, 'rmdir', place => place === lock);
		await t.throwsAsync(
			withLock(filePath, async () => undefined, {attempts: 1}),
			{code: 'EIO'},
		);
	},
);

serial(
	'portable - another window replaces a stale lock folder during cleanup',
	async t => {
		const lock = path.join(dataDir, 'old lock');
		await fs.mkdir(lock, {recursive: true});
		await fs.utimes(lock, 1, 1);
		const owner = new WindowLock(lock);
		const next = new WindowLock(lock);
		const {rmdir} = fs;
		t.teardown(async () => {
			fs.rmdir = rmdir;
			await owner.leave();
			await next.leave();
		});

		// Another window removes the directory after our stat, before our rmdir.
		fs.rmdir = async target => {
			if (target === lock) {
				await rmdir(lock);
				await owner.take();
			}

			return rmdir(target);
		};

		await t.throwsAsync(next.take(), {name: 'OtherWindowError'});
		await owner.leave();
		await next.take();
	},
);

test('a file that changes hands quickly is not a disk that is broken', async t => {
	const filePath = path.join(dataDir, 'quick');
	let count = 0;
	await Promise.all(
		Array.from({length: 40}, async () =>
			withLock(filePath, async () => {
				count++;
			}),
		),
	);
	t.is(count, 40);
});

serial('a file that could not be left is left the next time', async t => {
	const filePath = path.join(dataDir, 'stuck');
	const lock = `${filePath}.lock`;
	breakDisk(t, 'unlink', (place, count) => place === lock && count === 1);
	t.is(await withLock(filePath, async () => 'done'), 'done');
	t.regex(await fs.readlink(lock), /pid/);
	t.is(await withLock(filePath, async () => 'again', {attempts: 1}), 'again');
	await t.throwsAsync(fs.lstat(lock), {code: 'ENOENT'});
});

serial('who comes while a place is being left waits for it', async t => {
	const filePath = path.join(dataDir, 'leaving');
	const lock = `${filePath}.lock`;
	const {readlink} = fs;
	breakDisk(t, 'unlink', (place, count) => place === lock && count === 1);
	await withLock(filePath, async () => undefined);
	// The disk is back, and slow
	Object.assign(fs, {
		async readlink(place: string) {
			if (place === lock) await setTimeout(100);
			return readlink(place);
		},
	});
	t.teardown(() => {
		Object.assign(fs, {readlink});
	});
	const once = {attempts: 1};
	const [first, second] = await Promise.all([
		withLock(path.join(dataDir, 'other'), async () => 'first', once),
		withLock(filePath, async () => 'second', once),
	]);
	t.deepEqual([first, second], ['first', 'second']);
});

serial('nothing is left of the place used to free another one', async t => {
	const filePath = path.join(dataDir, 'support');
	const lock = `${filePath}.lock`;
	const {kill} = await startHolder(t, 'file', filePath);
	await kill();
	const getCount = breakDisk(
		t,
		'unlink',
		(place, count) => place.startsWith(`${lock}.`) && count === 1,
	);
	// The place itself was freed: there is no reason to stop
	t.is(await withLock(filePath, async () => 'done'), 'done');
	t.is(getCount(), 1);
	await withLock(filePath, async () => undefined);
	const names = await fs.readdir(dataDir);
	t.deepEqual(
		names.filter(name => name.startsWith('support')),
		[],
	);
});

test('portable - two processes cannot use the same WhatsApp window and an exit releases it', async t => {
	const file = path.join(dataDir, 'test window');
	const {kill} = await startHolder(t, 'window', file);
	const window = new WindowLock(file);
	await t.throwsAsync(window.take(), {name: 'OtherWindowError'});
	await kill();
	await window.take();
	await window.leave();
	await t.throwsAsync(fs.lstat(file), {code: 'ENOENT'});
});

test('portable - concurrent settings saves are serialized, including on an error', async t => {
	const file = path.join(dataDir, 'test config');
	await t.throwsAsync(
		withLock(file, async () => {
			throw new Error('test');
		}),
	);
	let count = 0;
	await Promise.all(
		Array.from({length: 5}, async () =>
			withLock(file, async () => {
				const before = count;
				await fs.stat(dataDir);
				count = before + 1;
			}),
		),
	);
	t.is(count, 5);
});
