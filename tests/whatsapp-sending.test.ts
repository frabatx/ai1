/* eslint-disable @typescript-eslint/no-unsafe-call */

import test, {type ExecutionContext} from 'ava';
import {WAMessageStatus, WAMessageStubType} from 'baileys';
import {
	anna,
	annaHidden,
	bruno,
	brunoHidden,
	group,
	inChat,
	makeBoom,
	makeMessage,
	me,
	openEngine,
	settle,
	start,
	toBytes,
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

/** Nothing sent gets an answer: the ids are of what was tried */
function loseAnswers(
	socket: Awaited<ReturnType<typeof openEngine>>['sockets'][0],
) {
	const ids: string[] = [];
	const relay = socket.relayMessage.bind(socket);
	socket.relayMessage = async (_to, _message, {messageId = ''}) => {
		ids.push(messageId);
		throw makeBoom(408);
	};

	return {
		ids,
		restore() {
			socket.relayMessage = relay;
		},
	};
}

test('what may have been sent is confirmed only by its own chat', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(
		makeMessage({id: 'A'}, 'Hi', 1),
		makeMessage({id: 'B', remoteJid: bruno}, 'Hi', 2),
	);
	const socket = getSocket();
	const {ids} = loseAnswers(socket);
	await t.throwsAsync(engine.sendText(anna, 'For Anna', {sendingId: '1'}), {
		message: 'uncertain',
	});
	const [id] = ids;
	const status = WAMessageStatus.DELIVERY_ACK;
	const confirm = (remoteJid: string, fromMe: boolean) => {
		socket.emit('messages.update', [
			{key: {id, remoteJid, fromMe}, update: {status}},
		]);
	};

	// Who writes chooses the id: it can be the same in another chat
	confirm(bruno, true);
	confirm(anna, false);
	socket.emit('message-receipt.update', [
		{
			key: {id, remoteJid: bruno, fromMe: true},
			receipt: {userJid: bruno, receiptTimestamp: 1},
		},
	]);
	t.is(getLive('message').length, 2);
	// Nor can someone else have it by asking for it once more
	const {getMessage} = socket.options;
	const mine = {id, fromMe: true};
	t.is(await getMessage({...mine, remoteJid: bruno}), undefined);
	t.is(await getMessage({id, remoteJid: anna, fromMe: false}), undefined);
	const again = await getMessage({...mine, remoteJid: anna});
	t.is(again?.extendedTextMessage?.text, 'For Anna');

	// The same person, called in the other way
	socket.emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	confirm(annaHidden, true);
	t.like(getLive('message')[2], {text: 'For Anna', isOutgoing: true});
});

test('what may have been sent is forgotten after a while', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const {ids} = loseAnswers(socket);
	await t.throwsAsync(engine.sendText(anna, 'Lost', {sendingId: '1'}));
	const {now} = Date;
	t.teardown(() => {
		Date.now = now;
	});
	Date.now = () => now() + 25 * 60 * 60_000;
	const key = {id: ids[0]!, remoteJid: anna, fromMe: true};
	t.is(await socket.options.getMessage(key), undefined);
	socket.emit('messages.update', [
		{key, update: {status: WAMessageStatus.DELIVERY_ACK}},
	]);
	t.is(getLive('message').length, 1);
});

test('a text tried again is the same message, any other is not', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const {ids, restore} = loseAnswers(socket);
	await t.throwsAsync(engine.sendText(anna, 'Ok', {sendingId: '1'}));
	restore();
	const id = await engine.sendText(anna, 'Ok', {sendingId: '1'});
	t.is(id, mineIn(anna, ids[0]!));
	t.is(socket.sent.length, 1);
	// Once it is there it does not leave again
	t.is(await engine.sendText(anna, 'Ok', {sendingId: '1'}), id);
	t.is(socket.sent.length, 1);
	t.not(await engine.sendText(anna, 'Ok', {sendingId: '2'}), id);
	// The first time turned out to be good: the screen already has it
	socket.emit('messages.update', [
		{
			key: {id: ids[0]!, remoteJid: anna, fromMe: true},
			update: {status: WAMessageStatus.DELIVERY_ACK},
		},
	]);
	t.is(getLive('message').length, 1);
});

test.serial(
	'a photo tried again is the same also if two chats became one',
	async t => {
		const {fetch: original} = globalThis;
		t.teardown(() => {
			globalThis.fetch = original;
		});
		globalThis.fetch = async () =>
			Response.json({url: 'https://mmg.whatsapp.net/x', direct_path: '/x'});
		const {engine, receive, getSocket} = await openEngine();
		receive(
			makeMessage({id: 'A'}, 'By number', 1),
			makeMessage({id: 'B', remoteJid: annaHidden}, 'By the other id', 2),
		);
		const socket = getSocket();
		const {ids, restore} = loseAnswers(socket);
		await t.throwsAsync(engine.sendMedia(anna, photo, 'keep'));
		socket.emit('lid-mapping.update', {lid: annaHidden, pn: anna});
		restore();
		await engine.sendMedia(anna, photo, 'keep');
		t.is(socket.sent[0]!.options.messageId, ids[0]);
		const {threads} = await engine.getThreads('chats', page);
		t.is(threads.length, 1);
	},
);

test('a confirmation that comes before the answer counts', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const confirm = (id: string) => {
		socket.emit('messages.update', [
			{
				key: {id, remoteJid: anna, fromMe: true},
				update: {status: WAMessageStatus.DELIVERY_ACK},
			},
		]);
	};

	// It has arrived, and only then the connection drops
	socket.relayMessage = async (_to, _message, {messageId = ''}) => {
		confirm(messageId);
		throw makeBoom(408);
	};

	const id = await engine.sendText(anna, 'Here', {sendingId: '1'});
	const {messages} = await engine.getMessages(anna, {limit: 2});
	t.deepEqual(
		messages.map(message => message.id),
		[inChat(anna, 'A'), id],
	);
	// The screen has just written it
	t.is(getLive('message').length, 1);

	// Or there is no other answer at all
	socket.relayMessage = async (_to, _message, {messageId = ''}) => {
		setImmediate(confirm, messageId);
		return new Promise(() => {});
	};

	await t.notThrowsAsync(engine.sendText(anna, 'Here too', {sendingId: '2'}));
});

test('trying again without a network does not lose what was sent before', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const {ids} = loseAnswers(socket);
	await t.throwsAsync(engine.sendText(anna, 'Lost?', {sendingId: '1'}));
	socket.emit('connection.update', {connection: 'close'});
	await t.throwsAsync(engine.sendText(anna, 'Lost?', {sendingId: '1'}), {
		message: 'uncertain',
	});
	t.is(ids.length, 1);
	socket.emit('connection.update', {connection: 'open'});
	await settle();
	socket.emit('messages.update', [
		{
			key: {id: ids[0]!, remoteJid: anna, fromMe: true},
			update: {status: WAMessageStatus.DELIVERY_ACK},
		},
	]);
	t.like(getLive('message')[1], {text: 'Lost?'});
});

/** How it went, for what was sent with an id of its own */
const say = (
	{getSocket}: Awaited<ReturnType<typeof openEngine>>,
	id: string,
	status: WAMessageStatus,
) => {
	getSocket().emit('messages.update', [
		{key: {id, remoteJid: anna, fromMe: true}, update: {status}},
	]);
};

test('a refusal says nothing of the time before, which can still be good', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket, getLive} = opened;
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const send = async () => engine.sendText(anna, 'Lost?', {sendingId: '1'});
	socket.sendError = makeBoom(408);
	await t.throwsAsync(send(), {message: 'uncertain'});
	for (const error of [makeBoom(403), makeBoom(463)]) {
		socket.sendError = error;
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await t.throwsAsync(send(), {message: 'uncertain'});
	}

	// Nor does it if it does not even leave
	socket.emit('connection.update', {connection: 'close'});
	await t.throwsAsync(send(), {message: 'uncertain'});
	socket.emit('chats.delete', [anna]);
	await t.throwsAsync(send(), {message: 'uncertain'});
	t.is(getLive('message').length, 1);
	say(opened, socket.asked[0]!.messageId!, WAMessageStatus.DELIVERY_ACK);
	t.like(getLive('message')[1], {text: 'Lost?', isOutgoing: true});
});

test('what was refused every time was not sent', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const send = async (sendingId: string) =>
		engine.sendText(anna, 'No', {sendingId});
	socket.sendError = makeBoom(408);
	await t.throwsAsync(send('another one'), {message: 'uncertain'});
	socket.sendError = makeBoom(403);
	await t.throwsAsync(send('1'), {message: 'refused'});
	await t.throwsAsync(send('1'), {message: 'refused'});
	socket.emit('connection.update', {connection: 'close'});
	await t.throwsAsync(send('1'), {message: 'not-connected'});
	socket.emit('connection.update', {connection: 'open'});
	await settle();
	socket.sendError = undefined;
	await t.notThrowsAsync(send('1'));
	t.is(socket.sent.length, 1);
});

/** Where photos go: `onUpload` is what happens in the meantime */
const fakeUploads = (
	t: ExecutionContext,
	onUpload: () => Promise<void> | void,
) => {
	const {fetch: original} = globalThis;
	t.teardown(() => {
		globalThis.fetch = original;
	});
	globalThis.fetch = async () => {
		await onUpload();
		return Response.json({
			url: 'https://mmg.whatsapp.net/x',
			direct_path: '/x',
		});
	};
};

test.serial(
	'a photo does not leave again if it turns out to be there while it gets ready',
	async t => {
		const opened = await openEngine();
		const {engine, receive, getSocket, getLive} = opened;
		receive(makeMessage({id: 'A'}, 'Hi'));
		const socket = getSocket();
		let onUpload = () => {};
		fakeUploads(t, () => {
			onUpload();
		});
		socket.sendError = makeBoom(408);
		await t.throwsAsync(engine.sendMedia(anna, photo, 'keep'), {
			message: 'uncertain',
		});
		socket.sendError = undefined;
		const [{messageId = ''}] = socket.asked as [{messageId?: string}];
		onUpload = () => {
			say(opened, messageId, WAMessageStatus.DELIVERY_ACK);
		};

		const id = await engine.sendMedia(anna, photo, 'keep');
		t.is(socket.asked.length, 1);
		t.is(getLive('message').length, 2);
		t.is(getLive('message')[1]!.id, id);
	},
);

test.serial(
	'a photo that cannot get ready was not sent, unless it was before',
	async t => {
		const {engine, receive, getSocket} = await openEngine();
		receive(makeMessage({id: 'A'}, 'Hi'));
		const socket = getSocket();
		let isBroken = true;
		fakeUploads(t, () => {
			if (isBroken) throw new Error('Made up');
		});
		const send = async () => engine.sendMedia(anna, photo, 'keep');
		await t.throwsAsync(send(), {message: 'not-told'});
		isBroken = false;
		socket.sendError = makeBoom(408);
		await t.throwsAsync(send(), {message: 'uncertain'});
		isBroken = true;
		await t.throwsAsync(send(), {message: 'uncertain'});
		t.is(socket.asked.length, 1);
	},
);

test.serial(
	'who writes with the id of something sent from here does not take its place',
	async t => {
		const opened = await openEngine();
		const {engine, receive, getSocket, getLive} = opened;
		receive(makeMessage({id: 'A'}, 'Hi'));
		fakeUploads(t, () => {});
		const socket = getSocket();
		const works = [
			async () => engine.sendText(anna, 'Mine', {sendingId: '1'}),
			async () => engine.sendMedia(anna, photo, 'keep'),
		];
		for (const work of works) {
			socket.sendError = makeBoom(408);
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await t.throwsAsync(work(), {message: 'uncertain'});
			const {messageId = ''} = socket.asked.at(-1)!;
			receive(makeMessage({id: messageId}, 'Theirs', 1));
			const theirs = getLive('message').at(-1)!;
			t.like(theirs, {text: 'Theirs', isOutgoing: false});

			// Who could not open mine still gets mine
			const key = {id: messageId, remoteJid: anna};
			const {getMessage} = socket.options;
			// eslint-disable-next-line no-await-in-loop -- as above
			const mine = await getMessage({...key, fromMe: true});
			t.truthy(mine);
			t.not(mine?.conversation, 'Theirs');

			socket.sendError = undefined;
			const count = socket.sent.length;
			// eslint-disable-next-line no-await-in-loop -- as above
			const id = await work();
			t.is(socket.sent.length, count + 1);
			t.is(socket.sent.at(-1)!.options.messageId, messageId);

			// They are two, and each can be told from the other
			t.not(id, theirs.id);
			// eslint-disable-next-line no-await-in-loop -- as above
			t.like(await engine.getMessage(anna, id), {isOutgoing: true});
			// eslint-disable-next-line no-await-in-loop -- as above
			t.like(await engine.getMessage(anna, theirs.id), {text: 'Theirs'});
			// What is said of one is not of the other
			receive(
				makeMessage(
					{id: `X${messageId}`},
					{
						reactionMessage: {
							key: {id: messageId, remoteJid: anna, fromMe: true},
							text: '👍',
						},
					},
				),
			);
			socket.emit('messages.reaction', [
				{
					key: {id: messageId, remoteJid: anna, fromMe: true},
					reaction: {text: '👍', key: {remoteJid: anna, fromMe: false}},
				},
			]);
			// eslint-disable-next-line no-await-in-loop -- as above
			const [own, other] = await Promise.all([
				engine.getMessage(anna, id),
				engine.getMessage(anna, theirs.id),
			]);
			t.is(own?.reactions?.length, 1);
			t.is(other?.reactions, undefined);
		}
	},
);

test('nor does it if something sent from here is already there', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const id = await engine.sendText(anna, 'Mine', {sendingId: '1'});
	const [{messageId = ''}] = getSocket().asked as [{messageId?: string}];
	receive(makeMessage({id: messageId}, 'Theirs', 5));
	t.like(getLive('message').at(-1), {text: 'Theirs', isOutgoing: false});
	t.like(await engine.getMessage(anna, id), {text: 'Mine'});
	// They take back only their own
	getSocket().emit('messages.update', [
		{
			key: {id: messageId, remoteJid: anna, fromMe: false},
			update: {message: null, messageStubType: WAMessageStubType.REVOKE},
		},
	]);
	t.is(getLive('removal').length, 1);
	t.is(getLive('removal')[0]!.messageIds[0], getLive('message').at(-1)!.id);
	t.like(await engine.getMessage(anna, id), {text: 'Mine'});
});

test('what was seen before the answer came is seen', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket, getLive} = opened;
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	socket.onSend = () => {
		say(opened, socket.asked.at(-1)!.messageId!, WAMessageStatus.READ);
	};

	const id = await engine.sendText(anna, 'Quick', {sendingId: '1'});
	t.is(getLive('seen').length, 0);
	await settle();
	// Only once who sent it knows how it is called
	t.deepEqual(getLive('seen'), [{threadId: anna, messageId: id}]);
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads[0]!.seenId, id);
});

test('in a group too, once all of them have seen it', async t => {
	const {engine, getSocket, getLive} = await openEngine();
	const socket = getSocket();
	const participants = [me, anna, bruno].map(id => ({id}));
	socket.emit('groups.upsert', [
		{id: group, subject: 'Trip', owner: undefined, participants},
	]);
	const see = (userJid: string) => {
		socket.emit('message-receipt.update', [
			{
				key: {
					id: socket.asked.at(-1)!.messageId!,
					remoteJid: group,
					fromMe: true,
				},
				receipt: {userJid, readTimestamp: start + 5},
			},
		]);
	};

	socket.onSend = () => {
		see(anna);
	};

	const id = await engine.sendText(group, 'Quick', {sendingId: '1'});
	await settle();
	t.is(getLive('seen').length, 0);
	see(bruno);
	t.deepEqual(getLive('seen'), [{threadId: group, messageId: id}]);
});

test('the first answer still counts after a retry to the hidden id', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket, getLive} = opened;
	receive(makeMessage({id: 'A'}, 'Hi'));
	const socket = getSocket();
	const send = async () => engine.sendText(anna, 'For Anna', {sendingId: '1'});
	socket.sendError = makeBoom(408);
	await t.throwsAsync(send(), {message: 'uncertain'});
	socket.emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	receive(makeMessage({id: 'B', remoteJidAlt: brunoHidden}, 'From Bruno', 2));
	socket.sendError = makeBoom(403);
	await t.throwsAsync(send(), {message: 'uncertain'});
	const {messageId = ''} = socket.asked[0]!;
	say(opened, messageId, WAMessageStatus.READ);
	t.like(getLive('message').at(-1), {threadId: anna, text: 'For Anna'});
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads.find(({id}) => id === anna)?.seenId, mineIn(anna, messageId));
	t.is(threads.find(({id}) => id === brunoHidden)?.seenId, undefined);
	await send();
	t.is(socket.asked.length, 2);
});

test.serial(
	'a failed upload cannot undo a confirmation that came in the meantime',
	async t => {
		const opened = await openEngine();
		const {engine, receive, getSocket} = opened;
		receive(makeMessage({id: 'A'}, 'Hi'));
		const socket = getSocket();
		fakeUploads(t, () => {
			const id = socket.asked[0]?.messageId;
			if (id) {
				say(opened, id, WAMessageStatus.DELIVERY_ACK);
				throw new Error('Made up');
			}
		});
		socket.sendError = makeBoom(408);
		await t.throwsAsync(engine.sendMedia(anna, photo, 'keep'), {
			message: 'uncertain',
		});
		const id = await engine.sendMedia(anna, photo, 'keep');
		t.is(id, mineIn(anna, socket.asked[0]!.messageId!));
		t.is(socket.asked.length, 1);
	},
);
