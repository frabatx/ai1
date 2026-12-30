/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import test, {type ExecutionContext} from 'ava';
import {Long, type tl} from '@mtcute/core';
import type {MediaToSend} from '../source/media/to-send.js';
import {isUncertain} from '../source/chat/send-problem.js';
import {
	alice,
	ALICE,
	aMoment,
	bigGroup,
	BIG_GROUP,
	chats,
	type FakeServer,
	group,
	GROUP,
	makeDialog,
	makeMessage,
	lateAnswer,
	noAnswer,
	openWith,
	refuse,
	SELF,
	until,
	users,
	wrap,
} from './_telegram.js';

const openChats = async (t: ExecutionContext) =>
	openWith(
		t,
		[makeDialog(ALICE, 10), makeDialog(BIG_GROUP, 9), makeDialog(GROUP, 8)],
		[makeMessage(10, ALICE), makeMessage(9, BIG_GROUP), makeMessage(8, GROUP)],
	);

const now = () => Math.floor(Date.now() / 1000);

/** What Telegram says of a text sent to a person */
const takeText = (server: FakeServer, id: number) => () => ({
	_: 'updateShortSentMessage',
	out: true,
	id,
	date: now(),
	...server.count(),
});

const toHistory = (...messages: tl.TypeMessage[]) => ({
	_: 'messages.messagesSlice',
	count: 100,
	messages,
	topics: [],
	users,
	chats,
});

test('a text goes in its chat, and comes back once', async t => {
	const {client, server, getEvents} = await openChats(t);
	server.answer('messages.sendMessage', takeText(server, 11));
	t.is(await client.sendText(alice, 'Hello'), `${alice}/11`);
	await until(() => getEvents('message').length === 1);
	const [message] = getEvents('message');
	t.is(message?.id, `${alice}/11`);
	t.is(message?.threadId, alice);
	t.true(message?.isOutgoing);
	t.is(message?.itemType === 'text' && message.text, 'Hello');

	const [asked] = server.getAsked('messages.sendMessage');
	t.is(asked!['peer'].userId, ALICE);
	t.is(asked!['replyTo'], undefined);
	// The count goes on: what comes next is not taken for something missing
	server.pushMessage(makeMessage(12, ALICE));
	await until(() => getEvents('message').length === 2);
	t.is(server.getAsked('updates.getDifference').length, 1);
});

test('a reply answers the right message', async t => {
	const {client, server, getEvents} = await openChats(t);
	const original = makeMessage(9, BIG_GROUP);
	server.answer('messages.getHistory', () => toHistory(original));
	const {messages} = await client.getMessages(bigGroup, {limit: 1});
	server.answer('messages.sendMessage', ({randomId, message}) =>
		wrap(
			{_: 'updateMessageID', id: 20, randomId},
			{
				_: 'updateNewChannelMessage',
				message: makeMessage(20, BIG_GROUP, {
					out: true,
					message,
					replyTo: {_: 'messageReplyHeader', replyToMsgId: 9},
				}),
				pts: 1,
				ptsCount: 1,
			},
		),
	);
	t.is(
		await client.sendText(bigGroup, 'Yes', {replyTo: messages[0]}),
		`${bigGroup}/20`,
	);
	const [asked] = server.getAsked('messages.sendMessage');
	t.is(asked!['peer'].channelId, BIG_GROUP);
	t.is(asked!['replyTo'].replyToMsgId, 9);
	await until(() => getEvents('message').length === 1);
	t.is(getEvents('message')[0]?.repliedTo?.text, 'Text 9');
});

test('a text without an answer is sent again as the same one', async t => {
	const {client, server} = await openChats(t);
	server.answer('messages.sendMessage', noAnswer, takeText(server, 11));
	const error = await t.throwsAsync(client.sendText(alice, 'Hello'));
	t.true(isUncertain(error));
	t.is(await client.sendText(alice, 'Hello'), `${alice}/11`);
	// Another text, or another chat, is another message
	server.answer('messages.sendMessage', takeText(server, 12));
	await client.sendText(alice, 'Hello');
	const [first, second, third] = server
		.getAsked('messages.sendMessage')
		.map(({randomId}) => String(randomId));
	t.is(first, second);
	t.not(second, third);
});

test('a text answered too late is not told as refused', async t => {
	const {client, server} = await openChats(t);
	server.answer('messages.sendMessage', lateAnswer, takeText(server, 11));
	const error = await t.throwsAsync(client.sendText(alice, 'Hello'));
	t.true(isUncertain(error));
	await client.sendText(alice, 'Hello');
	const [first, second] = server.getAsked('messages.sendMessage');
	t.is(String(first!['randomId']), String(second!['randomId']));
});

test('a text that had arrived is found, not sent twice', async t => {
	const {client, server} = await openChats(t);
	server.answer('messages.sendMessage', noAnswer, () =>
		refuse(500, 'RANDOM_ID_DUPLICATE'),
	);
	server.answer('messages.getHistory', () =>
		toHistory(
			makeMessage(12, ALICE, {message: 'Hello'}),
			makeMessage(11, ALICE, {out: true, message: 'Hello', date: now()}),
			makeMessage(10, ALICE, {out: true, message: 'Hello'}),
		),
	);
	await t.throwsAsync(client.sendText(alice, 'Hello'));
	t.is(await client.sendText(alice, 'Hello'), `${alice}/11`);
	t.is(server.getAsked('messages.sendMessage').length, 2);
});

test('the same words much later are another message', async t => {
	const {client, server, getEvents} = await openChats(t);
	server.answer('messages.sendMessage', noAnswer, takeText(server, 12));
	await t.throwsAsync(client.sendText(alice, 'Good night'));
	// It had arrived, two minutes ago
	server.pushMessage(
		makeMessage(11, ALICE, {
			out: true,
			message: 'Good night',
			date: now() - 120,
		}),
	);
	await until(() => getEvents('message').length === 1);
	t.is(await client.sendText(alice, 'Good night'), `${alice}/12`);
	const [first, second] = server.getAsked('messages.sendMessage');
	t.not(String(first!['randomId']), String(second!['randomId']));
});

test('what was refused was not sent', async t => {
	const {client, server} = await openChats(t);
	server.answer('messages.sendMessage', () =>
		refuse(403, 'CHAT_WRITE_FORBIDDEN'),
	);
	const error = await t.throwsAsync(client.sendText(group, 'Hello'));
	t.false(isUncertain(error));
	t.is(error?.message, 'This chat does not allow it');

	server.goDown();
	const offline = await t.throwsAsync(client.sendText(group, 'Hello'));
	t.false(isUncertain(offline));
	t.is(server.getAsked('messages.sendMessage').length, 1);
});

const photo = (sendingId: string): MediaToSend => ({
	kind: 'photo',
	data: new Uint8Array([0xff, 0xd8, 0xff]),
	width: 80,
	height: 60,
	sendingId,
});
const video: MediaToSend = {
	kind: 'video',
	data: new Uint8Array([1, 2, 3]),
	width: 80,
	height: 60,
	durationMs: 1500,
	sendingId: '333',
};

/** A server that keeps the files, and puts them in the chat of Alice */
const takeMedia = (server: FakeServer) => {
	let id = 10;
	let fileId = 0;
	const put = (randomIds: Long[]) =>
		wrap(
			...randomIds.flatMap((randomId): tl.TypeUpdate[] => {
				id++;
				return [
					{_: 'updateMessageID', id, randomId},
					{
						_: 'updateNewMessage',
						message: makeMessage(id, ALICE, {
							out: true,
							message: '',
							media: {
								_: 'messageMediaPhoto',
								photo: {_: 'photoEmpty', id: Long.ONE},
							},
						}),
						...server.count(),
					},
				];
			}),
		);
	server.answer('upload.saveFilePart', () => true);
	server.answer('messages.uploadMedia', ({media}) => {
		const file = {
			id: Long.fromNumber(++fileId),
			accessHash: Long.ONE,
			fileReference: new Uint8Array([1]),
			date: 0,
			dcId: 2,
		};
		return media._ === 'inputMediaUploadedPhoto'
			? {_: 'messageMediaPhoto', photo: {_: 'photo', ...file, sizes: []}}
			: {
					_: 'messageMediaDocument',
					document: {
						_: 'document',
						...file,
						mimeType: 'video/mp4',
						size: 3,
						attributes: [],
					},
				};
	});
	const single = ({randomId}: Record<string, any>) => put([randomId as Long]);
	const album = ({multiMedia}: Record<string, any>) =>
		put(multiMedia.map(({randomId}: {randomId: Long}) => randomId));
	server.answer('messages.sendMedia', single);
	server.answer('messages.sendMultiMedia', album);
	return {single, album};
};

test('photos and videos go together, in order', async t => {
	const {client, server, getEvents} = await openChats(t);
	takeMedia(server);
	const ids = await client.sendMedia(
		alice,
		[photo('111'), video, photo('222')],
		'keep',
	);
	t.deepEqual(ids, [`${alice}/11`, `${alice}/12`, `${alice}/13`]);
	const [asked] = server.getAsked('messages.sendMultiMedia');
	t.is(asked!['peer'].userId, ALICE);
	t.deepEqual(
		asked!['multiMedia'].map(
			({randomId, media}: {randomId: Long; media: tl.TypeInputMedia}) => [
				String(randomId),
				media._,
			],
		),
		[
			['111', 'inputMediaPhoto'],
			['333', 'inputMediaDocument'],
			['222', 'inputMediaPhoto'],
		],
	);
	await until(() => getEvents('message').length === 3);

	// Trying again does not ask for anything
	const before = server.asked.length;
	t.deepEqual(
		await client.sendMedia(alice, [photo('111'), video, photo('222')], 'keep'),
		ids,
	);
	t.is(server.asked.length, before);
});

test('half an album is not sent', async t => {
	const {client, server, getEvents} = await openChats(t);
	takeMedia(server);
	server.answer('messages.uploadMedia', ({media}) =>
		media._ === 'inputMediaUploadedPhoto'
			? {
					_: 'messageMediaPhoto',
					photo: {
						_: 'photo',
						id: Long.ONE,
						accessHash: Long.ONE,
						fileReference: new Uint8Array([1]),
						date: 0,
						dcId: 2,
						sizes: [],
					},
				}
			: refuse(400, 'VIDEO_CONTENT_TYPE_INVALID'),
	);
	const error = await t.throwsAsync(
		client.sendMedia(alice, [photo('111'), video], 'keep'),
	);
	t.false(isUncertain(error));
	t.is(error?.message, 'Telegram did not take this file');
	t.is(server.getAsked('messages.sendMultiMedia').length, 0);
	t.is(server.getAsked('messages.sendMedia').length, 0);
	await aMoment();
	t.is(getEvents('message').length, 0);
});

test('an album without an answer is tried with the same numbers', async t => {
	const {client, server} = await openChats(t);
	const {album} = takeMedia(server);
	server.answer('messages.sendMultiMedia', noAnswer, album);
	const media = [photo('111'), photo('222')];
	const error = await t.throwsAsync(client.sendMedia(alice, media, 'keep'));
	t.true(isUncertain(error));
	t.regex(error!.message, /^The photos may have been sent/);
	const ids = await client.sendMedia(alice, media, 'keep');
	t.is(ids.length, 2);
	const numbers = server
		.getAsked('messages.sendMultiMedia')
		.map(({multiMedia}) =>
			multiMedia.map(({randomId}: {randomId: Long}) => String(randomId)),
		);
	t.deepEqual(numbers, [
		['111', '222'],
		['111', '222'],
	]);
});

test('to see once only where it is possible', async t => {
	const {client, server} = await openChats(t);
	takeMedia(server);
	t.deepEqual(client.getMediaViews(alice, 'photo'), ['keep', 'once']);
	t.deepEqual(client.getMediaViews(group, 'photo'), ['keep']);
	t.deepEqual(client.getMediaViews(String(SELF), 'photo'), ['keep']);

	await client.sendMedia(alice, [photo('111')], 'once');
	const [asked] = server.getAsked('messages.sendMedia');
	t.is(asked!['media'].ttlSeconds, 0x7f_ff_ff_ff);
	t.is(String(asked!['randomId']), '111');

	await t.throwsAsync(client.sendMedia(group, [photo('444')], 'once'));
	t.is(server.getAsked('messages.sendMedia').length, 1);
});

test('a file says nothing of what it was called here', async t => {
	const {client, server} = await openChats(t);
	takeMedia(server);
	await client.sendMedia(alice, [video], 'keep');
	const {media} = server.getAsked('messages.sendMedia')[0]!;
	t.is(media.file.name, 'video.mp4');
	t.true(media.nosoundVideo);
	t.deepEqual(media.attributes, [
		{
			_: 'documentAttributeVideo',
			supportsStreaming: true,
			duration: 1.5,
			w: 80,
			h: 60,
		},
	]);
});

test('a reaction goes to its message', async t => {
	const {client, server, getEvents} = await openChats(t);
	server.answer('messages.sendReaction', () =>
		wrap({
			_: 'updateMessageReactions',
			peer: {_: 'peerUser', userId: ALICE},
			msgId: 10,
			reactions: {
				_: 'messageReactions',
				results: [
					{
						_: 'reactionCount',
						reaction: {_: 'reactionEmoji', emoticon: '❤'},
						count: 1,
						chosenOrder: 0,
					},
				],
			},
		}),
	);
	await client.sendReaction(alice, `${alice}/10`, '❤️');
	const [asked] = server.getAsked('messages.sendReaction');
	t.is(asked!['msgId'], 10);
	t.is(asked!['reaction'][0].emoticon, '❤');
	await until(() => getEvents('change').length === 1);
	t.deepEqual(getEvents('change')[0]?.reactions, [
		{emoji: '❤', senderId: String(SELF)},
	]);
});

test('only the own messages are taken back, for everybody', async t => {
	const {client, server, getEvents} = await openChats(t);
	await t.throwsAsync(client.unsend(alice, `${alice}/10`), {
		message: 'Only what you sent can be taken back',
	});
	server.answer('messages.sendMessage', takeText(server, 11));
	const id = await client.sendText(alice, 'Wrong chat');
	await until(() => getEvents('message').length === 1);
	server.answer('messages.deleteMessages', () => ({
		_: 'messages.affectedMessages',
		...server.count(),
	}));
	await client.unsend(alice, id);
	const [asked] = server.getAsked('messages.deleteMessages');
	t.true(asked!['revoke']);
	t.deepEqual(asked!['id'], [11]);
	t.deepEqual(getEvents('removal'), [{threadId: alice, messageIds: [id]}]);
	t.is(getEvents('thread').at(-1)?.lastMessage?.id, `${alice}/10`);
	t.is(server.getAsked('messages.deleteMessages').length, 1);
});
