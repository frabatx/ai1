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

/** The numbers made for two texts */
const first = {sendingId: '111'};
const second = {sendingId: '222'};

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
	t.is(await client.sendText(alice, 'Hello', first), `${alice}/11`);
	await until(() => getEvents('message').length === 1);
	const [message] = getEvents('message');
	t.is(message?.id, `${alice}/11`);
	t.is(message?.threadId, alice);
	t.true(message?.isOutgoing);
	t.is(message?.itemType === 'text' && message.text, 'Hello');

	const [asked] = server.getAsked('messages.sendMessage');
	t.is(asked!['peer'].userId, ALICE);
	t.is(String(asked!['randomId']), '111');
	t.is(asked!['replyTo'], undefined);
	// The count goes on: what comes next is not taken for something missing
	server.pushMessage(makeMessage(12, ALICE));
	await until(() => getEvents('message').length === 2);
	t.is(server.getAsked('updates.getDifference').length, 1);
});

test('a mention binds the selected user to the right UTF-16 range', async t => {
	const {client, server, getEvents} = await openChats(t);
	server.answer('messages.sendMessage', takeText(server, 11));
	await client.sendText(alice, '👋 @Alice', {
		...first,
		mentions: [{userId: alice, offset: 3, length: 6}],
	});
	await until(() => getEvents('message').length === 1);
	const [asked] = server.getAsked('messages.sendMessage');
	t.like(asked!['entities'][0], {
		_: 'inputMessageEntityMentionName',
		offset: 3,
		length: 6,
		userId: {_: 'inputUser', userId: ALICE},
	});
});

test('a group author without a public username can be tagged through the message', async t => {
	const {client, server, getEvents} = await openChats(t);
	const author = {_: 'user', id: 7001, min: true, firstName: 'Alex'} as const;
	const post = makeMessage(9, BIG_GROUP, {
		fromId: {_: 'peerUser', userId: author.id},
	});
	server.answer('messages.getHistory', () => ({
		...toHistory(post),
		users: [author],
	}));
	const {messages} = await client.getMessages(bigGroup, {limit: 1});
	const choices = client.getMentionUsers([], messages);
	t.like(choices[0], {id: '7001', username: 'Alex'});
	server.answer('messages.sendMessage', ({randomId, message}) =>
		wrap(
			{_: 'updateMessageID', id: 20, randomId},
			{
				_: 'updateNewChannelMessage',
				message: makeMessage(20, BIG_GROUP, {out: true, message}),
				pts: 1,
				ptsCount: 1,
			},
		),
	);
	await client.sendText(bigGroup, '@Alex', {
		...first,
		mentions: [{userId: '7001', offset: 0, length: 5}],
	});
	await until(() => getEvents('message').length === 1);
	const [asked] = server.getAsked('messages.sendMessage');
	t.like(asked!['entities'][0].userId, {
		_: 'inputUserFromMessage',
		userId: 7001,
		msgId: 9,
	});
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
		await client.sendText(bigGroup, 'Yes', {...first, replyTo: messages[0]}),
		`${bigGroup}/20`,
	);
	const [asked] = server.getAsked('messages.sendMessage');
	t.is(asked!['peer'].channelId, BIG_GROUP);
	t.is(asked!['replyTo'].replyToMsgId, 9);
	await until(() => getEvents('message').length === 1);
	t.is(getEvents('message')[0]?.repliedTo?.text, 'Text 9');
});

const getNumbers = (server: FakeServer) =>
	server.getAsked('messages.sendMessage').map(({randomId}) => String(randomId));

test('a text without an answer is sent again as the same one', async t => {
	const {client, server} = await openChats(t);
	server.answer('messages.sendMessage', noAnswer, takeText(server, 11));
	const error = await t.throwsAsync(client.sendText(alice, 'Hello', first));
	t.true(isUncertain(error));
	t.is(await client.sendText(alice, 'Hello', first), `${alice}/11`);
	// Written once more, it is another message that says the same
	server.answer('messages.sendMessage', takeText(server, 12));
	t.is(await client.sendText(alice, 'Hello', second), `${alice}/12`);
	t.deepEqual(getNumbers(server), ['111', '111', '222']);
});

test('a text answered too late is not told as refused', async t => {
	const {client, server} = await openChats(t);
	server.answer('messages.sendMessage', lateAnswer, takeText(server, 11));
	const error = await t.throwsAsync(client.sendText(alice, 'Hello', first));
	t.true(isUncertain(error));
	await client.sendText(alice, 'Hello', first);
	t.deepEqual(getNumbers(server), ['111', '111']);
});

test('a refusal says nothing of the time before, that had no answer', async t => {
	const {client, server} = await openChats(t);
	server.answer(
		'messages.sendMessage',
		noAnswer,
		() => refuse(403, 'CHAT_WRITE_FORBIDDEN'),
		() => refuse(403, 'CHAT_WRITE_FORBIDDEN'),
		takeText(server, 11),
	);
	for (let turn = 0; turn < 3; turn++) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const error = await t.throwsAsync(client.sendText(alice, 'Hello', first));
		t.true(isUncertain(error));
		t.regex(error!.message, /check the chat before trying again/);
	}

	// Without a connection nobody knows more than before
	server.goDown();
	const offline = await t.throwsAsync(client.sendText(alice, 'Hello', first));
	t.true(isUncertain(offline));
	server.goUp();
	await until(() => client.getStatus() === 'connected');

	t.is(await client.sendText(alice, 'Hello', first), `${alice}/11`);
	t.deepEqual(getNumbers(server), ['111', '111', '111', '111']);
});

test('which message it became can be told later, also without a connection', async t => {
	const {client, server, getEvents} = await openChats(t);
	server.answer('messages.sendMessage', noAnswer);
	await t.throwsAsync(client.sendText(alice, 'Hello', first));
	server.push(
		{_: 'updateMessageID', id: 11, randomId: Long.fromString('111')},
		{
			_: 'updateNewMessage',
			message: makeMessage(11, ALICE, {out: true, message: 'Hello'}),
			...server.count(),
		},
	);
	await until(() => getEvents('message').length === 1);
	server.goDown();
	t.is(await client.sendText(alice, 'Hello', first), `${alice}/11`);
	t.is(server.getAsked('messages.sendMessage').length, 1);
});

test('a message that looks the same is not taken for the one sent', async t => {
	const {client, server, getEvents} = await openChats(t);
	server.answer('messages.sendMessage', noAnswer, () =>
		refuse(500, 'RANDOM_ID_DUPLICATE'),
	);
	await t.throwsAsync(client.sendText(alice, 'test', first));
	// From the phone: a link that has the same word in it, and the same word
	const url = 'https://test.example';
	server.pushMessage(
		makeMessage(11, ALICE, {
			out: true,
			message: url,
			date: now(),
			entities: [{_: 'messageEntityUrl', offset: 0, length: url.length}],
		}),
	);
	server.pushMessage(
		makeMessage(12, ALICE, {out: true, message: 'test', date: now()}),
	);
	await until(() => getEvents('message').length === 2);
	const error = await t.throwsAsync(client.sendText(alice, 'test', first));
	t.true(isUncertain(error));
	t.regex(error!.message, /check the chat before trying again/);
	// Nothing is looked for: only Telegram can say which one it is
	t.is(server.getAsked('messages.getHistory').length, 0);
	t.deepEqual(getNumbers(server), ['111', '111']);
});

test('what was refused was not sent', async t => {
	const {client, server} = await openChats(t);
	server.answer('messages.sendMessage', () =>
		refuse(403, 'CHAT_WRITE_FORBIDDEN'),
	);
	const error = await t.throwsAsync(client.sendText(group, 'Hello', first));
	t.false(isUncertain(error));
	t.is(error?.message, 'This chat does not allow it');

	server.goDown();
	const offline = await t.throwsAsync(client.sendText(group, 'Hello', first));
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

test('full resolution is a JPEG file unless the photo must disappear', async t => {
	const {client, server} = await openChats(t);
	takeMedia(server);
	await client.sendMedia(alice, [{...photo('111'), quality: 'full'}], 'keep');
	await client.sendMedia(alice, [{...photo('112'), quality: 'full'}], 'once');
	const [kept, once] = server.getAsked('messages.sendMedia');
	t.like(kept!['media'], {
		_: 'inputMediaUploadedDocument',
		forceFile: true,
		mimeType: 'image/jpeg',
	});
	t.is(kept!['media'].attributes[0].fileName, 'photo.jpg');
	t.like(once!['media'], {
		_: 'inputMediaUploadedPhoto',
		ttlSeconds: 0x7f_ff_ff_ff,
	});
});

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

test('photos and videos stay uncertain until Telegram says which they are', async t => {
	const {client, server, getEvents} = await openChats(t);
	takeMedia(server);
	server.answer(
		'messages.sendMedia',
		noAnswer,
		() => refuse(403, 'CHAT_SEND_PHOTOS_FORBIDDEN'),
		() => refuse(500, 'RANDOM_ID_DUPLICATE'),
	);
	const send = async () => client.sendMedia(alice, [photo('111')], 'keep');
	const noAnswerYet = await t.throwsAsync(send());
	t.true(isUncertain(noAnswerYet));
	// Another photo, sent from the phone
	server.pushMessage(
		makeMessage(11, ALICE, {
			out: true,
			message: '',
			date: now(),
			media: {
				_: 'messageMediaPhoto',
				photo: {_: 'photoEmpty', id: Long.ONE},
			},
		}),
	);
	await until(() => getEvents('message').length === 1);
	const refused = await t.throwsAsync(send());
	t.true(isUncertain(refused));
	const error = await t.throwsAsync(send());
	t.true(isUncertain(error));
	t.regex(error!.message, /^The photo may have been sent: check the chat/);

	// A file that cannot even leave does not make the first time certain
	server.answer('upload.saveFilePart', () => refuse(400, 'FILE_PARTS_INVALID'));
	const notLeft = await t.throwsAsync(send());
	t.true(isUncertain(notLeft));
	t.is(server.getAsked('messages.sendMedia').length, 3);

	server.push({
		_: 'updateMessageID',
		id: 12,
		randomId: Long.fromString('111'),
	});
	await aMoment();
	t.deepEqual(await send(), [`${alice}/12`]);
	t.is(server.getAsked('messages.sendMedia').length, 3);
});

const failWith = (error: Error) => async () => {
	throw error;
};

const reset = Object.assign(new Error('read ECONNRESET'), {code: 'ECONNRESET'});

test('once it has left only a refusal says that it was not sent', async t => {
	const {client, server} = await openChats(t);
	takeMedia(server);
	const lost = [
		failWith(reset),
		failWith(new Error('Something nobody thought of')),
		() => refuse(400, 'MSG_WAIT_FAILED'),
		// Not something that Telegram would say
		() => refuse(400, 'Bad request, or perhaps not'),
	];
	const refused = [
		() => refuse(400, 'MESSAGE_TOO_LONG'),
		() => refuse(403, 'CHAT_WRITE_FORBIDDEN'),
		() => refuse(406, 'PAYMENT_UNSUPPORTED'),
		() => refuse(420, 'SLOWMODE_WAIT_60'),
	];
	for (const [answers, expected] of [
		[lost, true],
		[refused, false],
	] as const) {
		for (const answer of answers) {
			server.answer('messages.sendMessage', answer);
			server.answer('messages.sendMedia', answer);
			server.answer('messages.sendMultiMedia', answer);
			const first = server.asked.length * 10;
			const ids = [1, 2, 3, 4].map(number => String(first + number));
			const errors = [
				// eslint-disable-next-line no-await-in-loop -- one after the other
				await t.throwsAsync(
					client.sendText(alice, 'Hello', {sendingId: ids[0]!}),
				),
				// eslint-disable-next-line no-await-in-loop -- as above
				await t.throwsAsync(client.sendMedia(alice, [photo(ids[1]!)], 'keep')),
				// eslint-disable-next-line no-await-in-loop -- as above
				await t.throwsAsync(
					client.sendMedia(alice, [photo(ids[2]!), photo(ids[3]!)], 'keep'),
				),
			];
			t.deepEqual(
				errors.map(error => isUncertain(error)),
				[expected, expected, expected],
			);
		}
	}
});

test('what did not leave was not sent, whatever went wrong', async t => {
	const {client, server} = await openChats(t);
	takeMedia(server);
	server.answer('messages.uploadMedia', failWith(reset));
	const inAlbum = await t.throwsAsync(
		client.sendMedia(alice, [photo('111'), photo('222')], 'keep'),
	);
	t.false(isUncertain(inAlbum));
	server.answer('upload.saveFilePart', failWith(reset));
	const alone = await t.throwsAsync(
		client.sendMedia(alice, [photo('333')], 'keep'),
	);
	t.false(isUncertain(alone));
	t.is(server.getAsked('messages.sendMedia').length, 0);
	t.is(server.getAsked('messages.sendMultiMedia').length, 0);
});

test('what became of a message is not forgotten, however many come after', async t => {
	const {client, server} = await openChats(t);
	server.answer('messages.sendMessage', noAnswer);
	await t.throwsAsync(client.sendText(alice, 'One', {sendingId: '111'}));
	await t.throwsAsync(client.sendText(alice, 'Two', {sendingId: '222'}));
	const confirm = (id: number, randomId: string): tl.TypeUpdate => ({
		_: 'updateMessageID',
		id,
		randomId: Long.fromString(randomId),
	});
	server.push(
		confirm(11, '222'),
		...Array.from({length: 5100}, (_, index) =>
			confirm(20 + index, String(10_000 + index)),
		),
	);
	await aMoment();
	server.answer('messages.sendMessage', () =>
		refuse(403, 'CHAT_WRITE_FORBIDDEN'),
	);
	const error = await t.throwsAsync(
		client.sendText(alice, 'One', {sendingId: '111'}),
	);
	t.true(isUncertain(error));
	t.is(await client.sendText(alice, 'Two', {sendingId: '222'}), `${alice}/11`);
	t.is(server.getAsked('messages.sendMessage').length, 3);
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
	const id = await client.sendText(alice, 'Wrong chat', first);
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
