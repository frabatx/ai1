/* eslint-disable @typescript-eslint/no-unsafe-call */

import test, {type ExecutionContext} from 'ava';
import {Long, type tl} from '@mtcute/core';
import type {Message} from '../source/chat/types.js';
import {readAll} from '../source/media/media-download.js';
import {
	aMoment,
	alice,
	ALICE,
	bigGroup,
	BIG_GROUP,
	channel,
	CHANNEL,
	chats,
	type FakeServer,
	group,
	GROUP,
	makeDialog,
	makeMessage,
	openWith,
	refuse,
	toPeer,
	until,
	users,
} from './_telegram.js';

const openUnread = async (t: ExecutionContext) => {
	const app = await openWith(
		t,
		[
			makeDialog(ALICE, 10, {readInboxMaxId: 7, unreadCount: 3}),
			makeDialog(BIG_GROUP, 9, {unreadMark: true}),
		],
		[makeMessage(10, ALICE), makeMessage(9, BIG_GROUP)],
	);
	const {server} = app;
	const affect = () => ({
		_: 'messages.affectedMessages',
		...server.count(),
	});
	server.answer('messages.readHistory', affect);
	server.answer('messages.readMessageContents', affect);
	server.answer('channels.readHistory', () => true);
	server.answer('channels.readMessageContents', () => true);
	server.answer('messages.markDialogUnread', () => true);
	return app;
};

const isUnread = async (
	client: Awaited<ReturnType<typeof openUnread>>['client'],
	id: string,
) => {
	const {unread} = await client.openPerson(id);
	return unread;
};

test('a chat is read only until where it is asked, and once', async t => {
	const {client, server} = await openUnread(t);
	await client.markAsSeen(alice, `${alice}/9`);
	const [asked] = server.getAsked('messages.readHistory');
	t.is(asked!['peer'].userId, ALICE);
	t.is(asked!['maxId'], 9);
	t.true(await isUnread(client, alice));

	await client.markAsSeen(alice, `${alice}/10`);
	t.false(await isUnread(client, alice));
	const before = server.asked.length;
	await client.markAsSeen(alice, `${alice}/10`);
	t.is(server.asked.length, before);
});

test('reading a chat takes away the mark put by hand', async t => {
	const {client, server} = await openUnread(t);
	await client.markAsSeen(bigGroup, `${bigGroup}/9`);
	const [read] = server.getAsked('channels.readHistory');
	t.is(read!['channel'].channelId, BIG_GROUP);
	const [mark] = server.getAsked('messages.markDialogUnread');
	t.false(mark!['unread']);
	t.is(mark!['peer'].peer.channelId, BIG_GROUP);
	t.false(await isUnread(client, bigGroup));

	await client.markAsUnread(bigGroup);
	t.true(server.getAsked('messages.markDialogUnread')[1]!['unread']);
	const thread = await client.openPerson(bigGroup);
	t.true(thread.unread);
	t.true(thread.isMarkedUnread);
});

test('a chat that could not be read stays to read', async t => {
	const {client, server} = await openUnread(t);
	server.answer('messages.readHistory', () => refuse(400, 'PEER_ID_INVALID'));
	await t.throwsAsync(client.markAsSeen(alice, `${alice}/10`));
	t.true(await isUnread(client, alice));
});

/** What Telegram says of a text sent to Alice */
const takeText = (server: FakeServer, id: number) => {
	server.answer('messages.sendMessage', () => ({
		_: 'updateShortSentMessage',
		out: true,
		id,
		date: 1_760_000_000 + id * 60,
		...server.count(),
	}));
};

test('answering quickly does not take the place of reading', async t => {
	const {client, server, getEvents} = await openUnread(t);
	await client.markAsSeen(alice, `${alice}/10`);
	server.pushMessage(makeMessage(11, ALICE));
	await until(() => getEvents('message').length === 1);
	takeText(server, 12);
	await client.sendText(alice, 'Yes', {sendingId: '1'});
	await until(() => getEvents('message').length === 2);
	t.true(await isUnread(client, alice));

	await client.markAsSeen(alice, `${alice}/11`);
	t.deepEqual(
		server.getAsked('messages.readHistory').map(({maxId}) => maxId as number),
		[10, 11],
	);
	t.false(await isUnread(client, alice));

	// Nothing else is to read: there is nothing to tell
	const before = server.asked.length;
	await client.markAsSeen(alice, `${alice}/12`);
	t.is(server.asked.length, before);
	server.pushMessage(makeMessage(13, ALICE));
	await until(() => getEvents('message').length === 3);
	t.true(await isUnread(client, alice));
});

test('answering leaves the mark put by hand', async t => {
	const {client, server, getEvents} = await openUnread(t);
	await client.markAsSeen(alice, `${alice}/10`);
	await client.markAsUnread(alice);
	takeText(server, 11);
	await client.sendText(alice, 'Yes', {sendingId: '1'});
	await until(() => getEvents('message').length === 1);
	const thread = await client.openPerson(alice);
	t.true(thread.isMarkedUnread);

	await client.markAsSeen(alice, `${alice}/11`);
	t.deepEqual(
		server
			.getAsked('messages.markDialogUnread')
			.map(({unread}) => unread as boolean),
		[true, false],
	);
	t.false(await isUnread(client, alice));
});

const photoMedia: tl.RawMessageMediaPhoto = {
	_: 'messageMediaPhoto',
	photo: {
		_: 'photo',
		id: Long.fromNumber(77),
		accessHash: Long.ONE,
		fileReference: new Uint8Array([1]),
		date: 0,
		sizes: [{_: 'photoSize', type: 'x', w: 80, h: 60, size: 5}],
		dcId: 2,
	},
};

/** A photo of Alice, with where to find it */
const receivePhoto = async (
	{server, getEvents}: Awaited<ReturnType<typeof openUnread>>,
	media: tl.RawMessageMediaPhoto = photoMedia,
) => {
	const raw = makeMessage(11, ALICE, {message: '', media});
	server.pushMessage(raw);
	await until(() => getEvents('message').length === 1);
	const message = getEvents('message')[0]!;
	if (message.itemType !== 'media' && message.itemType !== 'view_once') {
		throw new Error('This is not a photo');
	}

	return {raw, message, file: message.media!.photos.at(-1)!};
};

test('who sent it knows that it was opened only when told', async t => {
	const app = await openUnread(t);
	const {client, server} = app;
	const {file, message} = await receivePhoto(app, {
		...photoMedia,
		ttlSeconds: 0x7f_ff_ff_ff,
	});
	server.answer('upload.getFile', () => givePiece([1, 2, 3, 4, 5]));
	await readAll(client.download(file));
	t.is(server.getAsked('messages.readMessageContents').length, 0);

	await client.markAsOpened(alice, message.id, false);
	const [asked] = server.getAsked('messages.readMessageContents');
	t.deepEqual(asked!['id'], [11]);
});

test('what was opened stays so, and is not told again', async t => {
	const app = await openUnread(t);
	const {client, server, getEvents} = app;
	const once = {...photoMedia, ttlSeconds: 0x7f_ff_ff_ff};
	const {raw, message} = await receivePhoto(app, once);
	await client.markAsOpened(alice, message.id, false);
	// Telegram can take a while to know it
	answerAgain(server, raw);
	const again = await client.getMessage(alice, message.id);
	t.like(again, {itemType: 'view_once', openCount: 1, isOver: true});
	await t.throwsAsync(client.markAsOpened(alice, message.id, false), {
		message: 'Already opened.',
	});
	t.is(server.getAsked('messages.readMessageContents').length, 1);

	// Opened on the phone while here someone was being asked
	const other = makeMessage(12, ALICE, {message: '', media: once});
	server.pushMessage(other);
	await until(() => getEvents('message').length === 2);
	server.push({
		_: 'updateReadMessagesContents',
		messages: [12],
		...server.count(),
	});
	await until(() => getEvents('change').length === 1);
	await t.throwsAsync(client.markAsOpened(alice, `${alice}/12`, false), {
		message: 'Already opened.',
	});
	t.is(server.getAsked('messages.readMessageContents').length, 1);
});

const voice: tl.RawMessageMediaDocument = {
	_: 'messageMediaDocument',
	voice: true,
	document: {
		_: 'document',
		id: Long.fromNumber(78),
		accessHash: Long.ONE,
		fileReference: new Uint8Array([1]),
		date: 0,
		dcId: 2,
		mimeType: 'audio/ogg',
		size: 5,
		attributes: [{_: 'documentAttributeAudio', voice: true, duration: 3}],
	},
};

test('a voice message is to hear until someone listens to it', async t => {
	const {client, server, getEvents} = await openUnread(t);
	const more = {message: '', media: voice, mediaUnread: true};
	server.pushMessage(makeMessage(11, ALICE, more));
	server.pushMessage(makeMessage(12, ALICE, {...more, mediaUnread: false}));
	// Alice has not heard it: that is not something to do here
	server.pushMessage(makeMessage(13, ALICE, {...more, out: true}));
	server.pushMessage(makeMessage(14, GROUP, more));
	await until(() => getEvents('message').length === 4);
	const isUnheard = (message?: Message) =>
		message?.itemType === 'voice' && 'isUnheard' in message;
	t.deepEqual(
		getEvents('message').map(message => isUnheard(message)),
		[true, false, false, true],
	);
	t.is(server.getAsked('messages.readMessageContents').length, 0);

	// From the phone
	server.push({
		_: 'updateReadMessagesContents',
		messages: [11, 12, 13],
		...server.count(),
	});
	await until(() => getEvents('change').length > 0);
	await aMoment();
	t.deepEqual(
		getEvents('change').map(({id}) => id),
		[`${alice}/11`],
	);
	t.false(isUnheard(getEvents('change')[0]));

	// From here
	await client.markAsOpened(group, `${group}/14`, false);
	const asked = server.getAsked('messages.readMessageContents');
	t.deepEqual(
		asked.map(({id}) => id as number[]),
		[[14]],
	);
	// Nothing that changes later can bring it back
	server.push({
		_: 'updateMessageReactions',
		peer: toPeer(GROUP),
		msgId: 14,
		reactions: {_: 'messageReactions', results: []},
	});
	await until(() => getEvents('change').length === 2);
	t.false(isUnheard(getEvents('change')[1]));
});

test('a voice message that was heard stays so', async t => {
	const {client, server, getEvents} = await openUnread(t);
	const raw = makeMessage(11, ALICE, {
		message: '',
		media: voice,
		mediaUnread: true,
	});
	server.pushMessage(raw);
	await until(() => getEvents('message').length === 1);
	await client.markAsOpened(alice, `${alice}/11`, false);
	answerAgain(server, raw);
	const again = await client.getMessage(alice, `${alice}/11`);
	t.is(again?.itemType, 'voice');
	t.false('isUnheard' in again!);
	await client.markAsOpened(alice, `${alice}/11`, false);
	t.is(server.getAsked('messages.readMessageContents').length, 1);
});

test('in a big group too a voice heard on the phone is heard here', async t => {
	const {server, getEvents} = await openWith(
		t,
		[makeDialog(BIG_GROUP, 9, {pts: 50}), makeDialog(CHANNEL, 5, {pts: 50})],
		[makeMessage(9, BIG_GROUP), makeMessage(5, CHANNEL)],
	);
	const more = {message: '', media: voice, mediaUnread: true};
	for (const [index, id] of [BIG_GROUP, CHANNEL].entries()) {
		server.push({
			_: 'updateNewChannelMessage',
			message: makeMessage(10 + index, id, more),
			pts: 51,
			ptsCount: 1,
		});
	}

	await until(() => getEvents('message').length === 2);
	t.like(
		getEvents('message').find(({threadId}) => threadId === bigGroup),
		{isUnheard: true},
	);
	// Who writes in a channel cannot see who has heard
	t.like(
		getEvents('message').find(({threadId}) => threadId === channel),
		{itemType: 'voice', isUnheard: undefined},
	);
	server.push({
		_: 'updateChannelReadMessagesContents',
		channelId: BIG_GROUP,
		messages: [10],
	});
	await until(() => getEvents('change').length === 1);
	t.is(getEvents('change')[0]?.id, `${bigGroup}/10`);
	t.false('isUnheard' in getEvents('change')[0]!);
});

const givePiece = (bytes: number[]) => ({
	_: 'upload.file',
	type: {_: 'storage.fileJpeg'},
	mtime: 0,
	bytes: new Uint8Array(bytes),
});

const answerAgain = (server: FakeServer, ...messages: tl.TypeMessage[]) => {
	server.answer('messages.getMessages', () => ({
		_: 'messages.messages',
		messages,
		topics: [],
		users,
		chats,
	}));
};

test('a file whose permission is over is asked for again, once', async t => {
	const app = await openUnread(t);
	const {client, server} = app;
	const {raw, file} = await receivePhoto(app);
	answerAgain(server, {
		...raw,
		media: {
			...photoMedia,
			photo: {
				...(photoMedia.photo as tl.RawPhoto),
				fileReference: new Uint8Array([9]),
			},
		},
	});
	server.answer('upload.getFile', ({location}) =>
		location.fileReference[0] === 9
			? givePiece([1, 2, 3, 4, 5])
			: refuse(400, 'FILE_REFERENCE_EXPIRED'),
	);
	t.deepEqual([...(await readAll(client.download(file)))], [1, 2, 3, 4, 5]);

	server.answer('upload.getFile', () => refuse(400, 'FILE_REFERENCE_EXPIRED'));
	const before = server.getAsked('messages.getMessages').length;
	await t.throwsAsync(readAll(client.download(file)));
	t.is(server.getAsked('messages.getMessages').length, before + 1);
});

test('a file of a message taken back is no longer there', async t => {
	const app = await openUnread(t);
	const {client, server} = app;
	const {file} = await receivePhoto(app);
	answerAgain(server, {_: 'messageEmpty', id: 11});
	server.answer('upload.getFile', () => refuse(400, 'FILE_REFERENCE_EXPIRED'));
	await t.throwsAsync(readAll(client.download(file)), {
		message: 'It is no longer there',
	});
});
