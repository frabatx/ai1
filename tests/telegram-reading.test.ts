/* eslint-disable @typescript-eslint/no-unsafe-call */

import test, {type ExecutionContext} from 'ava';
import {Long, type tl} from '@mtcute/core';
import {readAll} from '../source/media/media-download.js';
import {
	alice,
	ALICE,
	bigGroup,
	BIG_GROUP,
	chats,
	type FakeServer,
	makeDialog,
	makeMessage,
	openWith,
	refuse,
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
