/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import test from 'ava';
import {MtTimeoutError, tl} from '@mtcute/core';
import {isConnectionProblem, isOffline} from '../source/utils/error-text.js';
import {
	aMoment,
	alice,
	SELF,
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
	session,
	until,
	users,
} from './_telegram.js';

const {getReconnectDelay, makeLibrary} =
	await import('../source/connectors/telegram/library.js');
const {findKnownServer, findKnownServers} =
	await import('../source/connectors/telegram/platform.js');
const {RequestGuard, RequestLimitError} =
	await import('../source/connectors/telegram/request-guard.js');
const {describeRefusal, explain, NoAnswerError, TelegramError} =
	await import('../source/connectors/telegram/errors.js');
const {telegram} = await import('../source/connectors/telegram/settings.js');
const {Hub} = await import('../source/chat/hub.js');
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
	await t.throwsAsync(client.sendText(alice, 'Hello', {sendingId: '1'}), {
		message: text,
	});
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
	// Files can be in any of the five places
	for (const dcId of [1, 2, 3, 4, 5]) {
		t.true(findKnownServers({dcId}).length > 0);
		t.true(findKnownServers({dcId, allowMedia: true}).length > 0);
	}

	t.deepEqual(findKnownServers({dcId: 99}), []);
	t.throws(() =>
		findKnownServer({id: 99, ipAddress: '203.0.113.7', port: 443}),
	);
});

test('a slow network does not keep the other services waiting', async t => {
	const server = new FakeServer();
	server.hasNetwork = false;
	const {client, events} = await open(t, server, 30);
	t.is(client.getStatus(), 'disconnected');
	const error = await t.throwsAsync(client.getThreads('main', {limit: 5}));
	t.true(isOffline(error));
	// Otherwise the screen would not ask for the list once it is there
	server.goDown();
	await aMoment();
	t.is(client.getStatus(), 'disconnected');
	// It goes on on its own
	t.false(client.isLost());
	server.goUp();
	await until(() => client.getStatus() === 'connected');
	t.deepEqual(events.at(-1)?.slice(0, 2), ['status', 'connected']);
	server.goDown();
	await until(() => client.getStatus() === 'connecting');
});

test('every request ends, also when the network lets nothing through', async t => {
	// The library as it is: in the tests nothing can connect
	const guard = new RequestGuard({
		getBackgroundLimit: () => 0,
		onLoginRequired: () => undefined,
		answerTimeout: 200,
	});
	const library = makeLibrary(session, {guard, updates: false});
	t.teardown(async () => library.destroy());
	await library.importSession(session.key);
	const requests = [
		async () => library.call({_: 'users.getUsers', id: [{_: 'inputUserSelf'}]}),
		// A file, that is in another place
		async () =>
			library.call(
				{
					_: 'upload.getFile',
					location: {_: 'inputTakeoutFileLocation'},
					offset: 0,
					limit: 4096,
				},
				{dcId: 4, kind: 'download'},
			),
	];
	const errors = await Promise.all(
		requests.map(async request => t.throwsAsync(request)),
	);
	for (const error of errors) t.true(explain(error) instanceof NoAnswerError);
	// The library asks for nothing on its own, such as where the servers are
	t.is(guard.getUsage().total, 1);
});

test('a file can take long, as long as it goes on', async t => {
	const guard = new RequestGuard({
		getBackgroundLimit: () => 0,
		onLoginRequired: () => undefined,
		answerTimeout: 300,
	});
	const askForPiece = async (time: number) =>
		guard.middleware(
			{request: {_: 'upload.getFile'}} as Context,
			async ({params}) =>
				new Promise((resolve, reject) => {
					setTimeout(resolve, time, 'piece');
					params?.abortSignal?.addEventListener('abort', () => {
						reject(params.abortSignal!.reason as Error);
					});
				}),
		);
	const slow = askForPiece(700);
	for (let time = 0; time < 700; time += 50) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await askForPiece(50);
	}

	t.is(await slow, 'piece');
	await t.throwsAsync(askForPiece(5000), {instanceOf: MtTimeoutError});
});

test('a file that stopped does not wait for the others', async t => {
	const guard = new RequestGuard({
		getBackgroundLimit: () => 0,
		onLoginRequired: () => undefined,
		answerTimeout: 200,
	});
	const askForPiece = async (request: Record<string, unknown>, time: number) =>
		guard.middleware(
			{request} as Context,
			async ({params}) =>
				new Promise((resolve, reject) => {
					const timer = setTimeout(resolve, time, 'piece');
					params?.abortSignal?.addEventListener('abort', () => {
						clearTimeout(timer);
						reject(params.abortSignal!.reason as Error);
					});
				}),
		);
	const makeRequest = (id: number, offset: number) => ({
		_: 'upload.getFile',
		location: {_: 'inputDocumentFileLocation', id, thumbSize: ''},
		offset,
	});
	const stopped = t.throwsAsync(askForPiece(makeRequest(1, 0), 450), {
		instanceOf: MtTimeoutError,
	});
	// Another file goes on, and one that is sent with the same number
	const slow = askForPiece(makeRequest(2, 0), 450);
	for (let piece = 1; piece < 12; piece++) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await Promise.all([
			askForPiece(makeRequest(2, piece), 40),
			askForPiece({_: 'upload.saveFilePart', fileId: 1, filePart: piece}, 40),
		]);
	}

	await stopped;
	t.is(await slow, 'piece');
});

test('among other services each answer goes to its own chat', async t => {
	const {client, server} = await openAlice(t);
	const hub = new Hub([{info: telegram, connector: client}]);
	const {threads} = await hub.getThreads('telegram:main', {limit: 5});
	t.is(threads[0]?.id, `telegram:${alice}`);
	server.answer('messages.sendReaction', () => ({
		_: 'updates',
		updates: [],
		users: [],
		chats: [],
		date: 1,
		seq: 0,
	}));
	const {id} = threads[0]!.lastMessage!;
	t.is(id, `telegram:${alice}/10`);
	await hub.sendReaction(threads[0]!.id, id, '👍');
	const [asked] = server.getAsked('messages.sendReaction');
	t.is(asked!['peer'].userId, ALICE);
	t.is(asked!['msgId'], 10);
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

test('a key that is over is known also while a file comes or goes', async t => {
	const {state, guard, ask} = makeGuard(0);
	const kinds = ['upload.getFile', 'upload.saveBigFilePart'];
	state.answer = refuse(400, 'FILE_REFERENCE_EXPIRED');
	for (const kind of kinds) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await ask(kind);
	}

	t.is(state.loginsRequired, 0);
	state.answer = refuse(401, 'SESSION_REVOKED');
	for (const kind of kinds) {
		// eslint-disable-next-line no-await-in-loop -- as above
		await ask(kind);
	}

	t.is(state.loginsRequired, 2);

	// Files come slowly to who does not pay: the rest does not have to wait
	state.answer = refuse(420, 'FLOOD_PREMIUM_WAIT_20');
	await ask('upload.getFile');
	t.is(guard.getUsage().pausedUntil, undefined);
	state.answer = refuse(420, 'FLOOD_WAIT_20');
	await ask('upload.getFile');
	t.truthy(guard.getUsage().pausedUntil);
	// They still do not count
	t.is(guard.getUsage().total, 0);
});

test('the logs have only the reasons that are known here', t => {
	const describe = (text: string) => {
		const problem = explain(new tl.RpcError(400, text));
		return problem instanceof TelegramError && describeRefusal(problem);
	};

	for (const [text, shown] of [
		['CHAT_WRITE_FORBIDDEN', 'CHAT_WRITE_FORBIDDEN'],
		['AUTH_KEY_UNREGISTERED', 'AUTH_KEY_UNREGISTERED'],
		['FLOOD_WAIT_35', 'FLOOD_WAIT_N'],
		['SLOWMODE_WAIT_7', 'SLOWMODE_WAIT_N'],
		// They start or end as the others, and could say anything
		['AUTH_KEY_ALICE_EXAMPLE', 'another reason'],
		['USER_DEACTIVATED_ALICE', 'another reason'],
		['API_ID_ALICE', 'another reason'],
		['REACTION_OF_ALICE', 'another reason'],
		['PHOTO_OF_ALICE', 'another reason'],
		['ALICE_FORBIDDEN', 'another reason'],
		['ALICE_WAIT_5', 'another reason'],
		['ALLOW_PAYMENT_REQUIRED_BY_ALICE', 'another reason'],
	] as const) {
		t.is(describe(text), shown);
	}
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
		await t.throwsAsync(client.sendText(alice, secret, {sendingId: '1'}));
		server.answer('messages.sendMessage', () =>
			refuse(400, 'RANDOM_ID_DUPLICATE'),
		);
		await t.throwsAsync(client.sendText(alice, secret, {sendingId: '2'}));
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
		t.true(written.includes('Failed to send a message (RANDOM_ID_DUPLICATE)'));
		t.true(written.includes('Failed to send a reaction (REACTION_INVALID)'));
	},
);

test('only private conversations with people offer a Telegram video call', async t => {
	const {client} = await openAlice(t);
	t.is(client.videoCall(String(ALICE))?.kind, 'native');
	t.is(client.videoCall('-123'), undefined);
	t.is(client.videoCall('not a contact'), undefined);
});

test('a Telegram video call matches the right answer, buffers early signals and discards once', async t => {
	const {TelegramVideoCall} =
		await import('../source/connectors/telegram/video-call.js');
	const {default: Long} = await import('long');
	const id = Long.fromNumber(99);
	const events: string[] = [];
	const controller = new AbortController();
	const bytes = new Uint8Array([1]);
	let video: boolean | undefined;
	const access = {
		connection: {assertUp() {}},
		library: {
			storage: {
				peers: {
					async getById() {
						return {_: 'inputPeerUser', userId: ALICE, accessHash: id};
					},
				},
			},
			async call(request: {_: string; video?: boolean}) {
				events.push(request._);
				if (request._ === 'messages.getDhConfig')
					return {_: 'messages.dhConfig', g: 2, p: bytes, random: bytes};
				if (request._ === 'phone.requestCall') {
					video = request.video;
					return {phoneCall: {_: 'phoneCallWaiting', id, accessHash: id}};
				}

				if (request._ === 'phone.confirmCall')
					return {
						phoneCall: {
							_: 'phoneCall',
							id,
							protocol: {libraryVersions: []},
							connections: [],
						},
					};
				return true;
			},
		},
	};
	const call = new TelegramVideoCall(access as never, String(ALICE), {
		signal: controller.signal,
		controls() {},
		picture() {},
		end() {
			controller.abort();
		},
		status(value) {
			events.push(value);
		},
	});
	const accepted = {
		_: 'updatePhoneCall',
		phoneCall: {_: 'phoneCallAccepted', id, gB: bytes, participantId: ALICE},
	};
	call.update({
		_: 'updatePhoneCallSignalingData',
		phoneCallId: id,
		data: bytes,
	});
	await call.start(options => {
		options.signal.addEventListener('abort', () => {
			events.push('stop');
		});
		return {
			async init() {
				return {
					gAHash: bytes,
					protocol: {
						minLayer: 1,
						maxLayer: 1,
						udpP2p: false,
						udpReflector: true,
						libraryVersions: [],
					},
				};
			},
			async exchange() {
				return {keyFingerprint: 1n, gAOrB: bytes as never};
			},
			async connect() {
				options.connected();
			},
			async forward() {
				events.push('signal');
			},
		};
	});
	call.update({
		_: 'updatePhoneCall',
		phoneCall: {_: 'phoneCallDiscarded', id: Long.ONE},
	} as never);
	t.true(video);
	t.false(controller.signal.aborted);
	call.update(accepted as never);
	call.update(accepted as never);
	await until(() => events.includes('signal'));
	controller.abort();
	call.update(accepted as never);
	t.deepEqual(events, [
		'messages.getDhConfig',
		'phone.requestCall',
		'Ringing',
		'Connecting',
		'phone.confirmCall',
		'Connected',
		'signal',
		'stop',
		'phone.discardCall',
	]);
});

test('Telegram ignores expired calls, drops a ring answered elsewhere and declines only the current one', async t => {
	const {client, server} = await openAlice(t);
	const {default: Long} = await import('long');
	const id = Long.fromNumber(93);
	const request = {
		_: 'phoneCallRequested',
		id,
		accessHash: id,
		adminId: ALICE,
		participantId: SELF,
		date: Math.floor(Date.now() / 1000),
		video: true,
	};
	const push = (phoneCall: unknown) => {
		server.push({_: 'updatePhoneCall', phoneCall} as never);
	};

	const declined: string[] = [];
	server.answer('phone.discardCall', ({peer}) => {
		declined.push(String(peer.id));
		return {
			_: 'updates',
			updates: [],
			users: [],
			chats: [],
			date: request.date,
			seq: 0,
		};
	});
	push({...request, date: request.date - 90});
	push({...request, participantId: ALICE});
	push(request);
	await until(() => Boolean(client.incomingCall));
	const first = client.incomingCall!;
	t.true(first.video);
	t.regex(first.title, /alice/i);
	push({_: 'phoneCallDiscarded', id: Long.ONE});
	push({_: 'phoneCallAccepted', id});
	await until(() => first.signal.aborted);
	await first.decline();
	t.deepEqual(declined, []);
	push({...request, id: Long.ONE, video: false});
	await until(() => Boolean(client.incomingCall));
	const second = client.incomingCall!;
	t.false(second.video);
	await second.decline();
	await second.decline();
	t.deepEqual(declined, ['1']);
	t.is(client.incomingCall, undefined);
});

test('answering Telegram audio starts without camera and connects once on the matching call', async t => {
	const {TelegramVideoCall} =
		await import('../source/connectors/telegram/video-call.js');
	const {default: Long} = await import('long');
	const id = Long.fromNumber(99);
	const controller = new AbortController();
	const events: string[] = [];
	let sent: Uint8Array | undefined;
	const data = new Uint8Array([5]);
	const request = {
		_: 'phoneCallRequested',
		id,
		accessHash: id,
		adminId: ALICE,
		participantId: SELF,
		video: true,
		gAHash: data,
	};
	const access = {
		connection: {assertUp() {}},
		library: {
			async call(query: {_: string; gB?: Uint8Array}) {
				events.push(query._);
				if (query._ === 'messages.getDhConfig')
					return {_: 'messages.dhConfig', g: 2, p: data, random: data};
				if (query._ === 'phone.acceptCall') {
					sent = query.gB;
					return {phoneCall: {_: 'phoneCallWaiting', id}};
				}

				return true;
			},
		},
	};
	const call = new TelegramVideoCall(
		access as never,
		String(ALICE),
		{
			signal: controller.signal,
			controls() {},
			picture() {},
			end() {
				controller.abort();
			},
			status(value) {
				events.push(value);
			},
		},
		{request: request as never, video: false},
	);
	await call.start(options => ({
		async init(uid, _config, video, offer) {
			t.is(uid, BigInt(ALICE));
			t.false(video);
			t.deepEqual(offer, data);
			return {
				gAHash: data,
				protocol: {
					minLayer: 1,
					maxLayer: 1,
					udpP2p: false,
					udpReflector: true,
					libraryVersions: [],
				},
			};
		},
		async exchange(_data, fingerprint) {
			t.is(fingerprint, 1n);
			events.push('exchange');
			return {keyFingerprint: 1n, gAOrB: data as never};
		},
		async connect() {
			options.connected();
		},
		async forward() {},
	}));
	const confirmed = {
		...request,
		_: 'phoneCall',
		protocol: {libraryVersions: []},
		connections: [],
		keyFingerprint: Long.ONE,
		gAOrB: data,
	};
	const push = (phoneCall: unknown) => {
		call.update({_: 'updatePhoneCall', phoneCall} as never);
	};

	t.deepEqual(sent, data);
	push({...confirmed, id: Long.ONE});
	push({...confirmed, adminId: SELF});
	t.deepEqual(events, [
		'messages.getDhConfig',
		'Connecting',
		'phone.acceptCall',
	]);
	push(confirmed);
	push(confirmed);
	await until(() => events.includes('Connected'));
	push({_: 'phoneCallDiscarded', id});
	t.true(controller.signal.aborted);
	t.deepEqual(events, [
		'messages.getDhConfig',
		'Connecting',
		'phone.acceptCall',
		'exchange',
		'Connected',
	]);
});
