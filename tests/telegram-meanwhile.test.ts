/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {Long, type tl} from '@mtcute/core';
import type {Message} from '../source/chat/types.js';
import {
	aMoment,
	alice,
	ALICE,
	bigGroup,
	BIG_GROUP,
	bob,
	BOB,
	chats,
	type FakeServer,
	group,
	GROUP,
	makeDialog,
	makeDialogs,
	makeMessage,
	openWith,
	SELF,
	toPeer,
	until,
	users,
} from './_telegram.js';

const {Journal} = await import('../source/connectors/telegram/journal.js');

/** An answer written before something happens, that comes after it */
const answerLate = (server: FakeServer, kind: string, answer: unknown) => {
	let arrive!: () => void;
	const hasArrived = new Promise<void>(resolve => {
		arrive = resolve;
	});
	server.answer(kind, async () => {
		await hasArrived;
		return answer;
	});
	return {
		arrive,
		isAsked: async () => until(() => server.getAsked(kind).length > 0),
	};
};

const toPage = (...messages: tl.TypeMessage[]) => ({
	_: 'messages.messages' as const,
	messages,
	topics: [],
	users,
	chats,
});

const photoOnce: tl.RawMessageMediaPhoto = {
	_: 'messageMediaPhoto',
	ttlSeconds: 0x7f_ff_ff_ff,
	photo: {
		_: 'photo',
		id: Long.fromNumber(77),
		accessHash: Long.ONE,
		fileReference: new Uint8Array([1]),
		date: 0,
		sizes: [{_: 'photoSize', type: 'x', w: 80, h: 60, size: 100}],
		dcId: 2,
	},
};

const like: tl.RawMessageReactions = {
	_: 'messageReactions',
	results: [
		{
			_: 'reactionCount',
			reaction: {_: 'reactionEmoji', emoticon: '👍'},
			count: 1,
			chosenOrder: 0,
		},
	],
};

const getText = (message?: Message) =>
	message?.itemType === 'text' ? message.text : undefined;

test('a page that comes late does not undo what happened meanwhile', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 10)],
		[makeMessage(10, ALICE)],
	);
	const late = answerLate(
		server,
		'messages.getHistory',
		toPage(
			makeMessage(10, ALICE),
			makeMessage(9, ALICE, {message: 'Befor'}),
			makeMessage(8, ALICE),
			makeMessage(7, ALICE),
			makeMessage(6, ALICE, {message: '', media: photoOnce}),
		),
	);
	const loading = client.getMessages(alice, {limit: 5});
	await late.isAsked();
	// Only the last one was known here
	server.push(
		{
			_: 'updateEditMessage',
			message: makeMessage(9, ALICE, {message: 'Before', editDate: 1}),
			...server.count(),
		},
		{_: 'updateDeleteMessages', messages: [8, 10], ...server.count()},
		{
			_: 'updateMessageReactions',
			peer: toPeer(ALICE),
			msgId: 7,
			reactions: like,
		},
		{_: 'updateReadMessagesContents', messages: [6], ...server.count()},
	);
	await until(() => getEvents('removal').length === 1);
	await aMoment();
	late.arrive();
	const {messages} = await loading;
	t.deepEqual(
		messages.map(({id}) => id),
		[`${alice}/6`, `${alice}/7`, `${alice}/9`],
	);
	const [photo, liked, edited] = messages;
	t.like(photo, {itemType: 'view_once', isOver: true, media: undefined});
	t.deepEqual(liked?.reactions, [{emoji: '👍', senderId: String(SELF)}]);
	t.is(getText(edited), 'Before');

	// The same is what stays here, and what comes next starts from it
	server.push({
		_: 'updateMessageReactions',
		peer: toPeer(ALICE),
		msgId: 9,
		reactions: like,
	});
	await until(() => getEvents('change').at(-1)?.reactions?.length === 1);
	t.is(getText(getEvents('change').at(-1)), 'Before');
});

test('the same number in a big group is not touched by the other chats', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(BIG_GROUP, 10, {pts: 50}), makeDialog(ALICE, 9)],
		[makeMessage(10, BIG_GROUP), makeMessage(9, ALICE)],
	);
	const late = answerLate(
		server,
		'messages.getHistory',
		toPage(
			makeMessage(10, BIG_GROUP),
			makeMessage(9, BIG_GROUP),
			makeMessage(8, BIG_GROUP),
		),
	);
	const loading = client.getMessages(bigGroup, {limit: 3});
	await late.isAsked();
	server.push(
		{_: 'updateDeleteMessages', messages: [9], ...server.count()},
		{
			_: 'updateDeleteChannelMessages',
			channelId: BIG_GROUP,
			messages: [8],
			pts: 51,
			ptsCount: 1,
		},
	);
	await until(() => getEvents('removal').length === 2);
	late.arrive();
	const {messages} = await loading;
	t.deepEqual(
		messages.map(({id}) => id),
		[`${bigGroup}/9`, `${bigGroup}/10`],
	);
});

test('a message taken back while it is asked for is not there', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 10)],
		[makeMessage(10, ALICE)],
	);
	const late = answerLate(
		server,
		'messages.getMessages',
		toPage(makeMessage(10, ALICE)),
	);
	const loading = client.getMessage(alice, `${alice}/10`);
	await late.isAsked();
	server.push({
		_: 'updateDeleteMessages',
		messages: [10],
		...server.count(),
	});
	await until(() => getEvents('removal').length === 1);
	late.arrive();
	t.is(await loading, undefined);
});

test('a list that comes late does not undo what happened meanwhile', async t => {
	const dialogs = [
		makeDialog(BOB, 20, {readInboxMaxId: 19, unreadCount: 1}),
		makeDialog(ALICE, 10),
		makeDialog(GROUP, 9, {readInboxMaxId: 7, unreadCount: 2}),
	];
	const messages = [
		makeMessage(20, BOB),
		makeMessage(10, ALICE),
		makeMessage(9, GROUP),
	];
	const {client, server, getEvents} = await openWith(t, dialogs, messages);
	server.asked.length = 0;
	const late = answerLate(
		server,
		'messages.getDialogs',
		makeDialogs(dialogs, messages),
	);
	const loading = client.getThreads('main', {limit: 20});
	await late.isAsked();
	server.pushMessage(makeMessage(21, ALICE, {message: 'New'}));
	server.push(
		{
			_: 'updateReadHistoryInbox',
			peer: toPeer(GROUP),
			maxId: 9,
			stillUnreadCount: 0,
			...server.count(),
		},
		{_: 'updateDeleteMessages', messages: [20], ...server.count()},
	);
	await until(() => getEvents('removal').length === 1);
	late.arrive();
	const {threads} = await loading;
	const get = (id: string) => threads.find(thread => thread.id === id);
	t.is(get(alice)?.lastMessage?.id, `${alice}/21`);
	t.true(get(alice)?.unread);
	t.false(get(group)?.unread);
	t.is(get(bob)?.lastMessage, undefined);
	t.false(get(bob)?.unread);
});

test('what happened long ago is not kept', t => {
	let now = 0;
	const journal = new Journal<number>(() => now);
	journal.note('a', number => number + 1);
	now = 1000;
	journal.note('b', () => undefined);
	t.is(journal.replay('a', 0, 1), 2);
	t.is(journal.replay('a', 500, 1), 1);
	t.is(journal.replay('b', 500, 1), undefined);
	now = 60 * 60_000;
	journal.note('b', number => number * 3);
	t.is(journal.replay('a', 0, 1), 1);
	t.is(journal.replay('b', 0, 1), 3);
});
