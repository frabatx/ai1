/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test, {type ExecutionContext} from 'ava';
import type {AccountChange} from '../source/connectors/whatsapp/protocol.js';
import {dataDir} from './_temporary-home.js';
import {skipWaits} from './_whatsapp.js';
import {makeStarter, until, type FakeProcess} from './_whatsapp-process.js';

const {AccountStore, hasSavedAccount} =
	await import('../source/connectors/whatsapp/account-store.js');
const {WhatsAppAccount} =
	await import('../source/connectors/whatsapp/account.js');
const {WhatsAppClient} =
	await import('../source/connectors/whatsapp/client.js');
const {isUncertain} = await import('../source/chat/send-problem.js');
const {getLogger} = await import('../source/utils/logger.js');

const accountFile = path.join(dataDir, 'whatsapp/account');
const windowFile = path.join(dataDir, 'whatsapp/window');
const {serial} = test;

test.before(async () => {
	await getLogger().initialize();
});

test.beforeEach(async () => {
	const folder = path.dirname(accountFile);
	// Also after one that stopped while it could not be written
	await fs.chmod(folder, 0o700).catch(() => undefined);
	await fs.rm(folder, {recursive: true, force: true});
});

const exists = async (file: string) =>
	fs.lstat(file).then(
		() => true,
		() => false,
	);

/** Leaves an account on the disk, as after a login */
async function save(...keys: Array<[string, string]>): Promise<void> {
	await new AccountStore().save({credentials: 'made up', chats: '[]', keys});
}

function openAccount() {
	const {processes, options, getLast} = makeStarter();
	const news: Array<{type: string; reason?: string}> = [];
	let goneCount = 0;
	const account = new WhatsAppAccount(
		{
			onNews(item) {
				news.push(item);
			},
			onGone() {
				goneCount++;
			},
		},
		options,
	);
	return {account, news, processes, getLast, getGoneCount: () => goneCount};
}

/** Whether the process was told that something is on the disk */
const getSaved = (child: FakeProcess, id: number) => {
	const message = child.received.find(
		item => item.type === 'saved' && item.id === id,
	);
	return message?.type === 'saved' ? message.isSaved : undefined;
};

serial('a key is on the disk, locked, before the process knows it', async t => {
	await save(['session/old', 'old value']);
	const {account, getLast} = openAccount();
	t.true(await account.open());
	const child = getLast();
	await until(() => child.received.length > 0);
	t.like(child.received[0], {
		type: 'start',
		account: {credentials: 'made up', keys: [['session/old', 'old value']]},
	});

	const change: AccountChange = {keys: [['session/new', 'very secret']]};
	child.say({type: 'save', id: 1, change});
	t.is(getSaved(child, 1), undefined);
	// As soon as it is told, another program must find it there
	await until(() => getSaved(child, 1) !== undefined);
	t.true(getSaved(child, 1));
	const found = await new AccountStore().load();
	t.deepEqual(found!.keys, [
		['session/old', 'old value'],
		['session/new', 'very secret'],
	]);

	const written = await fs.readFile(accountFile, 'utf8');
	t.false(written.includes('secret'));
	t.false(written.includes('session'));
	const {mode} = await fs.stat(accountFile);
	t.is(mode % 0o1000, 0o600);
	await account.close();
	t.false(await exists(windowFile));
});

serial(
	'many keys together are few writes, and all of them are there',
	async t => {
		await save();
		const {account, getLast} = openAccount();
		await account.open();
		const child = getLast();
		const count = 200;
		for (let id = 1; id <= count; id++) {
			const value = id === 7 ? null : `value ${id}`;
			child.say({type: 'save', id, change: {keys: [[`key/${id}`, value]]}});
		}

		child.say({type: 'save', id: 999, change: {keys: [['key/1', null]]}});
		await until(() => getSaved(child, 999) === true);
		const found = await new AccountStore().load();
		t.is(found!.keys.length, count - 2);
		t.true(
			Array.from({length: count}, (_, index) => index + 1).every(id =>
				getSaved(child, id),
			),
		);
		await account.close();
	},
);

serial(
	'a key that cannot be saved is told, and going on stops there',
	async t => {
		await save();
		const {account, news, getLast} = openAccount();
		await account.open();
		const child = getLast();
		const folder = path.dirname(accountFile);
		await fs.chmod(folder, 0o500);
		child.say({type: 'save', id: 1, change: {keys: [['key/1', 'x']]}});
		child.say({type: 'save', id: 2, change: {chats: '["x"]'}});
		await until(() => news.length > 0);
		await fs.chmod(folder, 0o700);
		// At the first one: a message could be lost with the next
		t.deepEqual(news, [{type: 'over', reason: 'not-saved'}]);
		t.true(child.isKilled);
		t.not(getSaved(child, 1), true);
		child.say({type: 'save', id: 3, change: {keys: [['key/3', 'x']]}});
		await account.close();
		t.is(news.length, 1);
		const found = await new AccountStore().load();
		t.deepEqual(found, {credentials: 'made up', chats: '[]', keys: []});
	},
);

serial(
	'what could not be written is not there, and nothing is added to it',
	async t => {
		await save(['key/1', 'old']);
		const store = new AccountStore();
		await store.load();
		const folder = path.dirname(accountFile);
		await fs.chmod(folder, 0o500);
		const results = await Promise.allSettled([
			store.save({keys: [['key/1', 'new']]}),
			store.save({credentials: 'new'}),
		]);
		await fs.chmod(folder, 0o700);
		t.true(results.every(({status}) => status === 'rejected'));
		// The disk is back, but who asked was told that they were not kept
		await t.throwsAsync(store.save({keys: [['key/2', 'later']]}));
		const old = {credentials: 'made up', chats: '[]', keys: [['key/1', 'old']]};
		t.deepEqual<unknown, unknown>(await new AccountStore().load(), old);

		// Starting from what is there, it goes on
		t.deepEqual<unknown, unknown>(await store.load(), old);
		await store.save({keys: [['key/2', 'later']]});
		const found = await new AccountStore().load();
		t.is(found?.keys.length, 2);
	},
);

serial('which chats there are can wait for the disk to be back', async t => {
	await save();
	const {account, news, getLast} = openAccount();
	await account.open();
	const child = getLast();
	const folder = path.dirname(accountFile);
	await fs.chmod(folder, 0o500);
	child.say({type: 'save', id: 1, change: {chats: '["x"]'}});
	await until(() => getSaved(child, 1) !== undefined);
	t.false(getSaved(child, 1));
	await fs.chmod(folder, 0o700);
	child.say({type: 'save', id: 2, change: {keys: [['key', 'x']]}});
	await until(() => getSaved(child, 2) !== undefined);
	t.true(getSaved(child, 2));
	t.deepEqual(news, []);
	await account.close();
});

serial('keys that someone else has changed are left as they are', async t => {
	await save();
	const {account, news, getLast} = openAccount();
	await account.open();
	// Another program, that does not look at the windows
	const other = new AccountStore();
	await other.load();
	await other.save({credentials: 'of the other'});

	const child = getLast();
	child.say({type: 'save', id: 1, change: {credentials: 'of this one'}});
	await until(() => news.length > 0);
	t.deepEqual(news, [{type: 'over', reason: 'replaced'}]);
	t.true(child.isKilled);
	const found = await new AccountStore().load();
	t.is(found!.credentials, 'of the other');
	await account.close();
});

serial('one window at a time, also after one that crashed', async t => {
	await save();
	const first = openAccount();
	await first.account.open();
	const second = openAccount();
	await t.throwsAsync(second.account.open(), {
		message: /^WhatsApp is already open in another window/,
	});
	t.is(second.processes.length, 0);
	// Nor can it throw away the keys the other is using
	await t.throwsAsync(second.account.remove(), {name: 'OtherWindowError'});
	t.true(await hasSavedAccount());
	await first.account.close();
	t.true(await second.account.open());
	await second.account.close();

	// A process that is no longer there
	const crashed = {pid: 999_999_999, start: 'before', id: randomUUID()};
	await fs.symlink(JSON.stringify(crashed), windowFile);
	t.true(await second.account.open());
	await second.account.close();
});

serial('a login that does not end leaves nothing on the disk', async t => {
	const {account, getLast} = openAccount();
	await account.openNew();
	const child = getLast();
	child.say({type: 'save', id: 1, change: {credentials: 'too early'}});
	await until(() => getSaved(child, 1) === true);
	t.false(await exists(accountFile));
	await account.keep();
	t.true(await exists(accountFile));
	await account.remove();
	t.false(await exists(accountFile));
	t.false(await exists(windowFile));
});

serial('the other services do not wait for a slow network', async t => {
	await save();
	const {options, getLast} = makeStarter();
	const client = new WhatsAppClient(options);
	const statuses: string[] = [];
	client.on('status', status => {
		statuses.push(status);
	});
	const opening = client.open({timeout: 50});
	await until(() => getLast() !== undefined);
	getLast().say({type: 'status', status: 'connecting'});
	await opening;
	// So that the screen asks for the chats again once it is connected
	t.is(client.getStatus(), 'disconnected');
	getLast().say({type: 'status', status: 'connecting'});
	t.is(client.getStatus(), 'disconnected');
	getLast().say({type: 'status', status: 'connected'});
	getLast().say({type: 'status', status: 'connecting'});
	t.deepEqual(statuses, [
		'connecting',
		'disconnected',
		'connected',
		'connecting',
	]);
	await client.close();
});

serial('a computer unlinked from the phone forgets its keys', async t => {
	await save(['session/anna', 'x']);
	const {options, getLast} = makeStarter();
	const client = new WhatsAppClient(options);
	const problems: string[] = [];
	client.on('problem', problem => {
		problems.push(problem);
	});
	const opening = client.open();
	await until(() => getLast() !== undefined);
	getLast().say({type: 'status', status: 'connected'});
	await opening;
	t.is(client.getStatus(), 'connected');

	getLast().say({type: 'over', reason: 'logged-out'});
	await until(() => problems.length > 0);
	t.regex(problems[0]!, /no longer linked .* "ai1 login whatsapp"$/);
	t.is(client.getStatus(), 'error');
	t.is(client.getProblem(), problems[0]);
	t.false(await exists(accountFile));
	await t.throwsAsync(client.reconnect(), {message: problems[0]});
	await client.close();
});

serial(
	'a process that crashes starts again, with the keys on the disk',
	async t => {
		await save();
		const {options, processes, getLast} = makeStarter();
		const client = new WhatsAppClient(options);
		const reasons: Array<string | undefined> = [];
		client.on('status', (_status, reason) => {
			reasons.push(reason);
		});
		const opening = client.open();
		await until(() => processes.length === 1);
		const [first] = processes;
		first!.say({type: 'status', status: 'connected'});
		await opening;
		first!.say({type: 'save', id: 1, change: {keys: [['key', 'latest']]}});
		await until(() => getSaved(first!, 1) === true);

		const sending = client.sendText('a@lid', 'Hi', {sendingId: '1'});
		first!.exit();
		const error = await t.throwsAsync(sending);
		t.true(isUncertain(error));
		t.is(client.getStatus(), 'disconnected');
		t.regex(reasons.at(-1)!, /stopped: it is starting again$/);
		await t.throwsAsync(client.searchThreads('x'), {code: 'ECONNABORTED'});
		// The new one knows nothing of what may have left from the one before
		const again = client.sendText('a@lid', 'Hi', {sendingId: '1'});
		t.true(isUncertain(await t.throwsAsync(again)));
		const other = client.sendText('a@lid', 'Hi', {sendingId: '2'});
		t.false(isUncertain(await t.throwsAsync(other)));

		await until(() => processes.length === 2);
		await until(() => getLast().received.length > 0);
		t.like(getLast().received[0], {account: {keys: [['key', 'latest']]}});
		getLast().say({type: 'status', status: 'connected'});
		t.is(client.getStatus(), 'connected');
		await client.close();
		t.true(getLast().isKilled);
		t.is(getLast().getCall('finish')?.method, 'finish');
	},
);

serial('one that crashes over and over is left alone', async t => {
	skipWaits(t);
	await save();
	const {options, processes, getLast} = makeStarter();
	const client = new WhatsAppClient(options);
	const problems: string[] = [];
	client.on('problem', problem => {
		problems.push(problem);
	});
	const opening = client.open();
	await until(() => processes.length === 1);
	getLast().say({type: 'status', status: 'connected'});
	await opening;
	for (let count = 1; count <= 6; count++) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await until(() => processes.length === count);
		getLast().exit();
	}

	await until(() => problems.length > 0);
	t.regex(problems[0]!, /keeps stopping/);
	t.is(client.getStatus(), 'error');
	await new Promise(resolve => {
		setTimeout(resolve, 100);
	});
	t.is(processes.length, 6);

	// The user can still try again
	const again = client.reconnect();
	await until(() => processes.length === 7);
	await again;
	getLast().say({type: 'status', status: 'connected'});
	t.is(client.getStatus(), 'connected');
	await client.close();
});

serial('what it says live is checked before the screen gets it', async t => {
	await save();
	const {options, getLast} = makeStarter();
	const client = new WhatsAppClient(options);
	const opening = client.open();
	await until(() => getLast() !== undefined);
	getLast().say({type: 'status', status: 'connected'});
	await opening;

	const received: unknown[] = [];
	client.on('message', message => {
		received.push(message);
	});
	const message = {
		id: 'A',
		timestamp: new Date(),
		userId: 'a@lid',
		username: 'Anna',
		isOutgoing: false,
		threadId: 'a@lid',
		itemType: 'text',
		text: 'Hi\u001B]0;title\u0007',
	};
	getLast().say({type: 'live', name: 'message', value: message});
	const bad = {...message, itemType: 'share', post: {}};
	getLast().say({type: 'live', name: 'message', value: bad});
	t.is(received.length, 1);
	t.false((received[0] as {text: string}).text.includes('\u001B'));
	t.false(getLast().isKilled);
	await client.close();
});

serial('without an account it does not open, and starts nothing', async t => {
	const {options, processes} = makeStarter();
	const client = new WhatsAppClient(options);
	await t.throwsAsync(client.open(), {
		message: /^Nobody is logged in to WhatsApp/,
	});
	t.is(processes.length, 0);
	t.false(await exists(windowFile));
});

serial('a photo leaves with a small one, unless it disappears', async t => {
	await save();
	const {preparePhoto} = await import('../source/media/photo.js');
	const {Jimp} = await import('jimp');
	const image = new Jimp({width: 200, height: 100, color: 0xff_00_00_ff});
	const photo = await preparePhoto(await image.getBuffer('image/png'));
	const {options, getLast} = makeStarter();
	const client = new WhatsAppClient(options);
	const opening = client.open();
	await until(() => getLast() !== undefined);
	getLast().answers['sendMedia'] = 'ID';
	getLast().say({type: 'status', status: 'connected'});
	await opening;

	t.deepEqual(await client.sendMedia('a@lid', [photo], 'keep'), ['ID']);
	const getMedia = () =>
		getLast().getCall('sendMedia')!.values[1] as Record<string, unknown>;
	const small = await Jimp.read(
		Buffer.from(getMedia()['thumbnail'] as Uint8Array),
	);
	t.is(small.width, 96);
	t.false('preview' in getMedia());
	await client.sendMedia('a@lid', [photo], 'once');
	t.is(getMedia()['thumbnail'], undefined);
	await t.throwsAsync(client.sendMedia('a@lid', [photo, photo], 'keep'));
	await client.close();
});

/** Nothing more fits on the disk, but what is there can be deleted */
function fillDisk(t: ExecutionContext) {
	const {rename} = fs;
	const empty = () => {
		Object.assign(fs, {rename});
	};

	Object.assign(fs, {
		async rename(from: string, to: string) {
			if (to !== accountFile) return rename(from, to);
			throw Object.assign(new Error('Made up'), {code: 'ENOSPC'});
		},
	});
	t.teardown(empty);
	return empty;
}

/** Opens the chats, with a process that is connected */
async function openClient() {
	await save();
	const starter = makeStarter();
	const client = new WhatsAppClient(starter.options);
	const problems: string[] = [];
	client.on('problem', problem => {
		problems.push(problem);
	});
	const opening = client.open();
	await until(() => starter.processes.length === 1);
	starter.getLast().say({type: 'status', status: 'connected'});
	await opening;
	return {...starter, client, problems};
}

const pause = async (ms: number) =>
	new Promise<void>(resolve => {
		setTimeout(resolve, ms);
	});

serial(
	'two reconnections together are one, once the old one ended',
	async t => {
		const {client, processes, getLast} = await openClient();
		const [first] = processes;
		first!.isSlow = true;
		first!.say({type: 'over', reason: 'replaced'});
		const both = Promise.all([client.reconnect(), client.reconnect()]);
		await until(() => first!.isKilled);
		await pause(50);
		// It still has the keys, and the place is still of this window
		t.is(processes.length, 1);
		t.true(await exists(windowFile));
		first!.exit();
		await both;
		t.is(processes.length, 2);
		t.false(getLast().isKilled);
		getLast().say({type: 'status', status: 'connected'});
		t.is(client.getStatus(), 'connected');
		await client.close();
		t.true(processes.every(({isKilled}) => isKilled));
		t.false(await exists(windowFile));
	},
);

serial('closing while it reconnects leaves nothing on', async t => {
	const {client, processes} = await openClient();
	const [first] = processes;
	first!.isSlow = true;
	first!.say({type: 'over', reason: 'replaced'});
	const again = client.reconnect();
	await until(() => first!.isKilled);
	const closing = client.close();
	first!.exit();
	await Promise.all([again, closing]);
	await pause(50);
	t.true(processes.every(({isKilled}) => isKilled));
	t.is(processes.length, 1);
	t.false(await exists(windowFile));
	// Nor does it open again later
	await client.reconnect();
	t.is(processes.length, 1);
});

serial('a window closes only once its process ended', async t => {
	const {client, processes} = await openClient();
	const [first] = processes;
	first!.isSlow = true;
	const closing = client.close();
	await until(() => first!.isKilled);
	await pause(50);
	const other = openAccount();
	await t.throwsAsync(other.account.open(), {name: 'OtherWindowError'});
	first!.exit();
	await closing;
	t.true(await other.account.open());
	await other.account.close();
});

serial('one that does not end lets no other start', async t => {
	const {client, processes} = await openClient();
	const [first] = processes;
	first!.isSlow = true;
	first!.say({type: 'over', reason: 'replaced'});
	skipWaits(t);
	await t.throwsAsync(client.reconnect());
	t.is(processes.length, 1);
	t.true(await exists(windowFile));
	t.is(client.getStatus(), 'error');
	// It can be tried again, once it did
	first!.exit();
	await client.reconnect();
	t.is(processes.length, 2);
	await client.close();
});

serial('a key lost right before the process ends stops the app', async t => {
	const {client, processes, problems, getLast} = await openClient();
	const empty = fillDisk(t);
	skipWaits(t);
	getLast().say({type: 'save', id: 1, change: {keys: [['key', 'new']]}});
	getLast().exit();
	await until(() => problems.length > 0);
	t.regex(problems[0]!, /could not be saved/);
	await pause(100);
	// It would have gone on with the old ones, without a word
	t.is(processes.length, 1);
	t.is(problems.length, 1);
	empty();
	await client.reconnect();
	t.is(processes.length, 2);
	await client.close();
});

serial('what another window linked afterwards is not deleted', async t => {
	for (const end of ['discard', 'remove'] as const) {
		const {account, news, getLast} = openAccount();
		/* eslint-disable no-await-in-loop -- one after the other */
		await account.openNew();
		getLast().say({type: 'save', id: 1, change: {credentials: 'mine'}});
		await account.keep();
		t.true(await hasSavedAccount());
		getLast().say({type: 'over', reason: 'logged-out'});
		await until(() => news.some(({type}) => type === 'over'));
		t.false(await hasSavedAccount());

		await save();
		await account[end]();
		t.true(await hasSavedAccount(), `After ${end}`);
		await new AccountStore().remove();
		/* eslint-enable no-await-in-loop */
	}
});

serial('nor what took the place of its own keys', async t => {
	const {account, news, getLast} = openAccount();
	await account.openNew();
	getLast().say({type: 'save', id: 1, change: {credentials: 'mine'}});
	await account.keep();
	const other = new AccountStore();
	await other.load();
	await other.save({credentials: 'of the other'});
	getLast().say({type: 'save', id: 2, change: {credentials: 'mine too'}});
	await until(() => news.length > 0);
	t.like(news[0], {reason: 'replaced'});
	await account.discard();
	const found = await new AccountStore().load();
	t.is(found?.credentials, 'of the other');
});

serial('the logs never say who, what or with which key', async t => {
	const text = await fs.readFile(getLogger().getLogFilePath(), 'utf8');
	t.regex(text, /WhatsApp/);
	for (const secret of ['a@lid', 'Anna', 'Hi', 'latest', 'session', 'title']) {
		t.false(text.includes(secret), secret);
	}
});

serial(
	'a logout that found the account already gone leaves the next login alone',
	async t => {
		const {account} = openAccount();
		// The other window removed the account just before this one got its turn.
		t.false(await account.open());
		await save(['session/new', 'of the next login']);
		await account.remove();
		t.true(await hasSavedAccount());
	},
);

serial(
	'manual refresh asks the running worker to reconnect when offline',
	async t => {
		const {client, getLast} = await openClient();
		const child = getLast();
		child.answers['reconnect'] = undefined;
		child.say({type: 'status', status: 'disconnected', reason: 'interrupted'});
		await Promise.all([client.reconnect(), client.reconnect()]);
		t.is(
			child.received.filter(
				item => item.type === 'call' && item.method === 'reconnect',
			).length,
			1,
		);
		t.false(child.isKilled);
		await client.close();
	},
);

serial(
	'a bad live message triggers recovery for its chat without passing its text',
	async t => {
		const {client, getLast} = await openClient();
		const heard: string[] = [];
		client.on('message', () => {
			heard.push('bad');
		});
		client.on('incomplete', id => {
			heard.push(id);
		});
		for (const threadId of ['a@lid', 'bad id']) {
			getLast().say({
				type: 'live',
				name: 'message',
				value: {threadId, text: 'Invalid'},
			});
		}

		t.deepEqual(heard, ['a@lid']);
		await client.close();
	},
);

serial(
	'sharing typing is optional and a malformed setting never enables it',
	async t => {
		const {ConfigManager} = await import('../source/config.js');
		const config = ConfigManager.getInstance();
		const {client, getLast} = await openClient();
		t.teardown(async () => {
			await client.close();
			await config.set('whatsapp.sendTyping', undefined);
		});
		const worker = getLast();
		worker.answers['updateTyping'] = true;
		t.true(await client.updateTyping('chat', 'start'));
		t.deepEqual(worker.getCall('updateTyping')?.values, ['chat', 'start']);
		await config.set('whatsapp.sendTyping', false);
		t.true(await client.updateTyping('chat', 'subscribe'));
		t.false(await client.updateTyping('chat', 'start'));
		await config.set('whatsapp.sendTyping', 'true');
		t.false(await client.updateTyping('chat', 'start'));
		t.deepEqual(worker.getCall('updateTyping')?.values, ['chat', 'subscribe']);
	},
);

serial(
	'WhatsApp passes only the current incoming call through the account and cancels it on disconnect',
	async t => {
		const {client, getLast} = await openClient();
		const child = getLast();
		const names: string[] = [];
		client.on('incoming', call => {
			names.push(call.title);
		});
		child.say({
			type: 'incoming',
			offerId: 1,
			title: '  Alice\n Smith',
			video: true,
		});
		const first = client.incomingCall!;
		t.true(first.available);
		child.say({type: 'incoming', offerId: 2, title: 'Bob', video: false});
		t.deepEqual(names, ['Alice Smith', 'Bob']);
		const second = client.incomingCall!;
		child.say({type: 'withdraw', offerId: 1});
		t.false(first.available);
		t.true(second.available);
		await first.decline();
		await second.decline();
		t.deepEqual(
			child.received.filter(m => m.type === 'decline'),
			[{type: 'decline', offerId: 2}],
		);
		child.say({type: 'incoming', offerId: 3, title: 'Bob', video: true});
		const third = client.incomingCall!;
		child.say({type: 'status', status: 'connecting'});
		t.false(third.available);
		t.is(client.incomingCall, undefined);
		await client.close();
	},
);
