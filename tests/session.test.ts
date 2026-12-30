/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {setTimeout} from 'node:timers/promises';
import test from 'ava';
import {dataDir} from './_temporary-home.js';

const {SessionStore} =
	await import('../source/connectors/instagram/session.js');
const {lock, SecretFile, unlock} =
	await import('../source/storage/secret-file.js');
const {withLock} = await import('../source/storage/with-lock.js');
const {getSecretKey, makeKeyFile} =
	await import('../source/storage/secret-key.js');

const session = {cookies: 'very secret', constants: {APP_VERSION: '1'}};
const getMode = async (filePath: string) => {
	const {mode} = await fs.stat(filePath);
	return mode & 0o777;
};

test('what is locked opens only with its key and its name', t => {
	const key = new Uint8Array(32).fill(1);
	const data = lock(key, 'mine', 'hello');
	t.is(unlock(key, 'mine', data), 'hello');
	t.notDeepEqual(lock(key, 'mine', 'hello'), data);
	t.throws(() => unlock(new Uint8Array(32).fill(2), 'mine', data));
	t.throws(() => unlock(key, 'yours', data));
	const changed = Uint8Array.from(data);
	changed.set([changed.at(-1)! ^ 1], changed.length - 1);
	t.throws(() => unlock(key, 'mine', changed));
	for (const other of [new Uint8Array(), new TextEncoder().encode('{}')]) {
		t.throws(() => unlock(key, 'mine', other), {
			message: 'This file was not written by the app',
		});
	}
});

test('a session is kept locked, and only for its owner', async t => {
	const store = new SessionStore('alice');
	t.is(await store.loadSession(), undefined);
	await store.saveSession(session);
	const directory = path.join(dataDir, 'instagram/alice');
	const file = path.join(directory, 'session');
	t.is(await getMode(file), 0o600);
	t.is(await getMode(directory), 0o700);
	t.is(await getMode(process.env['AI1_KEY_FILE']!), 0o600);
	const content = await fs.readFile(file, 'latin1');
	t.false(content.includes('secret'));

	const again = new SessionStore('alice');
	t.deepEqual(await again.loadSession(), {cookies: 'very secret'});
	// Under the name of someone else it is of no use
	const other = path.join(dataDir, 'instagram/bob');
	await fs.mkdir(other, {recursive: true});
	await fs.copyFile(file, path.join(other, 'session'));
	await t.throwsAsync(new SessionStore('bob').loadSession());

	await again.deleteSession();
	t.is(await again.loadSession(), undefined);
	t.deepEqual(await fs.readdir(directory), []);
});

test('a session is of the same user with capitals or without', async t => {
	await new SessionStore('Grace').saveSession(session);
	t.deepEqual(await new SessionStore('grace').loadSession(), {
		cookies: 'very secret',
	});
	const names = await fs.readdir(path.join(dataDir, 'instagram'));
	t.true(names.includes('grace'));
});

test('no username leads out of the folder of the sessions', async t => {
	for (const name of ['.', '..']) {
		t.throws(() => new SessionStore(name), {message: /not a username/});
	}

	await new SessionStore('../../away').saveSession(session);
	const names = await fs.readdir(path.join(dataDir, 'instagram'));
	t.true(names.includes('..%2F..%2Faway'));
});

test('writes come one at a time, and the last one stays', async t => {
	const filePath = path.join(dataDir, 'many');
	let asked = 0;
	const file = new SecretFile(filePath, 'many', async () => {
		asked++;
		if (asked === 1) throw new Error('The Keychain is locked');
		return new Uint8Array(32);
	});
	await t.throwsAsync(file.write('zero'), {message: /locked/});
	await Promise.all(['one', 'two', 'three'].map(async x => file.write(x)));
	t.is(asked, 2);
	t.is(await file.read(), 'three');

	// Nothing new to write
	const {mtimeMs} = await fs.stat(filePath);
	await file.write('three');
	const after = await fs.stat(filePath);
	t.is(after.mtimeMs, mtimeMs);
});

test('the key is made once, and never replaced', async t => {
	const filePath = path.join(dataDir, 'keys/one');
	const store = makeKeyFile(filePath);
	// To open what is there a new one is of no use
	const toOpen = {isNew: false};
	const toLock = {isNew: true};
	await t.throwsAsync(getSecretKey(toOpen, store), {message: /is gone/});
	const key = await getSecretKey(toLock, store);
	t.is(key.length, 32);
	t.deepEqual(await getSecretKey(toOpen, store), key);
	await t.throwsAsync(store.add('another'), {code: 'EEXIST'});
	t.deepEqual(await fs.readdir(path.dirname(filePath)), ['one']);

	// Asked for twice at once, it is the same
	const other = makeKeyFile(path.join(dataDir, 'keys/two'));
	const [first, second] = await Promise.all([
		getSecretKey(toLock, other),
		getSecretKey(toLock, other),
	]);
	t.deepEqual(first, second);

	// A new one would make the old files useless
	let isReplaced = false;
	await fs.writeFile(filePath, 'not a key');
	await t.throwsAsync(getSecretKey(toLock, store), {
		message: /not a valid one/,
	});
	await t.throwsAsync(
		getSecretKey(toLock, {
			async read() {
				throw new Error('The Keychain did not give the key');
			},
			async add() {
				isReplaced = true;
			},
		}),
		{message: 'The Keychain did not give the key'},
	);
	t.false(isReplaced);

	// Neither one that others can read, nor one that is somewhere else
	await fs.chmod(filePath, 0o644);
	await t.throwsAsync(getSecretKey(toLock, store), {
		message: /only you can read/,
	});
	const link = path.join(dataDir, 'keys/link');
	await fs.symlink(filePath, link);
	await t.throwsAsync(getSecretKey(toLock, makeKeyFile(link)), {
		message: /it is a link/,
	});
});

test('a session ended in another window does not come back', async t => {
	const first = new SessionStore('dave');
	await first.saveSession({cookies: '1'});
	await first.saveSession({cookies: '2'});
	const second = new SessionStore('dave');
	await second.loadSession();
	await second.deleteSession();
	await t.throwsAsync(first.saveSession({cookies: '3'}), {
		name: 'ChangedFileError',
	});
	t.deepEqual(await fs.readdir(path.join(dataDir, 'instagram/dave')), []);

	// In again: only the new one counts
	const third = new SessionStore('dave');
	await third.saveSession({cookies: '4'});
	await t.throwsAsync(first.saveSession({cookies: '5'}), {
		name: 'ChangedFileError',
	});
	t.deepEqual(await third.loadSession(), {cookies: '4'});
});

test('ending a session wins over saving it, whichever comes first', async t => {
	for (let turn = 0; turn < 40; turn++) {
		const first = new SessionStore('frank');
		const second = new SessionStore('frank');
		/* eslint-disable no-await-in-loop -- one race at a time */
		await first.saveSession({cookies: '1'});
		await Promise.allSettled([
			first.saveSession({cookies: '2'}),
			second.deleteSession(),
		]);
		t.is(await new SessionStore('frank').loadSession(), undefined);
		/* eslint-enable no-await-in-loop */
	}
});

test('who crashed while working on a file does not stop the others', async t => {
	const filePath = path.join(dataDir, 'locked');
	const order: string[] = [];
	const work = async (name: string) =>
		withLock(filePath, async () => {
			order.push(name);
			await setTimeout(30);
			order.push(name);
			if (name === 'b') throw new Error('It failed');
		});
	await fs.mkdir(`${filePath}.lock`, {recursive: true});
	await fs.utimes(`${filePath}.lock`, 1, 1);
	await Promise.allSettled(['a', 'b', 'c'].map(async name => work(name)));
	t.is(order.length, 6);
	// Never two together
	for (const at of [0, 2, 4]) t.is(order[at], order[at + 1]);
	await t.throwsAsync(fs.lstat(`${filePath}.lock`), {code: 'ENOENT'});

	// Someone else has it by now: it is not given back in their place
	await withLock(filePath, async () => {
		await fs.unlink(`${filePath}.lock`);
		await fs.symlink('of another one', `${filePath}.lock`);
	});
	t.is(await fs.readlink(`${filePath}.lock`), 'of another one');
	await fs.unlink(`${filePath}.lock`);
});

test('a pause of the requests outlives the app', async t => {
	const store = new SessionStore('carol');
	t.is(await store.loadRequestPause(), undefined);
	const pause = {pausedUntil: 1_800_000_000_000, strikes: 2};
	await store.saveRequestPause(pause);
	t.deepEqual(await store.loadRequestPause(), pause);
	await fs.writeFile(
		path.join(dataDir, 'instagram/carol/request-pause.json'),
		'{"pausedUntil":"soon"}',
	);
	t.is(await store.loadRequestPause(), undefined);
});
