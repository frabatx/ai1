/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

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

const openGroup = async (
	t: ExecutionContext,
	dialog: Partial<tl.RawDialog>,
	last: tl.RawMessage,
) => {
	const app = await openWith(
		t,
		[makeDialog(GROUP, last.id, dialog)],
		[last, makeMessage(5, GROUP)],
	);
	app.server.answer('messages.readHistory', () => ({
		_: 'messages.affectedMessages',
		...app.server.count(),
	}));
	return app;
};

const loadGroup = async (
	{client, server}: Awaited<ReturnType<typeof openGroup>>,
	...numbers: number[]
) => {
	server.answer('messages.getHistory', () => ({
		_: 'messages.messagesSlice',
		count: 1000,
		messages: numbers.map(number => makeMessage(number, GROUP)),
		topics: [],
		users,
		chats,
	}));
	await client.getMessages(group, {limit: numbers.length});
};

test('what is not loaded here stays to read, until the end is read', async t => {
	const {client} = await openGroup(
		t,
		{readInboxMaxId: 5, unreadCount: 3},
		makeMessage(10, GROUP, {out: true}),
	);
	// Three others wrote between these two, and nobody has seen them here
	await client.markAsSeen(group, `${group}/6`);
	t.true(await isUnread(client, group));
	await client.markAsSeen(group, `${group}/10`);
	t.false(await isUnread(client, group));
});

test('reading what is before a message taken back is not reading it all', async t => {
	const app = await openGroup(
		t,
		{readInboxMaxId: 5, unreadCount: 3},
		makeMessage(10, GROUP),
	);
	const {client, server, getEvents} = app;
	server.push({
		_: 'updateDeleteMessages',
		messages: [10],
		...server.count(),
	});
	await until(() => getEvents('removal').length === 1);
	t.is(getEvents('thread').at(-1)?.lastMessage?.id, `${group}/5`);
	await client.markAsSeen(group, `${group}/5`);
	t.true(await isUnread(client, group));

	// Now they are here, and the last one is known again
	await loadGroup(app, 8, 7, 5);
	await client.markAsSeen(group, `${group}/7`);
	t.true(await isUnread(client, group));
	await client.markAsSeen(group, `${group}/8`);
	t.false(await isUnread(client, group));
});

test('a busy group is read when its last message is, also after a removal', async t => {
	const app = await openGroup(
		t,
		{readInboxMaxId: 5, unreadCount: 80},
		makeMessage(100, GROUP),
	);
	const {client, server, getEvents} = app;
	server.push({
		_: 'updateDeleteMessages',
		messages: [100],
		...server.count(),
	});
	await until(() => getEvents('removal').length === 1);
	await loadGroup(app, 90, 89, 88);
	await client.markAsSeen(group, `${group}/90`);
	t.false(await isUnread(client, group));
});

test('when the last message is taken back the chat ends with the one before', async t => {
	const app = await openGroup(
		t,
		{readInboxMaxId: 5, unreadCount: 80},
		makeMessage(100, GROUP),
	);
	const {client, server, getEvents} = app;
	await loadGroup(app, 100, 99, 98);
	server.push({
		_: 'updateDeleteMessages',
		messages: [100],
		...server.count(),
	});
	await until(() => getEvents('removal').length === 1);
	await client.markAsSeen(group, `${group}/98`);
	t.true(await isUnread(client, group));
	await client.markAsSeen(group, `${group}/99`);
	t.false(await isUnread(client, group));
});

test('who wrote what is not known here can be the user', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(BIG_GROUP, 9, {readInboxMaxId: 5, unreadCount: 1, pts: 50})],
		[makeMessage(9, BIG_GROUP, {out: true})],
	);
	server.push({
		_: 'updateDeleteChannelMessages',
		channelId: BIG_GROUP,
		messages: [7],
		pts: 51,
		ptsCount: 1,
	});
	await until(() => getEvents('removal').length === 1);
	t.true(await isUnread(client, bigGroup));
});

/** What Telegram says when the chat with Alice is read on another device */
const readOnPhone = (
	maxId: number,
	pts: number,
): tl.RawUpdateReadHistoryInbox => ({
	_: 'updateReadHistoryInbox',
	peer: toPeer(ALICE),
	maxId,
	stillUnreadCount: 0,
	pts,
	ptsCount: 0,
});

test('a late reading on the phone leaves unread messages not loaded here', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 10, {readInboxMaxId: 7, unreadCount: 2})],
		[makeMessage(10, ALICE, {out: true})],
	);
	// Reading up to 8 came before the message at 9. Only our answer is here.
	server.push({...readOnPhone(8, 0), ...server.count()});
	await until(() => getEvents('thread').length > 0);
	t.true(await isUnread(client, alice));
	server.push({...readOnPhone(9, 0), ...server.count()});
	await until(() => getEvents('thread').length > 1);
	t.false(await isUnread(client, alice));
});

test('what came after a reading on the phone is still to read', async t => {
	const {client, server, getEvents} = await openUnread(t);
	const {pts} = server.count();
	server.answer('updates.getDifference', () => ({
		_: 'updates.difference',
		// Telegram gives the messages first, also when they came later
		newMessages: [makeMessage(11, ALICE)],
		newEncryptedMessages: [],
		otherUpdates: [readOnPhone(10, pts)],
		users,
		chats,
		state: {_: 'updates.state', pts, qts: 0, date: 1, seq: 0, unreadCount: 1},
	}));
	server.goDown();
	await until(() => client.getStatus() === 'connecting');
	server.goUp();
	await until(() => getEvents('thread').length > 0);
	t.is(getEvents('message').length, 1);
	t.true(await isUnread(client, alice));

	server.push(readOnPhone(11, pts));
	await until(() => getEvents('thread').at(-1)?.unread === false);
	t.false(await isUnread(client, alice));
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
	// Another answer can give the same photo without saying that it disappears
	answerAgain(server, {...raw, media: photoMedia});
	t.like(await client.getMessage(alice, message.id), {
		itemType: 'view_once',
		isOver: true,
		media: undefined,
	});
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
