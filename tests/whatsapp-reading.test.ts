/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {WAMessageStatus, WAMessageStubType, proto} from 'baileys';
import {
	anna,
	annaHidden,
	bruno,
	group,
	inChat,
	makeMessage,
	makeSavedChat,
	me,
	openEngine,
	skipWaits,
	start,
	mineIn,
} from './_whatsapp.js';

const page = {limit: 20, isNextPage: false};
const {REVOKE} = WAMessageStubType;

type Opened = Awaited<ReturnType<typeof openEngine>>;

const isUnread = async (engine: Opened['engine'], chatId = anna) => {
	const {threads} = await engine.getThreads('chats', page);
	return threads.find(({id}) => id === chatId)?.unread;
};

const getReadIds = ({getSocket}: Opened) => getSocket().read.map(({id}) => id);

/** What the app would find the next time */
const getSavedChats = (saved: Opened['saved']) => {
	const last = saved.findLast(({chats}) => chats !== undefined);
	return JSON.parse(String(last?.chats)) as unknown[];
};

const takeBack = (
	{getSocket}: Opened,
	id: string,
	from: Record<string, unknown> = {},
) => {
	getSocket().emit('messages.update', [
		{
			key: {id, remoteJid: anna, fromMe: false, ...from},
			update: {message: null, messageStubType: REVOKE},
		},
	]);
};

/** A piece at a time: other tests make the long waits short */
const waitUntil = async (isOver: () => boolean) => {
	const end = Date.now() + 5000;
	while (!isOver() && Date.now() < end) {
		// eslint-disable-next-line no-await-in-loop -- until it happens
		await new Promise(resolve => {
			setTimeout(resolve, 50);
		});
	}
};

test('the phone is told until which message the chat was read, and no further', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket} = opened;
	receive(makeMessage({id: 'A'}, 'One', 1));
	getSocket().emit('chats.update', [{id: anna, unreadCount: -1}]);
	receive(makeMessage({id: 'B'}, 'Two', 2));
	await engine.markAsSeen(anna, inChat(anna, 'A'));
	t.deepEqual(getReadIds(opened), ['A']);
	t.like(getSocket().changes[0], {
		jid: anna,
		change: {
			markRead: true,
			lastMessages: [{key: {id: 'A'}, messageTimestamp: start + 1}],
		},
	});
	t.true(await isUnread(engine));
});

test('of those of the same second, only the ones that were seen are read', async t => {
	const opened = await openEngine();
	const {engine, receive} = opened;
	receive(makeMessage({id: 'A'}, 'One'), makeMessage({id: 'B'}, 'Two'));
	await engine.markAsSeen(anna, inChat(anna, 'A'));
	t.deepEqual(getReadIds(opened), ['A']);
	t.true(await isUnread(engine));
	await engine.markAsSeen(anna, inChat(anna, 'B'));
	t.deepEqual(getReadIds(opened), ['A', 'B']);
	t.false(await isUnread(engine));

	receive(makeMessage({id: 'C'}, 'Three'));
	t.true(await isUnread(engine));
	await engine.markAsSeen(anna, inChat(anna, 'C'));
	t.deepEqual(getReadIds(opened), ['A', 'B', 'C']);
});

test('who writes has not read what was there for this', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket} = opened;
	receive(makeMessage({id: 'A'}, 'One'));
	await engine.sendText(anna, 'Hi', {sendingId: '1'});
	receive(makeMessage({id: 'P', fromMe: true}, 'From the phone', 1));
	t.true(await isUnread(engine));
	await engine.markAsSeen(anna, inChat(anna, 'A'));
	t.deepEqual(getReadIds(opened), ['A']);
	t.false(await isUnread(engine));

	// Nor does it take the chat away from those to read
	getSocket().emit('chats.update', [{id: anna, unreadCount: -1}]);
	await engine.sendText(anna, 'Again', {sendingId: '2'});
	t.true(await isUnread(engine));
});

test('what was read is kept, without waiting for something else to happen', async t => {
	skipWaits(t);
	const {engine, receive, getSocket, saved} = await openEngine();
	const wait = async () =>
		new Promise(resolve => {
			setTimeout(resolve, 100);
		});
	const isKeptUnread = async () => {
		const chats = getSavedChats(saved);
		const again = await openEngine({chats, isOpen: false});
		return isUnread(again.engine);
	};

	receive(makeMessage({id: 'A'}, 'One'));
	await wait();
	t.true(await isKeptUnread());
	await engine.markAsSeen(anna, inChat(anna, 'A'));
	await wait();
	t.false(await isKeptUnread());

	await engine.markAsUnread(anna);
	await wait();
	t.true(await isKeptUnread());
	getSocket().emit('messages.update', [
		{
			key: {id: 'A', remoteJid: anna, fromMe: false},
			update: {status: WAMessageStatus.READ},
		},
	]);
	await wait();
	t.false(await isKeptUnread());
});

test('a message that is gone does not leave its chat to read', async t => {
	const opened = await openEngine();
	const {engine, receive, getLive, getSocket} = opened;
	receive(makeMessage({id: 'A'}, 'One', 1));
	await engine.markAsSeen(anna, inChat(anna, 'A'));
	t.false(await isUnread(engine));
	receive(makeMessage({id: 'B'}, 'Two', 2));
	t.true(await isUnread(engine));
	takeBack(opened, 'B');
	t.false(getLive('thread').at(-1)!.unread);
	const {threads} = await engine.getThreads('chats', page);
	t.like(threads[0], {unread: false, lastMessage: {id: inChat(anna, 'A')}});
	t.is(threads[0]!.lastActivity.getTime(), (start + 1) * 1000);

	// What is before the chat is asked from a message that is still there
	getSocket().onOlderAsked = id => {
		getSocket().emit('messaging-history.set', {
			chats: [],
			contacts: [],
			messages: [],
			syncType: proto.HistorySync.HistorySyncType.ON_DEMAND,
			peerDataRequestSessionId: id,
		});
	};

	await engine.getMessages(anna, {limit: 20});
	t.is(getSocket().olderAsked[0]!.key.id, 'A');
});

test('nor does one that disappeared on its own', async t => {
	skipWaits(t);
	const {engine, receive, getLive} = await openEngine();
	const contextInfo = {expiration: 1};
	receive(
		makeMessage(
			{id: 'A'},
			{extendedTextMessage: {text: 'Hi', contextInfo}},
			0,
			{
				messageTimestamp: Math.floor(Date.now() / 1000) + 1,
			},
		),
	);
	t.true(await isUnread(engine));
	await waitUntil(() => getLive('removal').length > 0);
	t.false(await isUnread(engine));
});

test('one taken back while the app was closed is not to read, and is not looked for', async t => {
	const chats = [
		makeSavedChat(anna, 'B', 2, {
			missed: [{id: 'B', time: (start + 2) * 1000}],
		}),
	];
	const opened = await openEngine({chats});
	const {engine, getSocket} = opened;
	// Someone else cannot say it
	takeBack(opened, 'B', {participant: bruno});
	takeBack(opened, 'B');
	const {threads} = await engine.getThreads('chats', page);
	t.like(threads[0], {id: anna, unread: false});
	t.deepEqual(getSocket().lastAsked, []);
});

test('one that disappeared while the app was closed is not to read', async t => {
	const first = await openEngine();
	first.receive(
		makeMessage(
			{id: 'A'},
			{extendedTextMessage: {text: 'Hi', contextInfo: {expiration: 1}}},
			0,
			{messageTimestamp: Math.floor(Date.now() / 1000) + 1},
		),
	);
	await first.engine.finish();
	const chats = getSavedChats(first.saved);
	const end = Date.now() + 2100;
	await waitUntil(() => Date.now() > end);
	const {engine, getSocket} = await openEngine({chats});
	t.false(await isUnread(engine));
	t.deepEqual(getSocket().lastAsked, []);
});

test('what the phone has read is read here too, also if it did not come yet', async t => {
	const chats = [makeSavedChat(anna, 'B', 2, {unread: [2, start * 1000]})];
	const {engine, getSocket} = await openEngine({chats, isOpen: false});
	t.true(await isUnread(engine));
	getSocket().emit('messages.update', [
		{
			key: {id: 'B', remoteJid: anna, fromMe: false},
			update: {status: WAMessageStatus.READ},
		},
	]);
	t.false(await isUnread(engine));
});

test('until the last one comes, seeing those before does not read it', async t => {
	const time = (start + 3) * 1000;
	const missed = [
		{id: 'B', time},
		{id: 'C', time},
	];
	const chats = [makeSavedChat(anna, 'C', 3, {missed})];
	const opened = await openEngine({chats});
	const {engine, getSocket} = opened;
	const give = (...messages: Array<ReturnType<typeof makeMessage>>) => {
		getSocket().emit('messaging-history.set', {
			chats: [],
			contacts: [],
			messages,
			syncType: proto.HistorySync.HistorySyncType.ON_DEMAND,
		});
	};

	give(makeMessage({id: 'B'}, 'Two', 3), makeMessage({id: 'A'}, 'One', 0));
	await engine.markAsSeen(anna, inChat(anna, 'B'));
	t.deepEqual(getReadIds(opened), ['B']);
	t.true(await isUnread(engine));
	give(makeMessage({id: 'C'}, 'Three', 3));
	t.true(await isUnread(engine));
	await engine.markAsSeen(anna, inChat(anna, 'C'));
	t.deepEqual(getReadIds(opened), ['B', 'C']);
	t.false(await isUnread(engine));
});

test('the chats of the phone come in pieces, with how many are to read', async t => {
	const opened = await openEngine({isNew: true});
	const {engine, getSocket} = opened;
	const give = (...ids: number[]) => {
		getSocket().emit('messaging-history.set', {
			chats: [{id: anna, unreadCount: 3}],
			contacts: [],
			messages: ids.map(id => makeMessage({id: `${id}`}, 'Hi', id)),
			syncType: proto.HistorySync.HistorySyncType.RECENT,
		});
	};

	give(5, 4);
	await engine.markAsSeen(anna, inChat(anna, '4'));
	give(5, 4, 3, 2);
	t.deepEqual(getReadIds(opened), ['4']);
	await engine.markAsSeen(anna, inChat(anna, '5'));
	t.deepEqual(getReadIds(opened), ['4', '5']);
	t.false(await isUnread(engine));

	const other = await openEngine({isNew: true});
	other.getSocket().emit('messaging-history.set', {
		chats: [{id: anna, unreadCount: 2}],
		contacts: [],
		messages: [3, 2, 1].map(id => makeMessage({id: `${id}`}, 'Hi', id)),
		syncType: proto.HistorySync.HistorySyncType.RECENT,
	});
	await other.engine.markAsSeen(anna, inChat(anna, '3'));
	t.deepEqual(getReadIds(other), ['2', '3']);
});

test('two chats that become one keep what is to read of both', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket} = opened;
	receive(
		makeMessage({id: 'A', remoteJid: annaHidden}, 'One', 1),
		makeMessage({id: 'B'}, 'Two', 2),
		makeMessage({id: 'C'}, 'Three', 3),
	);
	await engine.markAsSeen(anna, inChat(anna, 'C'));
	getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads.length, 1);
	t.true(threads[0]!.unread);
	await engine.markAsSeen(anna, inChat(anna, 'C'));
	t.deepEqual(getReadIds(opened), ['B', 'C', 'A']);
	t.false(await isUnread(engine, threads[0]!.id));
});

test('the last message seen by the others is told, also in the same second', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A', fromMe: true}, 'One'),
		makeMessage({id: 'B', fromMe: true}, 'Two'),
	);
	const see = (id: string) => {
		getSocket().emit('messages.update', [
			{
				key: {id, remoteJid: anna, fromMe: true},
				update: {status: WAMessageStatus.READ},
			},
		]);
	};

	const getSeen = async () => {
		const {threads} = await engine.getThreads('chats', page);
		const {seenId, seenAt} = threads[0]!;
		return [seenId, seenAt?.getTime()];
	};

	see('A');
	t.deepEqual(await getSeen(), [mineIn(anna, 'A'), start * 1000]);
	see('B');
	t.deepEqual(await getSeen(), [mineIn(anna, 'B'), start * 1000]);
	see('A');
	t.deepEqual(await getSeen(), [mineIn(anna, 'B'), start * 1000]);
});

test('in a group too, what is read elsewhere and what is taken back count', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket} = opened;
	const from = {remoteJid: group, participant: bruno};
	receive(
		makeMessage({id: 'A', ...from}, 'One', 1),
		makeMessage({id: 'B', ...from}, 'Two', 2),
	);
	getSocket().emit('message-receipt.update', [
		{
			key: {id: 'A', ...from, fromMe: false},
			receipt: {userJid: me, readTimestamp: start + 5},
		},
	]);
	t.true(await isUnread(engine, group));
	takeBack(opened, 'B', from);
	t.false(await isUnread(engine, group));
});

test('after opening again a message still expires without anything else coming', async t => {
	const time = Date.now();
	const expiresAt = time + 1000;
	const chats = [
		makeSavedChat(anna, 'LAST', 1, {
			missed: [{id: 'A', time, expiresAt}],
		}),
	];
	const {engine} = await openEngine({chats, isOpen: false});
	t.true(await isUnread(engine));
	await waitUntil(() => Date.now() > expiresAt + 1200);
	t.false(await isUnread(engine));
});
