/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import test from 'ava';
import type {tl} from '@mtcute/core';
import {isConnectionProblem, isOffline} from '../source/utils/error-text.js';
import {
	aMoment,
	alice,
	ALICE,
	bigGroup,
	BIG_GROUP,
	channel,
	CHANNEL,
	chats,
	FakeServer,
	makeDialog,
	makeDialogs,
	makeMessage,
	open,
	openWith,
	refuse,
	until,
	users,
} from './_telegram.js';

const {getReconnectDelay} =
	await import('../source/connectors/telegram/library.js');
const {findKnownServer} =
	await import('../source/connectors/telegram/platform.js');
const {RequestGuard, RequestLimitError} =
	await import('../source/connectors/telegram/request-guard.js');
const {getLogger} = await import('../source/utils/logger.js');
const {dataDir} = await import('./_temporary-home.js');

const openAlice = async (t: Parameters<typeof openWith>[0]) =>
	openWith(t, [makeDialog(ALICE, 10)], [makeMessage(10, ALICE)]);

test('after an interruption what was missed comes, once', async t => {
	const {client, server, events, getEvents} = await openAlice(t);
	server.goDown();
	await until(() => client.getStatus() === 'connecting');
	const error = await t.throwsAsync(client.getMessages(alice, {limit: 5}));
	t.true(isConnectionProblem(error) && isOffline(error));

	const missed = makeMessage(11, ALICE);
	const {pts} = server.count();
	server.answer('updates.getDifference', () => ({
		_: 'updates.difference',
		newMessages: [missed],
		newEncryptedMessages: [],
		otherUpdates: [],
		users,
		chats,
		state: {
			_: 'updates.state',
			pts,
			qts: 0,
			date: 1,
			seq: 0,
			unreadCount: 1,
		},
	}));
	events.length = 0;
	server.goUp();
	await until(() => client.getStatus() === 'connected');
	// The same can also come live
	server.push({_: 'updateNewMessage', message: missed, pts, ptsCount: 1});
	await aMoment();
	t.deepEqual(
		getEvents('message').map(({id}) => id),
		[`${alice}/11`],
	);
	// First what was missed, then that it is connected
	const names = events.map(([name, value]) =>
		name === 'status' ? value : name,
	);
	t.true(names.indexOf('message') < names.indexOf('connected'));
});

test('of many channels only what is opened is asked for again', async t => {
	const {client, server, getEvents} = await openAlice(t);
	const makeDifference = (
		otherUpdates: tl.TypeUpdate[],
	): tl.updates.RawDifference => ({
		_: 'updates.difference',
		newMessages: [],
		newEncryptedMessages: [],
		otherUpdates,
		users: [],
		chats,
		state: {
			_: 'updates.state',
			pts: 100,
			qts: 0,
			date: 1,
			seq: 0,
			unreadCount: 0,
		},
	});
	// Something of this one had already come: it can go on from there
	server.push({
		_: 'updateNewChannelMessage',
		message: makeMessage(5, CHANNEL, {fromId: undefined}),
		pts: 50,
		ptsCount: 1,
	});
	await until(() => getEvents('message').length === 1);
	server.answer('updates.getDifference', () =>
		makeDifference(
			[CHANNEL, BIG_GROUP].map(channelId => ({
				_: 'updateChannelTooLong',
				channelId,
				pts: 60,
			})),
		),
	);
	server.answer('updates.getChannelDifference', () => ({
		_: 'updates.channelDifference',
		final: true,
		pts: 60,
		newMessages: [makeMessage(6, CHANNEL, {fromId: undefined})],
		otherUpdates: [],
		users: [],
		chats,
	}));
	server.goDown();
	server.goUp();
	await until(() => getEvents('message').length === 2);
	await until(() => client.getStatus() === 'connected');
	t.is(getEvents('message')[1]?.id, `${channel}/6`);
	t.deepEqual(getEvents('incomplete'), [bigGroup]);
	t.deepEqual(
		server
			.getAsked('updates.getChannelDifference')
			.map(one => [one['channel'].channelId, one['pts']]),
		[[CHANNEL, 50]],
	);
});

test('when too much was missed every chat may be old', async t => {
	const {client, server, getEvents} = await openAlice(t);
	server.answer('updates.getDifference', () => ({
		_: 'updates.differenceTooLong',
		pts: 9000,
	}));
	server.goDown();
	server.goUp();
	await until(() => client.getStatus() === 'connected');
	t.deepEqual(getEvents('incomplete'), [alice]);
});

test('a key that Telegram no longer knows stops everything', async t => {
	const {client, server, getEvents} = await openAlice(t);
	server.answer('messages.getHistory', () =>
		refuse(401, 'AUTH_KEY_UNREGISTERED'),
	);
	const text =
		'Telegram asks you to log in again: quit and run "ai1 login telegram"';
	await t.throwsAsync(client.getMessages(alice, {limit: 5}), {message: text});
	await until(() => client.getStatus() === 'error');
	t.is(client.getProblem(), text);
	t.deepEqual(getEvents('problem'), [text]);

	const before = server.asked.length;
	await t.throwsAsync(client.getMessages(alice, {limit: 5}), {message: text});
	await t.throwsAsync(client.sendText(alice, 'Hello'), {message: text});
	await client.reconnect();
	t.is(server.asked.length, before);
	t.false(client.isLost());
});

test('a key already ended is told when the app opens', async t => {
	const server = new FakeServer();
	server.answer('updates.getState', () => refuse(401, 'AUTH_KEY_UNREGISTERED'));
	const {client} = await open(t, server);
	await until(() => client.getStatus() === 'error');
	t.regex(client.getProblem() ?? '', /ai1 login telegram/);
});

test('a start that fails can be tried again by hand', async t => {
	const server = new FakeServer();
	const state = {
		_: 'updates.state',
		pts: 100,
		qts: 0,
		date: 1,
		seq: 0,
		unreadCount: 0,
	};
	server.answer(
		'updates.getState',
		() => refuse(400, 'STRANGE'),
		() => state,
	);
	const {client} = await open(t, server);
	t.is(client.getStatus(), 'disconnected');
	t.true(client.isLost());
	await client.reconnect();
	t.is(client.getStatus(), 'connected');
	t.false(client.isLost());
});

test('after closing nothing more happens', async t => {
	const {client, server, events} = await openAlice(t);
	await client.close();
	events.length = 0;
	server.goDown();
	await aMoment();
	t.deepEqual(events, []);
	await t.throwsAsync(client.getMessages(alice, {limit: 5}));
});

test('trying again takes longer each time', t => {
	t.deepEqual(
		[1, 2, 3, 6, 7, 50].map(failures => getReconnectDelay(failures)),
		[2000, 4000, 8000, 64_000, 120_000, 120_000],
	);
});

test('only the servers of Telegram that are in the library', t => {
	const known = findKnownServer({id: 2, ipAddress: '203.0.113.7', port: 443});
	t.not(known.ipAddress, '203.0.113.7');
	t.is(known.id, 2);
	t.deepEqual(findKnownServer(known), known);
	t.throws(() =>
		findKnownServer({id: 99, ipAddress: '203.0.113.7', port: 443}),
	);
});

type Context = Parameters<InstanceType<typeof RequestGuard>['middleware']>[0];

const makeGuard = (limit: number) => {
	const state = {now: 1_000_000_000, loginsRequired: 0, answer: {}};
	const guard = new RequestGuard({
		getBackgroundLimit: () => limit,
		now: () => state.now,
		onLoginRequired() {
			state.loginsRequired++;
		},
	});
	const ask = async (kind: string) =>
		guard.middleware({request: {_: kind}} as Context, async () => state.answer);
	return {state, guard, ask};
};

test('only what the app does on its own has a limit', async t => {
	const {state, guard, ask} = makeGuard(2);
	const automatic = async () =>
		guard.runInBackground(async () => ask('messages.getDialogs'));
	await automatic();
	await automatic();
	await t.throwsAsync(automatic, {instanceOf: RequestLimitError});
	await t.notThrowsAsync(ask('messages.getDialogs'));
	// Without what was missed there would be a hole in the chats
	await t.notThrowsAsync(
		guard.runInBackground(async () => ask('updates.getDifference')),
	);
	t.is(guard.getUsage().total, 4);
	state.now += 3_600_001;
	await t.notThrowsAsync(automatic);
});

test('when Telegram asks to wait the app stops asking on its own', async t => {
	const {state, guard, ask} = makeGuard(0);
	state.answer = refuse(420, 'FLOOD_WAIT_60');
	await ask('messages.getHistory');
	state.answer = {};
	await t.throwsAsync(
		guard.runInBackground(async () => ask('messages.getDialogs')),
		{instanceOf: RequestLimitError},
	);
	t.truthy(guard.getUsage().pausedUntil);
	state.now += 61_000;
	await t.notThrowsAsync(
		guard.runInBackground(async () => ask('messages.getDialogs')),
	);
});

test('a password to write does not mean that the key is over', async t => {
	const {state, ask} = makeGuard(0);
	state.answer = refuse(401, 'SESSION_PASSWORD_NEEDED');
	await ask('auth.exportLoginToken');
	t.is(state.loginsRequired, 0);
	state.answer = refuse(406, 'AUTH_KEY_DUPLICATED');
	await ask('messages.getHistory');
	t.is(state.loginsRequired, 1);
});

const readFolder = (folder: string): string[] =>
	fs.existsSync(folder)
		? fs
				.readdirSync(folder, {recursive: true, withFileTypes: true})
				.filter(entry => entry.isFile())
				.map(entry => path.join(entry.parentPath, entry.name))
		: [];

test.serial(
	'names and messages are neither on disk nor in the logs',
	async t => {
		await getLogger().initialize();
		const {client, server, getEvents} = await openAlice(t);
		const secret = 'Under the third stone';
		server.pushMessage(makeMessage(11, ALICE, {message: secret}));
		await until(() => getEvents('message').length === 1);
		server.answer('messages.sendMessage', () =>
			refuse(400, 'ALICE_2001_ERROR'),
		);
		server.answer('messages.sendReaction', () =>
			refuse(400, 'REACTION_INVALID'),
		);
		server.answer('messages.getHistory', () => {
			throw new Error(`Alice said: ${secret}`);
		});
		server.answer('messages.getDialogs', () =>
			makeDialogs([makeDialog(ALICE, 11)], [makeMessage(11, ALICE)]),
		);
		await t.throwsAsync(client.sendText(alice, secret));
		await t.throwsAsync(client.sendReaction(alice, `${alice}/11`, '👍'));
		await t.throwsAsync(client.getMessages(alice, {limit: 5}));
		await client.getThreads('main', {limit: 5});
		await client.close();
		await aMoment();

		const files = [
			...readFolder(dataDir),
			...readFolder(process.env['XDG_STATE_HOME']!),
			getLogger().getLogFilePath(),
		].filter(file => fs.existsSync(file));
		t.true(files.length > 0);
		for (const file of new Set(files)) {
			const text = fs.readFileSync(file, 'utf8');
			t.notRegex(text, /alice|stone|2001/i);
		}

		const written = fs.readFileSync(getLogger().getLogFilePath(), 'utf8');
		t.true(written.includes('Failed to send a message (another reason)'));
		t.true(written.includes('Failed to send a reaction (REACTION_INVALID)'));
	},
);
