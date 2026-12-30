/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {proto, WAMessageStubType, type WAMessage} from 'baileys';
import {
	anna,
	bruno,
	inChat,
	makeMessage,
	makeSavedChat,
	skipWaits,
	openEngine,
	settle,
	start,
} from './_whatsapp.js';

const {ON_DEMAND} = proto.HistorySync.HistorySyncType;
const {EndOfHistoryTransferType: End} = proto.Conversation;

/** A phone with some messages in a chat, the newest one last */
async function openWithPhone(count: number, seconds = 0) {
	const messages = Array.from({length: count}, (_, index) =>
		makeMessage({id: `M${index}`}, `Text ${index}`, seconds + index),
	);
	const last = messages.at(-1)!;
	const opened = await openEngine({
		chats: [makeSavedChat(anna, String(last.key.id), seconds + count - 1)],
	});
	const socket = opened.getSocket();
	const answer = (
		id: string,
		older: WAMessage[],
		end = End.COMPLETE_ON_DEMAND_SYNC_BUT_MORE_MSG_REMAIN_ON_PRIMARY,
	) => {
		socket.emit('messaging-history.set', {
			chats: [{id: anna, endOfHistoryTransferType: end}],
			contacts: [],
			// The newest first
			messages: older.toReversed(),
			syncType: ON_DEMAND,
			peerDataRequestSessionId: id,
		});
	};

	socket.onLastAsked = keys => {
		const found = messages.filter(({key}) =>
			keys.some(({id}) => id === key.id),
		);
		if (found.length > 0) {
			socket.emit('messages.upsert', {
				messages: found,
				type: 'notify',
				requestId: 'last',
			});
		}
	};

	socket.onOlderAsked = (id, _key, time) => {
		const older = messages.filter(
			({messageTimestamp}) => Number(messageTimestamp) * 1000 < time,
		);
		answer(id, older.slice(-50));
	};

	return {...opened, socket, messages, answer};
}

/** As WhatsApp calls them */
const getIds = (messages: ReadonlyArray<{id: string}>) =>
	messages.map(({id}) => id.split('/').at(-1));

test.serial('the list asks once for the last message of each chat', async t => {
	const {engine, socket, getLive} = await openWithPhone(3);
	const page = {limit: 20, isNextPage: false};
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads[0]!.lastMessage?.id, inChat(anna, 'M2'));
	await engine.getThreads('chats', page);
	t.deepEqual(socket.lastAsked, [['M2']]);
	// It is not news: it was there before
	t.is(getLive('message').length, 0);
	t.is(socket.olderAsked.length, 0);
});

test.serial('no message is skipped going back, whatever its id is', async t => {
	const {engine, socket, receive} = await openWithPhone(1, -100);
	socket.onOlderAsked = undefined;
	// The phone of who writes chooses the id, and all in the same second
	const ids = ['A/1', 'A/2', 'A/3', 'A/4'];
	receive(...ids.map(id => makeMessage({id}, id)));
	const first = await engine.getMessages(anna, {limit: 2});
	const getShown = (messages: ReadonlyArray<{id: string}>) =>
		messages.map(({id}) => id.slice(anna.length + 1));
	t.deepEqual(getShown(first.messages), ['A/3', 'A/4']);
	const second = await engine.getMessages(anna, {
		limit: 2,
		cursor: first.cursor,
	});
	t.deepEqual(getShown(second.messages), ['A/1', 'A/2']);

	// The first of a page is taken back before the next one is asked
	socket.emit('messages.update', [
		{
			key: {id: 'A/3', remoteJid: anna, fromMe: false},
			update: {message: null, messageStubType: WAMessageStubType.REVOKE},
		},
	]);
	const again = await engine.getMessages(anna, {
		limit: 3,
		cursor: first.cursor,
	});
	t.true(['A/1', 'A/2'].every(id => getShown(again.messages).includes(id)));
});

test.serial('a chat asks the phone only for what is missing', async t => {
	const {engine, socket, messages} = await openWithPhone(120);
	const first = await engine.getMessages(anna, {limit: 20});
	t.deepEqual(
		getIds(first.messages),
		messages.slice(-20).map(({key}) => key.id!),
	);
	t.is(socket.olderAsked.length, 1);
	t.is(socket.olderAsked[0]!.time, (start + 119) * 1000);

	// These are already here
	const second = await engine.getMessages(anna, {
		limit: 20,
		cursor: first.cursor,
	});
	t.is(socket.olderAsked.length, 1);
	t.is(second.messages.at(-1)!.id, inChat(anna, 'M99'));

	const all = await engine.getMessages(anna, {limit: 500});
	t.is(all.messages.length, 120);
	t.is(all.cursor, undefined);
	t.is(new Set(getIds(all.messages)).size, 120);
	const asked = socket.olderAsked.length;
	await engine.getMessages(anna, {limit: 500});
	t.is(socket.olderAsked.length, asked);
});

test.serial(
	'messages that came while the app was closed go after the old ones',
	async t => {
		const {engine, receive} = await openWithPhone(5);
		receive(makeMessage({id: 'NEW'}, 'While you were away', 100));
		const {messages} = await engine.getMessages(anna, {limit: 6});
		t.deepEqual(getIds(messages), ['M0', 'M1', 'M2', 'M3', 'M4', 'NEW']);
	},
);

test.serial('the phone says that there is nothing before', async t => {
	const {engine, socket, answer, messages} = await openWithPhone(3);
	socket.onOlderAsked = id => {
		answer(
			id,
			messages.slice(0, 2),
			End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
		);
	};

	const {cursor, messages: shown} = await engine.getMessages(anna, {limit: 50});
	t.is(shown.length, 3);
	t.is(cursor, undefined);
	t.is(socket.olderAsked.length, 1);
});

test.serial(
	'a page goes on also if the process started again meanwhile',
	async t => {
		const before = await openWithPhone(60);
		const {cursor} = await before.engine.getMessages(anna, {limit: 10});

		const after = await openWithPhone(60);
		const {messages} = await after.engine.getMessages(anna, {
			limit: 10,
			cursor,
		});
		t.deepEqual(
			getIds(messages),
			Array.from({length: 10}, (_, index) => `M${40 + index}`),
		);
	},
);

test.serial(
	'without the phone it says so, and what comes late is told',
	async t => {
		skipWaits(t);
		const {engine, socket, getLive, answer, messages} = await openWithPhone(4);
		let requestId = '';
		socket.onLastAsked = undefined;
		socket.onOlderAsked = id => {
			requestId = id;
		};

		await t.throwsAsync(engine.getMessages(anna, {limit: 20}), {
			message: 'phone-silent',
		});
		// The list goes on without
		const {threads} = await engine.getThreads('chats', {
			limit: 20,
			isNextPage: false,
		});
		t.is(threads[0]!.lastMessage, undefined);

		answer(requestId, messages.slice(0, 3));
		t.deepEqual(getLive('incomplete'), [anna]);
		t.is(getLive('message').length, 0);
	},
);

test.serial('without the phone, what is here is shown anyway', async t => {
	skipWaits(t);
	const {engine, socket, receive} = await openWithPhone(4);
	socket.onOlderAsked = undefined;
	receive(makeMessage({id: 'NEW'}, 'Hi', 50));
	const page = await engine.getMessages(anna, {limit: 20});
	t.deepEqual(getIds(page.messages), ['NEW']);
	t.truthy(page.cursor);
	await t.throwsAsync(
		engine.getMessages(anna, {limit: 20, cursor: page.cursor}),
		{message: 'phone-silent'},
	);
});

test.serial('a question that does not leave ends too', async t => {
	skipWaits(t);
	const {engine, socket} = await openWithPhone(4);
	const never = async () => new Promise<never>(() => {});
	socket.fetchMessageHistory = never;
	socket.sendPeerDataOperationMessage = never;
	const {threads} = await engine.getThreads('chats', {
		limit: 20,
		isNextPage: false,
	});
	t.is(threads.length, 1);
	await t.throwsAsync(engine.getMessages(anna, {limit: 20}), {
		message: 'not-told',
	});
});

test.serial('a slow phone does not hold a page for long', async t => {
	const {engine, socket, answer, receive} = await openWithPhone(4);
	receive(makeMessage({id: 'NEW'}, 'Hi', 50));
	const {now} = Date;
	t.teardown(() => {
		Date.now = now;
	});
	let late = 0;
	Date.now = () => now() + late;
	let count = 0;
	socket.onOlderAsked = id => {
		// One at a time, and each after a while
		late += 9000;
		count++;
		answer(id, [makeMessage({id: `OLD${count}`}, 'Older', -count)]);
	};

	const page = await engine.getMessages(anna, {limit: 20});
	t.deepEqual(getIds(page.messages), ['OLD2', 'OLD1', 'NEW']);
	t.truthy(page.cursor);
});

test.serial('without a connection nothing is asked for', async t => {
	const {engine, getSocket} = await openEngine({
		chats: [makeSavedChat(anna, 'A')],
		isOpen: false,
	});
	const {threads} = await engine.getThreads('chats', {
		limit: 20,
		isNextPage: false,
	});
	t.is(threads.length, 1);
	await t.throwsAsync(engine.getMessages(anna, {limit: 20}), {
		message: 'not-connected',
	});
	t.deepEqual(getSocket().calls, ['connect']);
});

test.serial(
	'messages that are not shown do not stop the older ones',
	async t => {
		const {engine, socket, answer} = await openWithPhone(1);
		let count = 0;
		socket.onOlderAsked = (id, key) => {
			count++;
			// The first answer has only things that change others
			if (count === 1) {
				answer(id, [
					makeMessage({id: 'HIDDEN'}, {reactionMessage: {text: '👍'}}, -10),
				]);
			} else if (key.id === 'HIDDEN') {
				answer(id, [makeMessage({id: 'OLD'}, 'Older', -20)]);
			} else {
				answer(id, []);
			}
		};

		const {messages, cursor} = await engine.getMessages(anna, {limit: 5});
		t.deepEqual(getIds(messages), ['OLD', 'M0']);
		t.is(cursor, undefined);
		t.is(count, 3);
	},
);

test.serial('a chat deleted on the phone meanwhile goes away', async t => {
	const {engine, connect, getSocket} = await openEngine({
		chats: [makeSavedChat(anna, 'A', 1), makeSavedChat(bruno, 'B', 2)],
		isOpen: false,
	});
	const socket = getSocket();
	socket.resyncAppState = async () => {
		socket.emit('chats.delete', [anna]);
	};

	socket.onLastAsked = () => {
		socket.emit('messages.upsert', {
			messages: [makeMessage({id: 'B', remoteJid: bruno}, 'Hi', 2)],
			type: 'notify',
			requestId: 'last',
		});
	};

	await connect();
	await settle();
	const {threads} = await engine.getThreads('chats', {
		limit: 20,
		isNextPage: false,
	});
	t.deepEqual(getIds(threads), [bruno]);
});

test.serial(
	'two authors using one id do not end the history early',
	async t => {
		const {engine, receive, socket, answer} = await openWithPhone(1, -100);
		receive(makeMessage({id: 'SAME', fromMe: true}, 'Mine', 3));
		socket.onOlderAsked = (id, key) => {
			if (key.fromMe) answer(id, [makeMessage({id: 'SAME'}, 'Theirs', 2)]);
			else
				answer(
					id,
					[makeMessage({id: 'OLD'}, 'Before', 1)],
					End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
				);
		};

		const {messages} = await engine.getMessages(anna, {limit: 3});
		t.deepEqual(
			messages.map(message => 'text' in message && message.text),
			['Before', 'Theirs', 'Mine'],
		);
	},
);

test.serial(
	'the list cannot bring back a deleted chat while waiting for another',
	async t => {
		const {engine, receive, getSocket} = await openEngine({
			chats: [makeSavedChat(bruno, 'B', 5)],
		});
		receive(makeMessage({id: 'OLD'}, 'Gone', 1));
		const socket = getSocket();
		socket.onLastAsked = () => {
			socket.emit('chats.delete', [anna]);
			receive(makeMessage({id: 'NEW'}, 'After', 8));
			socket.emit('messages.upsert', {
				messages: [makeMessage({id: 'B', remoteJid: bruno}, 'Hi', 5)],
				requestId: 'last',
				type: 'notify',
			});
		};

		const {threads} = await engine.getThreads('chats', {
			limit: 20,
			isNextPage: false,
		});
		t.is(
			threads.find(({id}) => id === anna)?.lastMessage?.id,
			inChat(anna, 'NEW'),
		);
	},
);
