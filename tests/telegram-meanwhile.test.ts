/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import test, {type ExecutionContext} from 'ava';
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
	FakeServer,
	group,
	GROUP,
	makeDialog,
	makeDialogs,
	makeMessage,
	open,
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

/** Two answers that come in the opposite order to the questions */
const answerReversed = (
	server: FakeServer,
	kind: string,
	{older, newer}: {older: unknown; newer: unknown},
) => {
	let giveOlder!: () => void;
	const isNewerGiven = new Promise<void>(resolve => {
		giveOlder = resolve;
	});
	server.answer(
		kind,
		async () => {
			await isNewerGiven;
			return older;
		},
		() => newer,
	);
	return giveOlder;
};

const pushLike = (server: FakeServer, msgId: number) => {
	server.push({
		_: 'updateMessageReactions',
		peer: toPeer(ALICE),
		msgId,
		reactions: like,
	});
};

test('of two answers for the same message the one asked last counts', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 10)],
		[makeMessage(10, ALICE)],
	);
	const giveOlder = answerReversed(server, 'messages.getHistory', {
		older: toPage(
			makeMessage(10, ALICE, {message: 'Before'}),
			makeMessage(9, ALICE),
		),
		newer: toPage(makeMessage(10, ALICE, {message: 'After'})),
	});
	const older = client.getMessages(alice, {limit: 2});
	await until(() => server.getAsked('messages.getHistory').length === 1);
	const newer = await client.getMessages(alice, {limit: 2});
	t.is(getText(newer.messages[0]), 'After');
	// What happens in between does not make the older one good again
	pushLike(server, 10);
	await until(() => getEvents('change').length === 1);
	giveOlder();
	const {messages} = await older;
	t.deepEqual(
		messages.map(message => getText(message)),
		['Text 9', 'After'],
	);
	t.is(messages[1]?.reactions?.length, 1);
	pushLike(server, 10);
	await until(() => getEvents('change').length === 2);
	t.is(getText(getEvents('change')[1]), 'After');
});

test('what happens live does not make a newer answer old', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 10)],
		[makeMessage(10, ALICE, {message: 'Before'})],
	);
	// Nobody told that the text had changed
	const late = answerLate(
		server,
		'messages.getHistory',
		toPage(makeMessage(10, ALICE, {message: 'After'})),
	);
	const loading = client.getMessages(alice, {limit: 1});
	await late.isAsked();
	pushLike(server, 10);
	await until(() => getEvents('change').length === 1);
	late.arrive();
	const {messages} = await loading;
	t.is(getText(messages[0]), 'After');
	t.is(messages[0]?.reactions?.length, 1);
});

test('a message that is no longer there does not come back with an older answer', async t => {
	const {client, server} = await openWith(
		t,
		[makeDialog(ALICE, 10)],
		[makeMessage(10, ALICE)],
	);
	const late = answerLate(
		server,
		'messages.getHistory',
		toPage(makeMessage(10, ALICE), makeMessage(9, ALICE)),
	);
	const loading = client.getMessages(alice, {limit: 2});
	await late.isAsked();
	server.answer('messages.getMessages', () =>
		toPage({_: 'messageEmpty', id: 9}),
	);
	t.is(await client.getMessage(alice, `${alice}/9`), undefined);
	late.arrive();
	const {messages} = await loading;
	t.deepEqual(
		messages.map(({id}) => id),
		[`${alice}/10`],
	);
});

test('a chat does not end at an older message when the whole page is taken back', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 10, {readInboxMaxId: 5, unreadCount: 3})],
		[makeMessage(10, ALICE), makeMessage(5, ALICE)],
	);
	const late = answerLate(server, 'messages.getHistory', {
		...toPage(makeMessage(10, ALICE)),
		_: 'messages.messagesSlice',
		count: 8,
	});
	const loading = client.getMessages(alice, {limit: 1});
	await late.isAsked();
	server.push({_: 'updateDeleteMessages', messages: [10], ...server.count()});
	await until(() => getEvents('removal').length > 0);
	late.arrive();
	const page = await loading;
	t.deepEqual(page.messages, []);
	server.answer('messages.readHistory', () => ({
		_: 'messages.affectedMessages',
		...server.count(),
	}));
	await client.markAsSeen(alice, `${alice}/5`);
	const current = await client.openPerson(alice);
	t.true(current.unread);
});

test('a page cannot restore an old last message missing from both the page and the list', async t => {
	const {client, server} = await openWith(
		t,
		[makeDialog(ALICE, 10)],
		[makeMessage(10, ALICE)],
	);
	const last = makeMessage(9, ALICE);
	server.answer('messages.getDialogs', () =>
		makeDialogs([makeDialog(ALICE, 9)], [last]),
	);
	await client.getThreads('main', {limit: 20});
	server.answer('messages.getHistory', () => toPage(last));
	await client.getMessages(alice, {limit: 10});
	const current = await client.openPerson(alice);
	t.is(current.lastMessage?.id, `${alice}/9`);
});

test('a removal found by asking for the message also clears its preview', async t => {
	const {client, server} = await openWith(
		t,
		[makeDialog(ALICE, 10, {readInboxMaxId: 9, unreadCount: 1})],
		[makeMessage(10, ALICE), makeMessage(9, ALICE)],
	);
	server.answer('messages.getMessages', () =>
		toPage({_: 'messageEmpty', id: 10}),
	);
	t.is(await client.getMessage(alice, `${alice}/10`), undefined);
	const current = await client.openPerson(alice);
	t.is(current.lastMessage?.id, `${alice}/9`);
	t.false(current.unread);
});

test('of two lists the one asked last counts', async t => {
	const messages = [
		makeMessage(10, ALICE),
		makeMessage(9, ALICE, {out: true}),
		makeMessage(8, ALICE, {out: true}),
	];
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 10, {readInboxMaxId: 7, unreadCount: 1})],
		messages,
	);
	server.asked.length = 0;
	const giveOlder = answerReversed(server, 'messages.getDialogs', {
		older: makeDialogs(
			[
				makeDialog(ALICE, 10, {
					readInboxMaxId: 7,
					unreadCount: 1,
					readOutboxMaxId: 8,
				}),
			],
			messages,
		),
		newer: {
			...makeDialogs([makeDialog(ALICE, 10, {readOutboxMaxId: 9})], messages),
			users: [{...(users[1] as tl.RawUser), firstName: 'Alicia'}],
		},
	});
	const older = client.getThreads('main', {limit: 20});
	await until(() => server.getAsked('messages.getDialogs').length === 1);
	await client.getThreads('main', {limit: 20});
	giveOlder();
	const {threads} = await older;
	t.like(threads[0], {
		title: 'Alicia',
		unread: false,
		seenId: `${alice}/9`,
	});

	// Neither does an earlier reading, that is told only now
	server.push(
		{
			_: 'updateReadHistoryOutbox',
			peer: toPeer(ALICE),
			maxId: 8,
			...server.count(),
		},
		{
			_: 'updateReadHistoryInbox',
			peer: toPeer(ALICE),
			maxId: 7,
			stillUnreadCount: 1,
			...server.count(),
		},
	);
	await aMoment();
	t.false(getEvents('seen').some(({messageId}) => messageId === `${alice}/8`));
	t.like(await client.openPerson(alice), {
		unread: false,
		seenId: `${alice}/9`,
	});
});

test('a new name stays, also when an answer still has the old one', async t => {
	const dialogs = [makeDialog(ALICE, 10)];
	const messages = [makeMessage(10, ALICE)];
	const {client, server, getEvents} = await openWith(t, dialogs, messages);
	server.asked.length = 0;
	const late = answerLate(
		server,
		'messages.getDialogs',
		makeDialogs(dialogs, messages),
	);
	const loading = client.getThreads('main', {limit: 20});
	await late.isAsked();
	server.push({
		_: 'updateUserName',
		userId: ALICE,
		firstName: 'Alicia',
		lastName: '',
		usernames: [],
	});
	await until(() => getEvents('thread').at(-1)?.title === 'Alicia');
	late.arrive();
	const {threads} = await loading;
	t.is(threads[0]?.title, 'Alicia');
});

test('of two answers about the folders the one asked last counts', async t => {
	const {client, server, getEvents} = await openWith(t, [], []);
	const getNames = () => client.folders.map(({label}) => label);
	const toFilter = (id: number, text: string): tl.RawDialogFilter => ({
		_: 'dialogFilter',
		id,
		title: {_: 'textWithEntities', text, entities: []},
		pinnedPeers: [],
		includePeers: [],
		excludePeers: [],
		groups: true,
	});
	const toAnswer = (...filters: tl.RawDialogFilter[]) => ({
		_: 'messages.dialogFilters',
		filters,
	});
	server.asked.length = 0;
	const giveOlder = answerReversed(server, 'messages.getDialogFilters', {
		older: toAnswer(toFilter(2, 'Old')),
		newer: toAnswer(toFilter(2, 'Family')),
	});
	server.push({_: 'updateDialogFilters'});
	await until(() => server.getAsked('messages.getDialogFilters').length === 1);
	server.push({_: 'updateDialogFilters'});
	await until(() => getNames().includes('Family'));
	giveOlder();
	await aMoment();
	t.true(getNames().includes('Family'));
	t.is(getEvents('folders').length, 1);

	// One that is made meanwhile stays too
	const late = answerLate(
		server,
		'messages.getDialogFilters',
		toAnswer(toFilter(2, 'Family')),
	);
	server.push({_: 'updateDialogFilters'});
	await until(() => server.getAsked('messages.getDialogFilters').length === 3);
	server.push({
		_: 'updateDialogFilter',
		id: 3,
		filter: toFilter(3, 'Work'),
	});
	await until(() => getNames().includes('Work'));
	late.arrive();
	await aMoment();
	t.true(getNames().includes('Work'));
});

test('a kind of chats made silent stays so, also if an answer does not know it', async t => {
	const server = new FakeServer();
	const late = answerLate(server, 'account.getNotifySettings', {
		_: 'peerNotifySettings',
	});
	server.answer('messages.getDialogs', () =>
		makeDialogs([makeDialog(GROUP, 3)], [makeMessage(3, GROUP)]),
	);
	const {client, getEvents} = await open(t, server, 50);
	await late.isAsked();
	await client.getThreads('main', {limit: 5});
	server.push({
		_: 'updateNotifySettings',
		peer: {_: 'notifyChats'},
		notifySettings: {_: 'peerNotifySettings', muteUntil: 2_147_483_647},
	});
	await until(() => getEvents('thread').at(-1)?.muted === true);
	late.arrive();
	await aMoment();
	const {muted} = await client.openPerson(group);
	t.true(muted);
});

/** A list asked for before some messages of Alice are taken back */
const listAroundRemoval = async (
	t: ExecutionContext,
	{
		known,
		listed,
		removed,
	}: {
		readonly known: tl.RawDialog;
		readonly listed: tl.RawDialog;
		readonly removed: number;
	},
) => {
	const app = await openWith(
		t,
		[known],
		[makeMessage(known.topMessage, ALICE)],
	);
	const {client, server, getEvents} = app;
	const remove = async (number: number) => {
		const before = getEvents('removal').length;
		server.push({
			_: 'updateDeleteMessages',
			messages: [number],
			...server.count(),
		});
		await until(() => getEvents('removal').length > before);
	};

	server.asked.length = 0;
	const late = answerLate(
		server,
		'messages.getDialogs',
		makeDialogs([listed], [makeMessage(listed.topMessage, ALICE)]),
	);
	return {
		...app,
		remove,
		async list() {
			const loading = client.getThreads('main', {limit: 20});
			await late.isAsked();
			await remove(removed);
			late.arrive();
			const {threads} = await loading;
			return threads[0]!;
		},
	};
};

test('a list written before a removal does not bring back what was to read', async t => {
	const {client, server, getEvents, list, remove} = await listAroundRemoval(t, {
		known: makeDialog(ALICE, 10),
		listed: makeDialog(ALICE, 12, {readInboxMaxId: 10, unreadCount: 2}),
		removed: 11,
	});
	server.pushMessage(makeMessage(11, ALICE));
	server.pushMessage(makeMessage(12, ALICE));
	await until(() => getEvents('message').length === 2);
	const {unread} = await list();
	t.true(unread);
	await remove(12);
	const thread = await client.openPerson(alice);
	t.false(thread.unread);
});

test('a list written after a removal has already the right count', async t => {
	const {client, list, remove} = await listAroundRemoval(t, {
		known: makeDialog(ALICE, 13, {readInboxMaxId: 10, unreadCount: 3}),
		listed: makeDialog(ALICE, 12, {readInboxMaxId: 10, unreadCount: 2}),
		removed: 13,
	});
	const {unread} = await list();
	t.true(unread);
	await remove(12);
	// The first of the three was never seen here, and it is still there
	const thread = await client.openPerson(alice);
	t.true(thread.unread);
});

test('a list written after a new message keeps it to read', async t => {
	const {client, server, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 10, {readInboxMaxId: 8, unreadCount: 2})],
		[makeMessage(10, ALICE)],
	);
	server.asked.length = 0;
	const late = answerLate(
		server,
		'messages.getDialogs',
		makeDialogs(
			[makeDialog(ALICE, 11, {readInboxMaxId: 10, unreadCount: 1})],
			[makeMessage(11, ALICE)],
		),
	);
	const loading = client.getThreads('main', {limit: 20});
	await late.isAsked();
	server.push({
		_: 'updateReadHistoryInbox',
		peer: toPeer(ALICE),
		maxId: 10,
		stillUnreadCount: 0,
		...server.count(),
	});
	server.pushMessage(makeMessage(11, ALICE));
	await until(() => getEvents('message').length === 1);
	late.arrive();
	const {threads} = await loading;
	t.true(threads[0]?.unread);
});

test('a chat seen for the first time does not start from what was taken back', async t => {
	const {client, server} = await openWith(t, [], []);
	server.asked.length = 0;
	const late = answerLate(
		server,
		'messages.getDialogs',
		makeDialogs(
			[
				makeDialog(ALICE, 10, {readInboxMaxId: 9, unreadCount: 1}),
				makeDialog(BOB, 20, {readInboxMaxId: 17, unreadCount: 3}),
			],
			[makeMessage(10, ALICE), makeMessage(20, BOB)],
		),
	);
	const loading = client.getThreads('main', {limit: 20});
	await late.isAsked();
	server.push({
		_: 'updateDeleteMessages',
		messages: [10, 20],
		...server.count(),
	});
	await aMoment();
	late.arrive();
	const {threads} = await loading;
	const get = (id: string) => threads.find(thread => thread.id === id);
	t.like(get(alice), {unread: false, lastMessage: undefined});
	// Two others are still there
	t.like(get(bob), {unread: true, lastMessage: undefined});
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
