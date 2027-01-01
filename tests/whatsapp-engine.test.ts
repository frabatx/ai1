/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {proto, WAMessageStatus} from 'baileys';
import {
	parseAnswer,
	parseLiveEvent,
} from '../source/connectors/whatsapp/protocol.js';
import {getRetryDelay} from '../source/connectors/whatsapp/retry-delay.js';
import {
	anna,
	annaHidden,
	bruno,
	group,
	inChat,
	makeAccount,
	makeBoom,
	makeMessage,
	makeSavedChat,
	me,
	myHidden,
	openEngine,
	settle,
	skipWaits,
	toBytes,
	start,
	mineIn,
} from './_whatsapp.js';

const page = {limit: 50, isNextPage: false};
const photo = {
	kind: 'photo',
	data: toBytes('a photo'),
	width: 10,
	height: 10,
	sendingId: '123',
} as const;

/** The servers for photos, which here are only an answer */
function fakeUploads(answer: () => Response): string[] {
	const asked: string[] = [];
	globalThis.fetch = async input => {
		asked.push(String(input instanceof Request ? input.url : input));
		return answer();
	};

	return asked;
}

const uploaded = () =>
	Response.json({url: 'https://mmg.whatsapp.net/x', direct_path: '/x'});

test('opening the app and looking at the chats says nothing to the others', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const {threads} = await engine.getThreads('chats', page);
	await engine.getMessages(threads[0]!.id, {limit: 1});
	await engine.getMessage(anna, inChat(anna, 'A'));
	await engine.searchThreads('a');
	t.deepEqual(getSocket().calls.sort(), [
		'connect',
		'groupFetchAllParticipating',
		'resyncAppState',
	]);
});

test('read is said once, only for what is to read until there', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A'}, 'One', 1),
		makeMessage({id: 'B'}, 'Two', 2),
		makeMessage({id: 'C'}, 'Three', 3),
	);
	await engine.markAsSeen(anna, inChat(anna, 'B'));
	t.deepEqual(
		getSocket().read.map(({id}) => id),
		['A', 'B'],
	);
	const {threads} = await engine.getThreads('chats', page);
	t.true(threads[0]!.unread);

	await engine.markAsSeen(anna, inChat(anna, 'B'));
	t.is(getSocket().read.length, 2);
	await engine.markAsSeen(anna, inChat(anna, 'C'));
	t.is(getSocket().read.at(-1)!.id, 'C');
	const after = await engine.getThreads('chats', page);
	t.false(after.threads[0]!.unread);
});

test('a chat put among those to read, and taken out of there', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, 'One'));
	await engine.markAsSeen(anna, inChat(anna, 'A'));
	await engine.markAsUnread(anna);
	t.like(getSocket().changes[0], {jid: anna, change: {markRead: false}});
	const {threads} = await engine.getThreads('chats', page);
	t.true(threads[0]!.isMarkedUnread);
	await engine.markAsSeen(anna, inChat(anna, 'A'));
	t.like(getSocket().changes[1], {change: {markRead: true}});
	// The others already know that it was read
	t.is(getSocket().read.length, 1);
});

test('a text goes to its chat, with what it answers to, and is there at once', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(
		makeMessage({id: 'A', remoteJid: annaHidden}, 'Question', 1),
		makeMessage({id: 'B', remoteJid: bruno}, 'Other chat', 2),
	);
	const id = await engine.sendText(annaHidden, 'Answer', {
		sendingId: '1',
		replyToId: inChat(annaHidden, 'A'),
	});
	const [sent] = getSocket().sent;
	t.is(sent!.to, annaHidden);
	t.is(mineIn(annaHidden, sent!.options.messageId!), id);
	t.true(sent!.options.awaitServerAck);
	const text = sent!.message.extendedTextMessage;
	t.is(text?.text, 'Answer');
	t.is(text?.contextInfo?.stanzaId, 'A');
	t.is(text?.contextInfo?.participant, annaHidden);
	// The phones do not show an answer that seems from another chat
	t.falsy(text?.contextInfo?.remoteJid);

	const {messages} = await engine.getMessages(annaHidden, {limit: 2});
	t.deepEqual(
		messages.map(message => [message.id, message.isOutgoing]),
		[
			[inChat(annaHidden, 'A'), false],
			[id, true],
		],
	);
	// The screen has just written it
	t.is(getLive('message').length, 2);

	// To answer one of mine I am called as in that chat
	await engine.sendText(annaHidden, 'And also', {
		sendingId: '2',
		replyToId: id,
	});
	const own = getSocket().sent[1]!.message.extendedTextMessage?.contextInfo;
	t.is(own?.participant, myHidden);
});

test('a message to a chat where they disappear does it too', async t => {
	const {engine, getSocket} = await openEngine({
		chats: [makeSavedChat(anna, 'A', 0, {timer: [86_400, 1]})],
	});
	await engine.sendText(anna, 'Hi', {sendingId: '1'});
	const {contextInfo} = getSocket().sent[0]!.message.extendedTextMessage!;
	t.is(contextInfo?.expiration, 86_400);
});

test('a refusal is a refusal, and all the rest may have been sent', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const cases: Array<[Error, string]> = [
		[makeBoom(463), 'restricted'],
		[makeBoom(403), 'refused'],
		[makeBoom(408), 'uncertain'],
		[makeBoom(428), 'uncertain'],
		[makeBoom(500), 'uncertain'],
		[new Error('Something else'), 'uncertain'],
	];
	for (const [index, [error, code]] of cases.entries()) {
		socket.sendError = error;
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await t.throwsAsync(engine.sendText(anna, 'Hi', {sendingId: `${index}`}), {
			message: code,
		});
	}

	const {messages} = await engine.getMessages(anna, {limit: 1});
	t.is(messages.length, 1);

	socket.emit('connection.update', {connection: 'close'});
	socket.sendError = undefined;
	await t.throwsAsync(engine.sendText(anna, 'Hi', {sendingId: 'new'}), {
		message: 'not-connected',
	});
	t.is(socket.sent.length, 0);
});

test('what may have been sent comes back when it turns out that it arrived', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const ids: string[] = [];
	socket.relayMessage = async (_to, _message, {messageId = ''}) => {
		ids.push(messageId);
		throw makeBoom(408);
	};

	await t.throwsAsync(engine.sendText(anna, 'Lost?', {sendingId: '1'}), {
		message: 'uncertain',
	});
	const key = {id: ids[0]!, remoteJid: anna, fromMe: true};
	// Who could not open it asks for it once more
	const again = await socket.options.getMessage(key);
	t.is(again?.extendedTextMessage?.text, 'Lost?');

	socket.emit('messages.update', [
		{key, update: {status: WAMessageStatus.ERROR}},
	]);
	t.is(getLive('message').length, 1);
	socket.emit('messages.update', [
		{key, update: {status: WAMessageStatus.DELIVERY_ACK}},
	]);
	t.like(getLive('message')[1], {
		id: mineIn(anna, key.id),
		isOutgoing: true,
	});
	socket.emit('messages.update', [
		{key, update: {status: WAMessageStatus.READ}},
	]);
	t.is(getLive('message').length, 2);
});

test.serial(
	'a message that takes too long comes back if it leaves',
	async t => {
		const {engine, receive, getSocket, getLive} = await openEngine();
		receive(makeMessage({id: 'A'}, 'Hi'));
		const socket = getSocket();
		let leave: (() => void) | undefined;
		socket.relayMessage = async (_to, _message, {messageId = ''}) =>
			new Promise(resolve => {
				leave = () => {
					resolve(messageId);
				};
			});
		skipWaits(t);
		await t.throwsAsync(engine.sendText(anna, 'Slow', {sendingId: '1'}), {
			message: 'uncertain',
		});
		t.is(getLive('message').length, 1);
		leave!();
		await settle();
		t.like(getLive('message')[1], {text: 'Slow', isOutgoing: true});
	},
);

test.serial('a photo tried again is the same message', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A'}, 'Hi'),
		makeMessage({id: 'B', remoteJid: bruno}, 'Hi'),
	);
	const asked = fakeUploads(uploaded);
	const socket = getSocket();
	const relay = socket.relayMessage.bind(socket);
	const ids: Array<string | undefined> = [];
	socket.relayMessage = async (_to, _message, {messageId}) => {
		ids.push(messageId);
		throw makeBoom(408);
	};

	await t.throwsAsync(engine.sendMedia(anna, photo, 'keep'), {
		message: 'uncertain',
	});
	socket.relayMessage = relay;
	const id = await engine.sendMedia(anna, photo, 'keep');
	t.deepEqual(
		ids.map(sent => mineIn(anna, sent!)),
		[id],
	);
	t.is(asked.length, 2);
	// Once it is there it does not leave again
	t.is(await engine.sendMedia(anna, photo, 'keep'), id);
	t.is(socket.sent.length, 1);
	t.is(asked.length, 2);
	// To someone else it is another one
	t.not(await engine.sendMedia(bruno, photo, 'keep'), id);
});

test.serial(
	'a photo to see once is locked as one, and leaves without a preview',
	async t => {
		const {engine, receive, getSocket} = await openEngine();
		receive(makeMessage({id: 'A'}, 'Hi'));
		const asked = fakeUploads(uploaded);
		await engine.sendMedia(anna, photo, 'once');
		const {message} = getSocket().sent[0]!;
		const node = message.viewOnceMessageV2?.message?.imageMessage;
		t.true(node?.viewOnce);
		t.falsy(node?.jpegThumbnail);
		t.is(node?.mediaKey?.length, 32);
		t.is(node?.directPath, '/x');
		t.true(asked[0]!.startsWith('https://mmg.whatsapp.net/mms/image/'));

		const {messages} = await engine.getMessages(anna, {limit: 2});
		t.is(messages[1]!.itemType, 'view_once');
	},
);

test.serial('a photo that was not uploaded was not sent', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	fakeUploads(() => new Response('No', {status: 500}));
	await t.throwsAsync(engine.sendMedia(anna, photo, 'keep'), {
		message: 'not-told',
	});
	t.is(getSocket().sent.length, 0);
});

test('reactions and messages taken back name the right message', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A', remoteJid: group, participant: anna}, 'Hi'));
	await engine.sendReaction(group, inChat(group, 'A'), '👍');
	t.like(getSocket().sent[0]!.message.reactionMessage, {
		text: '👍',
		key: {remoteJid: group, id: 'A', participant: anna, fromMe: false},
	});
	t.is(getLive('reaction')[0]!.emoji, '👍');

	const id = await engine.sendText(group, 'Wrong chat', {sendingId: '1'});
	await engine.unsend(group, id);
	const {message, options} = getSocket().sent[2]!;
	t.is(options.additionalAttributes?.['edit'], '7');
	t.like(message.protocolMessage, {
		type: proto.Message.ProtocolMessage.Type.REVOKE,
		key: {id: getSocket().sent[1]!.options.messageId, remoteJid: group},
	});
	t.deepEqual(getLive('removal'), [{threadId: group, messageIds: [id]}]);
});

test('view once is said to be opened only when asked, and does not open again', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage(
			{id: 'A'},
			{
				viewOnceMessageV2: {
					message: {imageMessage: {mediaKey: toBytes('key')}},
				},
			},
		),
	);
	t.is(getSocket().receipts.length, 0);
	await engine.markAsOpened(anna, inChat(anna, 'A'));
	t.like(getSocket().receipts[0], {type: 'played'});
	const message = await engine.getMessage(anna, inChat(anna, 'A'));
	t.like(message, {isOver: true, openCount: 1, media: undefined});
});

test('who sent a voice knows that it was heard only when it is', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	const voice = {audioMessage: {ptt: true, seconds: 3}};
	receive(
		makeMessage({id: 'A'}, voice, 1),
		makeMessage({id: 'B'}, voice, 2),
		makeMessage({id: 'MINE', fromMe: true}, voice, 3),
	);
	const isUnheard = async (id: string) => {
		const message = await engine.getMessage(anna, inChat(anna, id));
		return message?.itemType === 'voice' && message.isUnheard === true;
	};

	t.true(await isUnheard('A'));
	t.false(await isUnheard('MINE'));
	// The app and the process check what they say to each other
	const [first] = getLive('message');
	t.like(parseLiveEvent('message', first)?.value, {isUnheard: true});
	t.is(getSocket().receipts.length, 0);

	await engine.markAsOpened(anna, inChat(anna, 'A'));
	await engine.markAsOpened(anna, inChat(anna, 'A'));
	t.is(getSocket().receipts.length, 1);
	t.like(getSocket().receipts[0], {type: 'played'});
	t.false(await isUnheard('A'));
	t.true(await isUnheard('B'));

	// Reading it on the phone is not listening to it
	const update = (status: number) => {
		const key = {id: 'B', remoteJid: anna, fromMe: false};
		getSocket().emit('messages.update', [{key, update: {status}}]);
	};

	update(WAMessageStatus.READ);
	t.is(getLive('change').length, 0);
	update(WAMessageStatus.PLAYED);
	t.like(getLive('change')[0], {id: inChat(anna, 'B'), itemType: 'voice'});
	t.false('isUnheard' in getLive('change')[0]!);
	update(WAMessageStatus.PLAYED);
	t.is(getLive('change').length, 1);
	t.is(getSocket().receipts.length, 1);
});

test('when it drops it says why, and tries again waiting longer', async t => {
	const {news, getSocket, connect} = await openEngine();
	const {reconnect} = getSocket().options;
	const drop = (statusCode: number, data?: unknown) => {
		const error = makeBoom(statusCode, data);
		getSocket().emit('connection.update', {
			connection: 'close',
			lastDisconnect: {error, date: new Date()},
		});
		return reconnect({
			error,
			statusCode,
			initiatedBy: 'transport',
			attempt: 1,
			isLoggedIn: true,
		});
	};

	const offline = Object.assign(new Error('Made up'), {code: 'ENOTFOUND'});
	const untrusted = Object.assign(new Error('Made up'), {
		code: 'SELF_SIGNED_CERT_IN_CHAIN',
	});
	t.is(drop(408, offline), getRetryDelay(1));
	t.is(drop(428), getRetryDelay(2));
	t.is(drop(408, untrusted), getRetryDelay(3));
	t.deepEqual(
		news
			.filter(({type}) => type === 'status')
			.map(item => ('reason' in item ? item.reason : undefined))
			.slice(1),
		['offline', 'interrupted', 'blocked'],
	);
	// Opening and dropping at once is not a new start
	await connect();
	t.is(drop(503), getRetryDelay(4));
	// It is how the login goes on, not a problem
	const count = news.length;
	t.is(drop(515), 0);
	t.is(news.length, count);
});

test('when WhatsApp does not want this computer it does not insist', async t => {
	for (const [statusCode, reason] of [
		[401, 'logged-out'],
		[403, 'banned'],
		[440, 'replaced'],
	] as const) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const {news, getSocket} = await openEngine();
		const plan = () =>
			getSocket().options.reconnect({
				error: undefined,
				statusCode,
				initiatedBy: 'server',
				attempt: 1,
				isLoggedIn: true,
			});
		t.false(plan());
		t.false(plan());
		t.deepEqual(
			news.filter(({type}) => type === 'over'),
			[{type: 'over', reason}],
		);
	}
});

test('an old version is replaced once with the one WhatsApp has now', async t => {
	const {news, sockets, getSocket} = await openEngine({
		getVersion: async () => [2, 3000, 123],
	});
	const refuse = () =>
		getSocket().options.reconnect({
			error: undefined,
			statusCode: 405,
			initiatedBy: 'server',
			attempt: 1,
			isLoggedIn: true,
		});
	t.false(refuse());
	await settle();
	t.is(sockets.length, 2);
	t.deepEqual(sockets[1]!.options.version, [2, 3000, 123]);
	t.true(sockets[0]!.calls.includes('destroy'));
	t.true(sockets[1]!.calls.includes('connect'));
	t.false(refuse());
	t.like(news.at(-1), {type: 'over', reason: 'outdated'});
});

test('the first time: the code, the yes of the phone, then its chats', async t => {
	const {engine, news, saved, getSocket, connect} = await openEngine({
		isNew: true,
		isOpen: false,
	});
	const socket = getSocket();
	socket.emit('connection.update', {qr: 'https://wa.me/made-up'});
	t.deepEqual(news, [{type: 'code', text: 'https://wa.me/made-up'}]);
	Object.assign(socket.options.auth.creds, {
		me: {id: '15550100000:7@s.whatsapp.net'},
	});
	socket.emit('creds.update', {});
	socket.emit('connection.update', {isNewLogin: true});
	await connect();
	// The library asks for the rest on its own, after the first chats
	t.false(socket.calls.includes('resyncAppState'));
	const {INITIAL_BOOTSTRAP, RECENT} = proto.HistorySync.HistorySyncType;
	socket.emit('messaging-history.set', {
		chats: [{id: anna, unreadCount: 1, name: 'Not kept'}],
		contacts: [{id: anna, notify: 'Annie'}],
		messages: [
			makeMessage({id: 'B'}, 'To read', 2),
			makeMessage({id: 'A'}, 'Already read', 1),
		],
		syncType: INITIAL_BOOTSTRAP,
	});
	t.false(news.some(({type}) => type === 'settled' || type === 'live'));
	socket.emit('messaging-history.status', {
		syncType: RECENT,
		status: 'complete',
		explicit: true,
	});
	t.deepEqual(
		news.map(({type}) => type),
		['code', 'linked', 'status', 'settled'],
	);

	await engine.finish();
	const last = saved.findLast(change => change.chats !== undefined);
	const chats = JSON.parse(String(last?.chats)) as Array<
		Record<string, unknown>
	>;
	t.like(chats[0], {id: anna, last: {id: 'B'}});
	// Only the one that was not already read
	t.deepEqual(chats[0]!['missed'], [{id: 'B', time: (start + 2) * 1000}]);
	t.false(JSON.stringify(chats).includes('Not kept'));
	t.true(socket.calls.includes('destroy'));
});

test('leaving tells WhatsApp, and does not try again', async t => {
	const {engine, news, getSocket} = await openEngine();
	await engine.logOut();
	t.true(getSocket().calls.includes('logout'));
	const count = news.length;
	t.false(
		getSocket().options.reconnect({
			error: undefined,
			statusCode: 401,
			initiatedBy: 'local',
			attempt: 1,
			isLoggedIn: true,
		}),
	);
	getSocket().emit('connection.update', {connection: 'close'});
	t.is(news.length, count);
});

test('a key is known as saved only once it is on the disk', async t => {
	let confirm!: () => void;
	const {getSocket} = await openEngine({
		account: await makeAccount(),
		save: async () =>
			new Promise(resolve => {
				confirm = resolve;
			}),
	});
	const {keys} = getSocket().options.auth;
	let isSaved = false;
	const saving = (async () => {
		await keys.set({session: {anna: toBytes('secret')}});
		isSaved = true;
	})();
	await settle();
	t.false(isSaved);
	confirm();
	await saving;
	t.true(isSaved);
	const {anna: found} = await keys.get('session', ['anna']);
	t.deepEqual([...found!], [...toBytes('secret')]);
});

test('a key that is not saved is an error for the library', async t => {
	const {getSocket} = await openEngine({
		async save() {
			throw new Error('Disk full');
		},
	});
	const {keys} = getSocket().options.auth;
	await t.throwsAsync(
		async () => keys.set({session: {anna: toBytes('secret')}}),
		{message: 'Disk full'},
	);
	// It must not go on as if it were there
	t.deepEqual(await keys.get('session', ['anna']), {});
});

test('what says who wrote each message is never on the disk', async t => {
	const {getSocket, saved} = await openEngine();
	const {keys} = getSocket().options.auth;
	const before = saved.length;
	await keys.set({'message-secret': {[anna]: toBytes('x')}} as never);
	t.is(saved.length, before);
	const found = await keys.get('message-secret' as never, [anna]);
	t.truthy((found as Record<string, unknown>)[anna]);
});

test('a group message without a participant cannot break the whole list', async t => {
	const {engine, receive, getLive} = await openEngine();
	receive(
		makeMessage({id: 'A'}, 'One'),
		makeMessage({id: 'B', remoteJid: group, participant: ''}, 'Two', 1),
	);
	const list = await engine.getThreads('chats', page);
	t.is(list.threads.length, 2);
	t.true(
		getLive('message').every(value =>
			Boolean(parseLiveEvent('message', value)),
		),
	);
	t.deepEqual(parseAnswer('getThreads', list), list);
});

test('retry now wakes an offline socket and leaves a live one alone', async t => {
	const {engine, getSocket} = await openEngine();
	const socket = getSocket();
	await engine.reconnect();
	t.is(socket.calls.filter(name => name === 'connect').length, 1);
	socket.emit('connection.update', {connection: 'close'});
	await engine.reconnect();
	t.is(socket.calls.filter(name => name === 'connect').length, 2);
	await engine.finish();
	await engine.reconnect();
	t.is(socket.calls.filter(name => name === 'connect').length, 2);
});

test('after sleep the old socket is closed before it reconnects, and never after logout', async t => {
	const {engine, getSocket, news, connect} = await openEngine();
	const socket = getSocket();
	const later = Date.now() + 90_000;
	await engine.checkConnectionHealth(later);
	t.deepEqual(socket.calls.slice(-2), ['disconnect', 'connect']);
	t.like(news.at(-1), {type: 'status', status: 'disconnected'});
	await connect();
	await engine.checkConnectionHealth(later + 10_000);
	t.is(socket.calls.filter(name => name === 'disconnect').length, 1);
	await engine.finish();
	await engine.checkConnectionHealth(later + 100_000);
	t.is(socket.calls.at(-1), 'destroy');
});

test('a connection stuck opening gets a new attempt without a sleep event', async t => {
	const {engine, getSocket} = await openEngine({isOpen: false});
	const now = Date.now();
	const socket = getSocket();
	socket.emit('connection.update', {connection: 'connecting'});
	for (let elapsed = 10_000; elapsed <= 160_000; elapsed += 10_000) {
		// eslint-disable-next-line no-await-in-loop -- one tick of the clock at a time
		await engine.checkConnectionHealth(now + elapsed);
	}

	t.deepEqual(socket.calls, ['connect', 'disconnect', 'connect']);
	await engine.finish();
});

test('typing in a known chat is passive and a pause ends it', async t => {
	const {receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	receive(makeMessage({id: 'B', remoteJid: group, participant: anna}, 'Hello'));
	const socket = getSocket();
	const before = [...socket.calls];
	const typing = {lastKnownPresence: 'composing'} as const;
	socket.emit('presence.update', {id: anna, presences: {[anna]: typing}});
	socket.emit('presence.update', {
		id: group,
		presences: {[anna]: typing, [myHidden]: typing},
	});
	socket.emit('presence.update', {
		id: anna,
		presences: {[anna]: {lastKnownPresence: 'available'}},
	});
	t.deepEqual(
		getLive('typing').map(({threadId, userId, isTyping}) => [
			threadId,
			userId,
			isTyping,
		]),
		[
			[anna, anna, true],
			[group, anna, true],
			[anna, anna, false],
		],
	);
	t.deepEqual(socket.calls, before);
	t.is(
		parseLiveEvent('typing', {threadId: anna, userId: anna, isTyping: 'true'}),
		undefined,
	);
});

test('WhatsApp typing uses the same recipient as messages and never announces online', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A', remoteJidAlt: annaHidden}, 'One'));
	receive(makeMessage({id: 'B', remoteJid: group, participant: anna}, 'Two'));
	const socket = getSocket();
	const {threads} = await engine.getThreads('chats', page);
	const direct = threads.find(thread => !thread.isGroup)!;
	t.deepEqual(socket.presence, []);
	t.true(await engine.updateTyping(direct.id, 'subscribe'));
	socket.emit('presence.update', {
		id: annaHidden,
		presences: {[anna]: {lastKnownPresence: 'composing'}},
	});
	t.like(getLive('typing').at(-1), {threadId: direct.id, isTyping: true});
	t.true(await engine.updateTyping(direct.id, 'start'));
	t.true(await engine.updateTyping(direct.id, 'stop'));
	t.true(await engine.updateTyping(group, 'subscribe'));
	t.true(await engine.updateTyping(group, 'start'));
	t.true(await engine.updateTyping(group, 'stop'));
	t.deepEqual(socket.presence, [
		['subscribe', annaHidden],
		['composing', annaHidden],
		['paused', annaHidden],
		['subscribe', group],
		['composing', group],
		['paused', group],
	]);
	t.deepEqual(socket.sent, []);
	t.deepEqual(socket.read, []);
	t.true(parseAnswer('updateTyping', true));
	t.throws(() => parseAnswer('updateTyping', 'true'));
});

test('typing cannot open a new chat, target ourselves or wait for reconnection', async t => {
	const {engine, receive, getSocket, connect} = await openEngine();
	receive(makeMessage({id: 'A'}, 'One'));
	receive(makeMessage({id: 'B', remoteJid: me, fromMe: true}, 'Two'));
	const socket = getSocket();
	t.false(await engine.updateTyping(bruno, 'subscribe'));
	t.false(await engine.updateTyping(me, 'start'));
	socket.emit('connection.update', {connection: 'close'});
	t.false(await engine.updateTyping(anna, 'start'));
	await connect();
	t.deepEqual(socket.presence, []);
	t.true(await engine.updateTyping(anna, 'subscribe'));
	t.deepEqual(socket.presence, [['subscribe', anna]]);
});

test('a WhatsApp video call only targets the current owner of a private chat', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A', remoteJidAlt: annaHidden}, 'One'));
	receive(makeMessage({id: 'B', remoteJid: group, participant: anna}, 'Two'));
	receive(makeMessage({id: 'C', remoteJid: me, fromMe: true}, 'Three'));
	const {threads} = await engine.getThreads('chats', page);
	const direct = threads.find(
		thread => thread.id === anna || thread.id === annaHidden,
	)!;
	t.is(engine.callTarget(direct.id)?.address, annaHidden);
	t.is(engine.callTarget(group), undefined);
	t.is(engine.callTarget(me), undefined);
	t.is(engine.callTarget(bruno), undefined);
	getSocket().emit('connection.update', {connection: 'close'});
	t.is(engine.callTarget(direct.id), undefined);
});
