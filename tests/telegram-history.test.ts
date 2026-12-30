/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import type {tl} from '@mtcute/core';
import {
	alice,
	ALICE,
	bigGroup,
	BIG_GROUP,
	BOB,
	chats,
	group,
	GROUP,
	makeDialog,
	makeMessage,
	openWith,
	refuse,
	users,
} from './_telegram.js';

const toPage = (count: number, ...messages: tl.TypeMessage[]) => ({
	_: 'messages.messagesSlice',
	count,
	messages,
	topics: [],
	users,
	chats,
});

const openAlice = async (t: Parameters<typeof openWith>[0]) =>
	openWith(
		t,
		[makeDialog(ALICE, 10, {readOutboxMaxId: 8}), makeDialog(BIG_GROUP, 9)],
		[makeMessage(10, ALICE), makeMessage(9, BIG_GROUP)],
	);

test('messages come oldest first, and the older ones after', async t => {
	const {client, server} = await openAlice(t);
	server.answer(
		'messages.getHistory',
		() => toPage(5, makeMessage(10, ALICE), makeMessage(9, ALICE)),
		// Fewer than asked, and it is not the end
		() => toPage(5, makeMessage(7, ALICE)),
		() => toPage(5, makeMessage(6, ALICE)),
		() => toPage(5),
	);
	const latest = await client.getMessages(alice, {limit: 2});
	t.deepEqual(
		latest.messages.map(({id}) => id),
		[`${alice}/9`, `${alice}/10`],
	);
	t.is(latest.cursor, '9');

	const older = await client.getMessages(alice, {
		limit: 5,
		cursor: latest.cursor,
	});
	t.deepEqual(
		older.messages.map(({id}) => id),
		[`${alice}/6`, `${alice}/7`],
	);
	t.is(older.cursor, undefined);
	const asked = server.getAsked('messages.getHistory');
	t.deepEqual(
		asked.map(one => [one['offsetId'], one['limit']]),
		[
			[0, 2],
			[9, 5],
			[7, 4],
			[6, 3],
		],
	);
	t.true(asked.every(({peer}) => peer.userId === ALICE));
});

test('a short chat has nothing older', async t => {
	const {client, server} = await openAlice(t);
	server.answer('messages.getHistory', () => toPage(1, makeMessage(10, ALICE)));
	const {messages, cursor} = await client.getMessages(alice, {limit: 20});
	t.is(messages.length, 1);
	t.is(cursor, undefined);
	t.is(server.getAsked('messages.getHistory').length, 1);
});

test('opening a chat reads it, and tells nobody', async t => {
	const {client, server, getEvents} = await openAlice(t);
	server.answer('messages.getHistory', () =>
		toPage(2, makeMessage(8, ALICE, {out: true}), makeMessage(7, ALICE)),
	);
	const {messages} = await client.getMessages(alice, {limit: 20});
	t.deepEqual(
		server.asked
			.map(({_: kind}) => kind)
			.filter(kind => kind.includes('read') || kind.includes('mark')),
		[],
	);
	// Until when the other has read is known now
	const [thread] = getEvents('thread');
	t.is(thread?.id, alice);
	t.deepEqual(thread?.seenAt, messages.at(-1)?.timestamp);
});

test('a reply shows what it answers, also when it is older', async t => {
	const {client, server} = await openAlice(t);
	const replyTo = (id: number): tl.RawMessageReplyHeader => ({
		_: 'messageReplyHeader',
		replyToMsgId: id,
	});
	server.answer('messages.getHistory', () =>
		toPage(
			50,
			makeMessage(12, ALICE, {replyTo: replyTo(11)}),
			makeMessage(11, ALICE, {out: true, replyTo: replyTo(3)}),
			makeMessage(10, ALICE, {replyTo: replyTo(4)}),
		),
	);
	server.answer('messages.getMessages', () => ({
		_: 'messages.messages',
		messages: [
			makeMessage(3, ALICE, {message: 'Shall we go?'}),
			// It was in another chat: it must not end up in this one
			makeMessage(4, BOB, {message: 'Not for you'}),
		],
		topics: [],
		users,
		chats,
	}));
	const {messages} = await client.getMessages(alice, {limit: 3});
	t.deepEqual(
		messages.map(({repliedTo}) => [repliedTo?.username, repliedTo?.text]),
		[
			['Reply', 'to a message that is not loaded'],
			['Alice', 'Shall we go?'],
			['You', 'Text 11'],
		],
	);
	const asked = server.getAsked('messages.getMessages');
	t.is(asked.length, 1);
	t.deepEqual(
		asked[0]!['id'].map(({id}: {id: number}) => id),
		[3, 4],
	);
});

test('a chat opens also without what a reply answers', async t => {
	const {client, server} = await openAlice(t);
	server.answer('messages.getHistory', () =>
		toPage(
			50,
			makeMessage(12, ALICE, {
				replyTo: {_: 'messageReplyHeader', replyToMsgId: 3},
			}),
			makeMessage(11, ALICE),
		),
	);
	server.answer('messages.getMessages', () =>
		refuse(500, 'INTERNAL_SERVER_ERROR'),
	);
	const {messages, cursor} = await client.getMessages(alice, {limit: 2});
	t.deepEqual(
		messages.map(({id, repliedTo}) => [id, repliedTo?.text]),
		[
			[`${alice}/11`, undefined],
			[`${alice}/12`, 'to a message that is not loaded'],
		],
	);
	t.is(cursor, '11');

	// The next time it can be found
	server.answer('messages.getMessages', () => ({
		_: 'messages.messages',
		messages: [makeMessage(3, ALICE, {message: 'Shall we go?'})],
		topics: [],
		users,
		chats,
	}));
	const again = await client.getMessages(alice, {limit: 2});
	t.is(again.messages.at(-1)?.repliedTo?.text, 'Shall we go?');
});

test('one message, only if it is still in that chat', async t => {
	const {client, server} = await openAlice(t);
	server.answer('messages.getMessages', () => ({
		_: 'messages.messages',
		messages: [makeMessage(3, BOB)],
		topics: [],
		users,
		chats,
	}));
	server.answer('channels.getMessages', () =>
		toPage(1, makeMessage(3, BIG_GROUP)),
	);
	t.is(await client.getMessage(alice, `${alice}/3`), undefined);
	const message = await client.getMessage(bigGroup, `${bigGroup}/3`);
	t.is(message?.id, `${bigGroup}/3`);
	t.is(
		server.getAsked('channels.getMessages')[0]!['channel'].channelId,
		BIG_GROUP,
	);
});

test('what cannot be loaded says why in plain words', async t => {
	const {client, server} = await openAlice(t);
	const tryWith = async (code: number, text: string) => {
		server.answer('messages.getHistory', () => refuse(code, text));
		const error = await t.throwsAsync(client.getMessages(alice, {limit: 5}));
		return error?.message;
	};

	t.is(await tryWith(400, 'CHANNEL_PRIVATE'), 'You are no longer in this chat');
	t.is(
		await tryWith(400, 'STRANGE_2001_ERROR'),
		'Telegram refused it (STRANGE_N_ERROR)',
	);
	t.is(
		await tryWith(420, 'FLOOD_WAIT_300'),
		'Telegram asks to wait 5 minutes before trying again',
	);
	// Until then it is not asked again
	const before = server.asked.length;
	await t.throwsAsync(client.getMessages(alice, {limit: 5}), {
		message: 'Telegram asks to wait 5 minutes before trying again',
	});
	t.is(server.asked.length, before);
	t.true(client.getReport().at(-1)?.isWarning);
});

test('a message of a small group has its writer', async t => {
	const {client, server} = await openWith(
		t,
		[makeDialog(GROUP, 3)],
		[makeMessage(3, GROUP)],
	);
	server.answer('messages.getHistory', () =>
		toPage(
			2,
			makeMessage(3, GROUP),
			makeMessage(2, GROUP, {fromId: {_: 'peerUser', userId: BOB}}),
		),
	);
	const {messages} = await client.getMessages(group, {limit: 5});
	t.deepEqual(
		messages.map(({username, threadId}) => [username, threadId]),
		[
			['Bob Example', group],
			['Alice', group],
		],
	);
});
