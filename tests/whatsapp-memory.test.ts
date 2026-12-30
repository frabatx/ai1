/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {proto, WAMessageStatus, type WAMessage} from 'baileys';
import {ChatStore} from '../source/connectors/whatsapp/worker/chat-store.js';
import {People} from '../source/connectors/whatsapp/worker/people.js';
import {
	anna,
	inChat,
	makeMessage,
	mineIn,
	openEngine,
	toBytes,
} from './_whatsapp.js';

const {ON_DEMAND} = proto.HistorySync.HistorySyncType;
const page = {limit: 20, isNextPage: false};

const getNumber = (index: number) => `${15_550_200_000 + index}@s.whatsapp.net`;

const makeMany = (count: number, remoteJid: string, seconds = 0) =>
	Array.from({length: count}, (_, index) =>
		makeMessage({id: `M${index}`, remoteJid}, 'Hi', seconds + index),
	);

type Opened = Awaited<ReturnType<typeof openEngine>>;

const give = ({getSocket}: Opened, messages: WAMessage[], id?: string) => {
	getSocket().emit('messaging-history.set', {
		chats: [],
		contacts: [],
		messages: messages.toReversed(),
		syncType: ON_DEMAND,
		peerDataRequestSessionId: id,
	});
};

const openStore = () => {
	const people = new People({onMerge() {}, onChange() {}});
	const nothing = () => undefined;
	return new ChatStore(people, nothing, nothing);
};

const countAll = (store: ChatStore) =>
	store.list('chats').reduce((sum, {messages}) => sum + messages.length, 0);

test('what is in memory does not grow for as long as the app is open', t => {
	const store = openStore();
	for (let round = 0; round < 30; round++) {
		store.addMessages(makeMany(500, getNumber(round), round * 1000), 'history');
		t.true(countAll(store) <= 5000);
	}

	// Each still has the last ones, to show at once
	for (const {messages} of store.list('chats')) t.true(messages.length >= 50);

	// Also with more chats than that, and in a single one
	const wide = openStore();
	for (let index = 0; index < 600; index++) {
		wide.addMessages(makeMany(20, getNumber(index)), 'live');
	}

	t.true(countAll(wide) <= 5000);
	t.true(wide.list('chats').every(({messages}) => messages.length > 0));
	t.is(wide.list('chats').length, 600);

	const deep = openStore();
	for (let round = 0; round < 6; round++) {
		const many = makeMany(1000, anna, round * 1000).map((message, index) => ({
			...message,
			key: {...message.key, id: `${round}-${index}`},
		}));
		deep.addMessages(many, 'live');
	}

	t.true(countAll(deep) <= 5000);
});

test('it does not grow with the chats either, and none of them is lost', t => {
	const store = openStore();
	const all = Array.from({length: 5001}, (_, index) =>
		makeMessage({id: 'A', remoteJid: getNumber(index)}, 'Hi', index),
	);
	store.addMessages(all, 'live');
	t.true(countAll(store) <= 5000);
	const chats = store.list('chats');
	t.is(chats.length, 5001);
	// The latest ones are still there, and all are still to read
	t.is(chats[0]!.messages.length, 1);
	t.true(chats.every(chat => store.toThread(chat).unread));
});

test('the last message of a chat that was let go is asked again, each time', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket} = opened;
	const makeAll = (count: number, id: string, seconds: number) =>
		Array.from({length: count}, (_, index) =>
			makeMessage({id, remoteJid: getNumber(index)}, 'Hi', seconds + index),
		);
	receive(makeMessage({id: 'OLD'}, 'The first one', 0));
	getSocket().onLastAsked = keys => {
		const isAsked = keys.some(({id}) => id === 'OLD');
		if (!isAsked) return;
		getSocket().emit('messages.upsert', {
			messages: [makeMessage({id: 'OLD'}, 'The first one', 0)],
			type: 'notify',
			requestId: 'last',
		});
	};

	const getLast = async () => {
		const {threads} = await engine.getThreads('chats', {
			...page,
			limit: 6000,
		});
		return threads.find(({id}) => id === anna)!.lastMessage;
	};

	for (const round of [1, 2]) {
		receive(...makeAll(5001, `NEW${round}`, round * 10));
		// eslint-disable-next-line no-await-in-loop -- one after the other
		t.like(await getLast(), {text: 'The first one'});
		t.is(
			getSocket()
				.lastAsked.flat()
				.filter(id => id === 'OLD').length,
			round,
		);
	}
});

test('what was let go comes again from the phone, as it was', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket} = opened;
	const once = {
		viewOnceMessage: {message: {imageMessage: {mediaKey: toBytes('k')}}},
	};
	const mine = [
		...makeMany(58, anna).slice(0, 56),
		makeMessage({id: 'ONCE'}, once, 56),
		...makeMany(150, anna).slice(57),
	];
	give(opened, mine.slice(0, 1));
	receive(...mine.slice(1));
	await engine.markAsOpened(anna, inChat(anna, 'ONCE'));
	await engine.markAsSeen(anna, inChat(anna, 'M59'));
	const readBefore = getSocket().read.length;

	// Others come, and the user looks at them
	for (let index = 0; index < 11; index++) {
		give(opened, makeMany(500, getNumber(index), 1000));
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await engine.getMessages(getNumber(index), {limit: 1});
	}

	const {threads} = await engine.getThreads('chats', {...page, limit: 50});
	t.true(threads.find(({id}) => id === anna)!.unread);
	getSocket().onOlderAsked = (id, _key, time) => {
		const older = mine.filter(
			({messageTimestamp}) => Number(messageTimestamp) * 1000 < time,
		);
		give(opened, older.slice(-50), id);
	};

	const {messages} = await engine.getMessages(anna, {limit: 150});
	t.true(getSocket().olderAsked.length > 0);
	t.is(messages.length, 150);
	t.is(new Set(messages.map(({id}) => id)).size, 150);
	t.like(
		messages.find(({id}) => id === inChat(anna, 'ONCE')),
		{isOver: true, media: undefined},
	);
	// Those already read are not told again, and the others are
	await engine.markAsSeen(anna, inChat(anna, 'M149'));
	t.is(getSocket().read.length - readBefore, 90);
	const after = await engine.getThreads('chats', {...page, limit: 50});
	t.false(after.threads.find(({id}) => id === anna)!.unread);
});

test('the chat in use goes back as far as the user wants', async t => {
	const opened = await openEngine();
	const {engine, getSocket} = opened;
	const all = makeMany(5400, anna);
	give(opened, all.slice(-100));
	getSocket().onOlderAsked = (id, _key, time) => {
		const older = all.filter(
			({messageTimestamp}) => Number(messageTimestamp) * 1000 < time,
		);
		give(opened, older.slice(-600), id);
	};

	const {messages} = await engine.getMessages(anna, {limit: 5400});
	t.is(messages.length, 5400);
});

test('who had gone back a lot goes on from there, also if it was let go', async t => {
	const opened = await openEngine();
	const {engine, getSocket} = opened;
	const all = makeMany(1500, anna);
	give(opened, all.slice(-1));
	const setPhone = (count: number) => {
		getSocket().onOlderAsked = (id, _key, time) => {
			const older = all.filter(
				({messageTimestamp}) => Number(messageTimestamp) * 1000 < time,
			);
			give(opened, older.slice(-count), id);
		};
	};

	setPhone(500);
	const first = await engine.getMessages(anna, {limit: 900});
	t.is(first.messages[0]!.id, inChat(anna, 'M600'));
	for (let index = 0; index < 10; index++) {
		give(opened, makeMany(500, getNumber(index), 5000));
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await engine.getMessages(getNumber(index), {limit: 1});
	}

	setPhone(50);
	let {cursor} = first;
	let found: string[] = [];
	for (let turn = 0; turn < 5 && found.length === 0; turn++) {
		// eslint-disable-next-line no-await-in-loop -- as the user goes back
		const next = await engine.getMessages(anna, {limit: 20, cursor});
		found = next.messages.map(({id}) => id);
		cursor = next.cursor;
		t.truthy(cursor);
	}

	t.is(found.at(-1), inChat(anna, 'M599'));
});

test('many messages of the same chat are read quickly', t => {
	const store = openStore();
	const many = makeMany(20_000, anna);
	const before = performance.now();
	store.addMessages(many.toReversed(), 'history');
	t.true(performance.now() - before < 5000);
});

test('who read a message is remembered without keeping the whole message', t => {
	const store = openStore();
	const messages = Array.from({length: 5001}, (_, index) =>
		makeMessage(
			{id: 'A', remoteJid: getNumber(index), fromMe: true},
			'Hi',
			index,
			{status: WAMessageStatus.READ},
		),
	);
	store.addMessages(messages, 'history');
	const oldest = store.list('chats').at(-1)!;
	t.is(oldest.messages.length, 0);
	t.is(store.toThread(oldest).seenId, mineIn(oldest.id, 'A'));
	t.false('raw' in oldest.seen!);
});
