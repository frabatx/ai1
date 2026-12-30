/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {WAMessageStatus} from 'baileys';
import {
	anna,
	annaHidden,
	bruno,
	inChat,
	makeBoom,
	makeMessage,
	openEngine,
	settle,
	toBytes,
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
	t.is(id, inChat(anna, ids[0]!));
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
		message: 'not-connected',
	});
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
