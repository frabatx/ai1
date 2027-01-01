/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {
	makeEventBuffer,
	proto,
	WAMessageStubType,
	type WAMessage,
} from 'baileys';
import {socketConfig} from '../source/connectors/whatsapp/worker/library.js';
import {
	anna,
	annaHidden,
	bruno,
	inChat,
	makeMessage,
	makeSavedChat,
	me,
	mineIn,
	skipWaits,
	openEngine,
	settle,
	start,
} from './_whatsapp.js';

const {ON_DEMAND} = proto.HistorySync.HistorySyncType;
const {EndOfHistoryTransferType: End} = proto.Conversation;

/** A phone with some messages in a chat, the newest one last */
async function openWithPhone(
	count: number,
	seconds = 0,
	saved: Record<string, unknown> = {},
) {
	const messages = Array.from({length: count}, (_, index) =>
		makeMessage({id: `M${index}`}, `Text ${index}`, seconds + index),
	);
	const last = messages.at(-1)!;
	const opened = await openEngine({
		chats: [
			makeSavedChat(anna, String(last.key.id), seconds + count - 1, saved),
		],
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

test.serial(
	'a fresh worker checks one recent page without walking to the start',
	async t => {
		const {engine, socket} = await openWithPhone(750);
		const page = await engine.getMessages(anna, {limit: 30, recheck: true});
		t.is(socket.olderAsked.length, 1);
		t.is(page.messages.length, 30);
		t.true(page.wasChecked);
		t.falsy(page.isIncomplete);
	},
);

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

test.serial(
	'a message recovered while connecting can be its only live copy',
	async t => {
		const {engine, socket, getLive} = await openWithPhone(3);
		await engine.getThreads('chats', {limit: 20, isNextPage: false});
		await engine.getMessages(anna, {limit: 20});

		const events = makeEventBuffer(socketConfig.logger);
		t.teardown(() => {
			events.destroy();
		});
		events.on('messages.upsert', update => {
			socket.emit('messages.upsert', update);
		});
		events.buffer();
		const key = {id: 'RECOVERED'};
		events.emit('messages.upsert', {
			type: 'append',
			messages: [
				makeMessage(key, undefined, 7, {
					messageStubType: WAMessageStubType.CIPHERTEXT,
				}),
			],
		});
		const recovered = makeMessage(key, 'While away', 7);
		events.emit('messages.upsert', {
			messages: [recovered],
			type: 'notify',
			requestId: 'auto',
		});
		events.flush();
		t.deepEqual(getIds(getLive('message')), ['RECOVERED']);
		const {threads} = await engine.getThreads('chats', {
			limit: 20,
			isNextPage: false,
		});
		t.true(threads[0]!.unread);
		socket.emit('messages.upsert', {
			messages: [recovered],
			type: 'notify',
			requestId: 'again',
		});
		t.deepEqual(getIds(getLive('message')), ['RECOVERED']);
	},
);

test.serial(
	'the last message can still be fetched after all older ones came',
	async t => {
		skipWaits(t);
		const {engine, socket, answer, messages, getLive} = await openWithPhone(4);
		const respond = socket.onLastAsked;
		socket.onLastAsked = undefined;
		socket.onOlderAsked = id => {
			answer(
				id,
				messages.slice(0, 3),
				End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
			);
		};

		const first = await engine.getMessages(anna, {limit: 10});
		t.deepEqual(getIds(first.messages), ['M0', 'M1', 'M2']);
		t.true(first.isIncomplete);
		socket.onLastAsked = respond;
		const next = await engine.getMessages(anna, {limit: 2});
		t.deepEqual(getIds(next.messages), ['M2', 'M3']);
		t.is(socket.olderAsked.length, 1);
		t.deepEqual(getLive('message'), []);
	},
);

for (const type of ['append', 'notify'] as const) {
	test.serial(
		`after waking up a full chat still checks the messages in between (${type})`,
		async t => {
			const {engine, socket, connect, answer, getLive} = await openWithPhone(3);
			await engine.getMessages(anna, {limit: 10});
			const calls = socket.olderAsked.length;
			socket.emit('connection.update', {connection: 'close'});
			await connect();
			// The screen may refresh before the queue is delivered.
			await engine.getMessages(anna, {limit: 2});
			socket.emit('messages.upsert', {
				type,
				messages: [makeMessage({id: 'M4'}, 'After', 4)],
			});
			socket.onOlderAsked = (id, key) => {
				answer(
					id,
					key.id === 'M4'
						? [
								makeMessage({id: 'M2'}, 'Before', 2),
								makeMessage({id: 'M3'}, 'Middle', 3),
							]
						: [],
				);
			};

			const shown = await engine.getMessages(anna, {limit: 3});
			t.deepEqual(getIds(shown.messages), ['M2', 'M3', 'M4']);
			t.true(getLive('incomplete').includes(anna));
			t.deepEqual(getIds(getLive('message')), ['M4']);
			await engine.getMessages(anna, {limit: 3});
			t.is(socket.olderAsked.length, calls + 1);
		},
	);
}

test.serial(
	'on startup the preview can arrive before two queued messages with a gap',
	async t => {
		const {engine, socket, messages, getLive} = await openWithPhone(2);
		await engine.getThreads('chats', {limit: 20, isNextPage: false});
		messages.push(
			makeMessage({id: 'M2'}, 'First', 2),
			makeMessage({id: 'M3'}, 'Middle', 3),
			makeMessage({id: 'M4'}, 'Last', 4),
		);
		socket.emit('messages.upsert', {
			type: 'append',
			messages: [messages[2]!, messages[4]!],
		});
		const shown = await engine.getMessages(anna, {limit: 5});
		t.deepEqual(getIds(shown.messages), ['M0', 'M1', 'M2', 'M3', 'M4']);
		t.deepEqual(getIds(getLive('message')), ['M2', 'M4']);
	},
);

test.serial(
	'a missing unread in the middle is asked for by id even when the phone says it reached the start',
	async t => {
		const missed = [{id: 'M1', time: (start + 1) * 1000}];
		const {engine, socket, answer, messages} = await openWithPhone(3, 0, {
			missed,
		});
		socket.onOlderAsked = id => {
			answer(
				id,
				[messages[0]!],
				End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
			);
		};

		const shown = await engine.getMessages(anna, {limit: 5});
		t.deepEqual(getIds(shown.messages), ['M0', 'M1', 'M2']);
		const {threads} = await engine.getThreads('chats', {
			limit: 20,
			isNextPage: false,
		});
		t.true(threads[0]!.unread);
	},
);

test.serial(
	'a slow reply to a gap check updates the open chat even after the timeout',
	async t => {
		skipWaits(t);
		const {engine, socket, answer, getLive} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 10});
		let request = '';
		socket.onOlderAsked = id => {
			request = id;
		};

		socket.emit('messages.upsert', {
			type: 'append',
			messages: [makeMessage({id: 'M4'}, 'After', 4)],
		});
		const partial = await engine.getMessages(anna, {limit: 3});
		t.true(partial.isIncomplete);
		const notices = getLive('incomplete').length;
		answer(request, [
			makeMessage({id: 'M2'}, 'Before', 2),
			makeMessage({id: 'M3'}, 'Middle', 3),
		]);
		t.is(getLive('incomplete').length, notices + 1);
		const full = await engine.getMessages(anna, {limit: 3});
		t.deepEqual(getIds(full.messages), ['M2', 'M3', 'M4']);
		t.falsy(full.isIncomplete);
	},
);

test.serial(
	'a long break is checked in pages without asking for the same things again',
	async t => {
		const {engine, socket, messages, connect} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 10});
		const before = socket.olderAsked.length;
		socket.emit('connection.update', {connection: 'connecting'});
		await connect();
		messages.push(
			...Array.from({length: 100}, (_, i) =>
				makeMessage({id: `M${i + 3}`}, 'Text', i + 3),
			),
		);
		socket.emit('messages.upsert', {
			type: 'notify',
			messages: [messages[3]!, messages.at(-1)!],
		});
		const shown = await engine.getMessages(anna, {limit: 120});
		t.deepEqual(
			getIds(shown.messages),
			messages.map(message => message.key.id!),
		);
		t.deepEqual(
			socket.olderAsked.slice(before).map(({key}) => key.id),
			['M102', 'M52'],
		);
		t.falsy(shown.isIncomplete);
	},
);

test.serial(
	'a late answer for an earlier break cannot clear a newer gap',
	async t => {
		skipWaits(t);
		const {engine, socket, answer} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 10});
		let request = '';
		socket.onOlderAsked = id => {
			request = id;
		};

		const queued = (n: number) => {
			socket.emit('messages.upsert', {
				type: 'append',
				messages: [makeMessage({id: `M${n}`}, 'New', n)],
			});
		};

		queued(4);
		await engine.getMessages(anna, {limit: 4});
		queued(6);
		answer(request, [
			makeMessage({id: 'M2'}, 'Before', 2),
			makeMessage({id: 'M3'}, 'First gap', 3),
		]);
		socket.onOlderAsked = (id, key) => {
			if (key.id === 'M6')
				answer(id, [
					makeMessage({id: 'M2'}, 'Before', 2),
					makeMessage({id: 'M5'}, 'Second gap', 5),
				]);
		};

		const shown = await engine.getMessages(anna, {limit: 5});
		t.deepEqual(getIds(shown.messages), ['M2', 'M3', 'M4', 'M5', 'M6']);
		t.falsy(shown.isIncomplete);
	},
);

test.serial(
	'even before the preview, a batch on restart can omit a message',
	async t => {
		const {engine, socket, messages} = await openWithPhone(2);
		messages.push(
			makeMessage({id: 'M2'}, 'First', 2),
			makeMessage({id: 'M3'}, 'Middle', 3),
			makeMessage({id: 'M4'}, 'After', 4),
		);
		socket.emit('messages.upsert', {
			type: 'notify',
			messages: [messages[2]!, messages[4]!],
		});
		const shown = await engine.getMessages(anna, {limit: 3});
		t.deepEqual(getIds(shown.messages), ['M2', 'M3', 'M4']);
		t.falsy(shown.isIncomplete);
	},
);

test.serial(
	'a recent history sync arriving after a chat opened refreshes the middle too',
	async t => {
		const {engine, socket, getLive} = await openWithPhone(2);
		await engine.getThreads('chats', {limit: 20, isNextPage: false});
		await engine.getMessages(anna, {limit: 20});
		socket.emit('messaging-history.set', {
			chats: [{id: anna}],
			contacts: [],
			messages: [makeMessage({id: 'MID'}, 'In between', 0)],
			syncType: proto.HistorySync.HistorySyncType.RECENT,
		});
		t.deepEqual(getLive('incomplete'), [anna]);
		t.deepEqual(getLive('message'), []);
	},
);

test.serial(
	'an empty reply with more history cannot confirm the gap is closed',
	async t => {
		const {engine, socket, answer, messages} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 10});
		const calls = socket.olderAsked.length;
		messages.push(
			makeMessage({id: 'M3'}, 'Middle', 3),
			makeMessage({id: 'M4'}, 'After', 4),
		);
		socket.emit('messages.upsert', {type: 'append', messages: [messages[4]!]});
		const respond = socket.onOlderAsked;
		socket.onOlderAsked = id => {
			answer(id, []);
		};

		const partial = await engine.getMessages(anna, {limit: 3});
		t.true(partial.isIncomplete);
		t.is(socket.olderAsked.length, calls + 1);
		socket.onOlderAsked = respond;
		const full = await engine.getMessages(anna, {limit: 3});
		t.deepEqual(getIds(full.messages), ['M2', 'M3', 'M4']);
		t.falsy(full.isIncomplete);
	},
);

test.serial(
	'a limited first page still asks for known unread messages by id',
	async t => {
		const missed = [{id: 'M1', time: (start + 1) * 1000}];
		const {engine, socket, answer} = await openWithPhone(3, 0, {missed});
		socket.onOlderAsked = id => {
			answer(
				id,
				[],
				End.COMPLETE_ON_DEMAND_SYNC_WITH_MORE_MSG_ON_PRIMARY_BUT_NO_ACCESS,
			);
		};

		const shown = await engine.getMessages(anna, {limit: 5});
		t.deepEqual(getIds(shown.messages), ['M1', 'M2']);
		t.deepEqual(socket.lastAsked, [['M2'], ['M1']]);
		t.deepEqual(socket.read, []);
	},
);

test.serial(
	'a check stays open when the phone denies access before the gap is covered',
	async t => {
		const {engine, socket, answer, messages} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 10});
		socket.emit('messages.upsert', {
			type: 'append',
			messages: [makeMessage({id: 'M5'}, 'After', 5)],
		});
		const limited =
			End.COMPLETE_ON_DEMAND_SYNC_WITH_MORE_MSG_ON_PRIMARY_BUT_NO_ACCESS;
		const calls = socket.olderAsked.length;
		socket.onOlderAsked = id => {
			answer(id, [makeMessage({id: 'M4'}, 'Later', 4)], limited);
		};

		const partial = await engine.getMessages(anna, {limit: 3});
		t.true(partial.isIncomplete);
		t.falsy(partial.wasChecked);
		t.is(socket.olderAsked.length, calls + 1);
		t.deepEqual(getIds(partial.messages), ['M2', 'M4', 'M5']);

		// If only older history is out of reach, the gap itself is covered.
		socket.onOlderAsked = id => {
			answer(id, [messages[2]!, makeMessage({id: 'M3'}, 'Middle', 3)], limited);
		};

		const full = await engine.getMessages(anna, {limit: 4});
		t.deepEqual(getIds(full.messages), ['M2', 'M3', 'M4', 'M5']);
		t.falsy(full.isIncomplete);
	},
);

test.serial(
	'a check does not stop at a different message in the same second',
	async t => {
		const {engine, socket, answer, messages} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 10});
		socket.emit('messages.upsert', {
			type: 'append',
			messages: [makeMessage({id: 'M5'}, 'After', 3)],
		});
		socket.onOlderAsked = (id, key) => {
			if (key.id === 'M5') answer(id, [makeMessage({id: 'M4'}, 'Later', 2)]);
			else answer(id, [messages[2]!, makeMessage({id: 'M3'}, 'Middle', 2)]);
		};

		const recent = await engine.getMessages(anna, {limit: 2});
		t.deepEqual(getIds(recent.messages), ['M4', 'M5']);
		const full = await engine.getMessages(anna, {limit: 6});
		t.deepEqual(getIds(full.messages), ['M0', 'M1', 'M2', 'M3', 'M4', 'M5']);
		t.is(socket.olderAsked.at(-1)?.key.id, 'M4');
		t.falsy(full.isIncomplete);
	},
);

test.serial(
	'a check of one message needs evidence even when both ends coincide',
	async t => {
		const {engine, socket, answer} = await openWithPhone(1);
		await engine.getMessages(anna, {limit: 1});
		socket.onOlderAsked = id => {
			answer(id, []);
		};

		const partial = await engine.getMessages(anna, {limit: 1, recheck: true});
		t.true(partial.isIncomplete);
		socket.onOlderAsked = id => {
			answer(id, [], End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY);
		};

		const full = await engine.getMessages(anna, {limit: 1});
		t.falsy(full.isIncomplete);
	},
);

test.serial(
	'a check ignores the end and older messages of another chat',
	async t => {
		const {engine, socket} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 3});
		socket.onOlderAsked = id => {
			socket.emit('messaging-history.set', {
				chats: [
					{
						id: bruno,
						endOfHistoryTransferType:
							End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
					},
				],
				contacts: [],
				messages: [makeMessage({id: 'OLD', remoteJid: bruno}, 'Unrelated', -1)],
				syncType: ON_DEMAND,
				peerDataRequestSessionId: id,
			});
		};

		const partial = await engine.getMessages(anna, {limit: 3, recheck: true});
		t.true(partial.isIncomplete);
		t.deepEqual(getIds(partial.messages), ['M0', 'M1', 'M2']);
	},
);

test.serial(
	'a manual check asks the phone about the middle even without a disconnect',
	async t => {
		const {engine, receive, socket, messages} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 5});
		// The first delivery after startup is already checked automatically.
		const arrived = makeMessage({id: 'M3'}, 'First', 3);
		messages.push(arrived);
		receive(arrived);
		await engine.getMessages(anna, {limit: 6});
		const calls = socket.olderAsked.length;
		const last = makeMessage({id: 'M5'}, 'After', 5);
		messages.push(makeMessage({id: 'M4'}, 'Middle', 4), last);
		receive(last);
		const cached = await engine.getMessages(anna, {limit: 6});
		t.deepEqual(getIds(cached.messages), ['M0', 'M1', 'M2', 'M3', 'M5']);
		t.is(socket.olderAsked.length, calls);
		const checked = await engine.getMessages(anna, {limit: 6, recheck: true});
		t.true(checked.wasChecked);
		t.deepEqual(getIds(checked.messages), ['M0', 'M1', 'M2', 'M3', 'M4', 'M5']);
		t.is(socket.olderAsked.length, calls + 1);
		t.is(socket.olderAsked.at(-1)?.key.id, 'M5');
		t.falsy(checked.isIncomplete);
		t.deepEqual(socket.read, []);
	},
);

test.serial(
	'a manual check cannot claim success when the phone is unavailable',
	async t => {
		skipWaits(t);
		const {engine, socket} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 3});
		socket.onOlderAsked = undefined;
		const partial = await engine.getMessages(anna, {limit: 3, recheck: true});
		t.true(partial.isIncomplete);
		t.deepEqual(getIds(partial.messages), ['M0', 'M1', 'M2']);
	},
);

test.serial(
	'every subset of six messages between two deliveries is recovered once',
	async t => {
		// Compare against the phone, including when several consecutive ids are
		// missing and the last delivery also arrives twice.
		const expected = Array.from({length: 9}, (_, index) => `M${index}`);
		const batch = expected
			.slice(1)
			.map((id, index) => makeMessage({id}, 'Text', index + 1));
		const middle = batch.slice(1, -1);
		for (const type of ['notify', 'append'] as const) {
			for (let mask = 0; mask < 2 ** middle.length; mask++) {
				// eslint-disable-next-line no-await-in-loop -- each scenario owns one phone
				await check(type, mask);
			}
		}

		async function check(type: 'notify' | 'append', mask: number) {
			const {engine, socket, messages, connect} = await openWithPhone(1);
			await engine.getMessages(anna, {limit: 10});
			socket.emit('connection.update', {connection: 'close'});
			await connect();
			messages.push(...batch);
			const some = middle.filter((_, index) => (mask & (1 << index)) !== 0);
			const last = batch.at(-1)!;
			socket.emit('messages.upsert', {
				type,
				messages: [batch[0]!, ...some, last, last],
			});
			const page = await engine.getMessages(anna, {limit: 10});
			t.deepEqual(getIds(page.messages), expected, `${type} subset ${mask}`);
			t.falsy(page.isIncomplete);
			await engine.finish();
		}
	},
);

const replyToMine = (id: string, original: string, seconds: number) =>
	makeMessage(
		{id},
		{
			extendedTextMessage: {
				text: 'Answer',
				contextInfo: {
					participant: me,
					stanzaId: original,
					quotedMessage: {conversation: 'Quoted copy'},
				},
			},
		},
		seconds,
	);

test.serial(
	'a full inbox batch with replies checks both sides from the newest message',
	async t => {
		const {engine, getSocket, receive} = await openEngine();
		const socket = getSocket();
		const first = makeMessage({id: 'A'}, 'First', 1);
		const other = makeMessage({id: 'B'}, 'Second', 3);
		receive(first, other, replyToMine('C', 'MINE', 5));
		socket.onOlderAsked = (id, before) => {
			const history =
				before.id === 'C'
					? [
							makeMessage({id: 'MINE', fromMe: true}, 'My original', 4),
							other,
							makeMessage({id: 'MORE', fromMe: true}, 'Not quoted', 2),
							first,
						]
					: [];
			socket.emit('messaging-history.set', {
				chats: [
					{
						id: anna,
						endOfHistoryTransferType:
							End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
					},
				],
				contacts: [],
				messages: history,
				syncType: ON_DEMAND,
				peerDataRequestSessionId: id,
			});
		};

		const recent = await engine.getMessages(anna, {limit: 3});
		t.deepEqual(
			recent.messages.map(message => message.id),
			[inChat(anna, 'B'), mineIn(anna, 'MINE'), inChat(anna, 'C')],
		);
		const full = await engine.getMessages(anna, {limit: 6});
		t.deepEqual(
			full.messages.map(message => message.isOutgoing),
			[false, true, false, true, false],
		);
		t.deepEqual(socket.lastAsked, []);
		t.is(socket.olderAsked[0]?.key.id, 'C');
	},
);

test.serial(
	'a page missing my quoted messages asks the phone for originals, once per id',
	async t => {
		const {engine, socket, messages, answer, getLive} = await openWithPhone(6);
		messages[2] = makeMessage({id: 'M2', fromMe: true}, 'My original', 2);
		messages[3] = replyToMine('M3', 'M2', 3);
		messages[4] = replyToMine('M4', 'M2', 4);
		socket.onOlderAsked = id => {
			answer(
				id,
				[messages[0]!, messages[1]!, messages[3]!, messages[4]!],
				End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
			);
		};

		const page = await engine.getMessages(anna, {limit: 10, recheck: true});
		t.deepEqual(socket.lastAsked, [['M5'], ['M2']]);
		t.like(page.messages[2], {
			id: mineIn(anna, 'M2'),
			isOutgoing: true,
			text: 'My original',
		});
		t.is(page.messages[3]?.repliedTo?.text, 'My original');
		t.deepEqual(getLive('message'), []);
		t.deepEqual(socket.read, []);
		t.true(page.wasChecked);
	},
);

test.serial(
	'a restarted chat still looks for its last outgoing message after a new arrival',
	async t => {
		const {engine, socket, messages, answer, receive} = await openWithPhone(
			2,
			0,
			{
				last: {id: 'M1', fromMe: true, time: (start + 1) * 1000},
			},
		);
		messages[1] = makeMessage(
			{id: 'M1', fromMe: true},
			'Sent before closing',
			1,
		);
		receive(makeMessage({id: 'M2'}, 'While away', 2));
		socket.onOlderAsked = id => {
			answer(
				id,
				[messages[0]!],
				End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
			);
		};

		const page = await engine.getMessages(anna, {limit: 5});
		t.deepEqual(
			page.messages.map(message => message.id),
			[inChat(anna, 'M0'), mineIn(anna, 'M1'), inChat(anna, 'M2')],
		);
		t.deepEqual(socket.lastAsked, [['M1']]);
	},
);

test.serial(
	'a linked device envelope in phone history keeps the outgoing text',
	async t => {
		const {engine, messages} = await openWithPhone(3);
		messages[1] = makeMessage(
			{id: 'M1', fromMe: true},
			{
				deviceSentMessage: {
					destinationJid: anna,
					message: {extendedTextMessage: {text: 'From my other device'}},
				},
			},
			1,
		);
		const page = await engine.getMessages(anna, {limit: 3});
		t.like(page.messages[1], {
			id: mineIn(anna, 'M1'),
			isOutgoing: true,
			itemType: 'text',
			text: 'From my other device',
		});
	},
);

test.serial(
	'a late original refreshes the conversation without announcing it',
	async t => {
		skipWaits(t);
		const {engine, socket, messages, getLive, answer} = await openWithPhone(3);
		messages[1] = replyToMine('M1', 'REAL', 1);
		socket.onOlderAsked = id => {
			answer(
				id,
				messages.slice(0, 2),
				End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
			);
		};

		const partial = await engine.getMessages(anna, {limit: 5, recheck: true});
		t.is(partial.messages.length, 3);
		t.false(partial.messages.some(message => message.isOutgoing));
		t.falsy(partial.wasChecked);
		t.deepEqual(socket.lastAsked, [['M2'], ['REAL']]);
		await engine.getMessages(anna, {limit: 5});
		t.is(socket.lastAsked.length, 2);
		socket.emit('messages.upsert', {
			requestId: 'last',
			type: 'notify',
			messages: [makeMessage({id: 'REAL', fromMe: true}, 'Original', 1)],
		});
		t.deepEqual(getLive('incomplete'), [anna]);
		t.deepEqual(getLive('message'), []);
		const page = await engine.getMessages(anna, {limit: 5});
		t.like(page.messages[1], {id: mineIn(anna, 'REAL'), text: 'Original'});
	},
);

test.serial(
	'a history check retries an unresolved reply without turning the quote into my own message',
	async t => {
		skipWaits(t);
		const {engine, socket, messages} = await openWithPhone(4);
		messages[2] = replyToMine('M2', 'REAL', 2);
		const page = await engine.getMessages(anna, {limit: 5});
		t.false(page.messages.some(message => message.isOutgoing));
		socket.onLastAsked = keys => {
			t.like(keys[0], {remoteJid: anna, id: 'REAL', fromMe: true});
			socket.emit('messages.upsert', {
				requestId: 'last',
				type: 'notify',
				messages: [
					makeMessage({id: 'REAL', fromMe: true}, 'Recovered text', 1),
				],
			});
		};

		const next = await engine.getMessages(anna, {limit: 5, recheck: true});
		t.deepEqual(
			next.messages
				.filter(message => message.isOutgoing)
				.map(message => message.id),
			[mineIn(anna, 'REAL')],
		);
		t.true(next.wasChecked);
	},
);

test.serial(
	'other chats and withdrawn messages are never fetched on the word of a reply',
	async t => {
		skipWaits(t);
		const {engine, socket, messages} = await openWithPhone(6);
		messages[1] = replyToMine('M1', 'GONE', 1);
		socket.emit('messages.delete', {
			keys: [{id: 'GONE', fromMe: true, remoteJid: anna}],
		});
		for (const [index, remoteJid] of [bruno, 'status@broadcast'].entries()) {
			messages[index + 2] = makeMessage(
				{id: 'R' + index},
				{
					extendedTextMessage: {
						text: 'Answer',
						contextInfo: {
							stanzaId: 'OTHER' + index,
							participant: me,
							remoteJid,
							quotedMessage: {conversation: 'Unverified'},
						},
					},
				},
				index + 2,
			);
		}

		const page = await engine.getMessages(anna, {limit: 10});
		t.deepEqual(socket.lastAsked, [['M5']]);
		t.false(page.messages.some(message => message.isOutgoing));
	},
);

test.serial(
	'a missing outgoing reply checks the confirmed second address for both sides',
	async t => {
		skipWaits(t);
		const {engine, socket, messages, answer} = await openWithPhone(6, 0, {
			jids: [annaHidden, anna],
		});
		messages[4] = replyToMine('M4', 'M3', 4);
		socket.onOlderAsked = (id, key) => {
			const earlier =
				key.remoteJid === annaHidden
					? [
							makeMessage(
								{id: 'M1', fromMe: true, remoteJid: annaHidden},
								'First sent',
								1,
							),
							makeMessage(
								{id: 'M3', fromMe: true, remoteJid: annaHidden},
								'Second sent',
								3,
							),
						]
					: [messages[0]!, messages[2]!, messages[4]!];
			answer(id, earlier, End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY);
		};

		const page = await engine.getMessages(anna, {limit: 10});
		t.deepEqual(
			page.messages.map(message => message.isOutgoing),
			[false, true, false, true, false, false],
		);
		t.deepEqual(
			socket.olderAsked.map(({key}) => key.remoteJid),
			[anna, annaHidden],
		);
		t.deepEqual(socket.lastAsked, [['M5']]);
	},
);

test.serial(
	'an old quote cannot move the cursor past pages that have not loaded',
	async t => {
		skipWaits(t);
		const {engine, socket, messages} = await openWithPhone(120);
		messages[115] = replyToMine('M115', 'M1', 115);
		messages[1] = makeMessage({id: 'M1', fromMe: true}, 'Far earlier', 1);
		const latest = await engine.getMessages(anna, {limit: 50});
		const older = await engine.getMessages(anna, {
			limit: 50,
			cursor: latest.cursor,
		});
		t.is(socket.olderAsked[1]?.key.id, 'M69');
		t.is(older.messages[0]?.id, inChat(anna, 'M20'));
		t.is(older.messages.at(-1)?.id, inChat(anna, 'M69'));
	},
);

test.serial(
	'deleting a conversation cancels a late resend for an outgoing quote',
	async t => {
		skipWaits(t);
		const {engine, socket, messages, receive} = await openWithPhone(3);
		messages[1] = replyToMine('M1', 'REAL', 1);
		await engine.getMessages(anna, {limit: 5});
		socket.emit('chats.delete', [anna]);
		receive(makeMessage({id: 'NEW'}, 'New chat', 10));
		socket.emit('messages.upsert', {
			requestId: 'last',
			type: 'notify',
			messages: [makeMessage({id: 'REAL', fromMe: true}, 'Gone', 1)],
		});
		t.is(await engine.getMessage(anna, mineIn(anna, 'REAL')), undefined);
	},
);

test.serial(
	'an answer to a quote must match its chat, direction and time',
	async t => {
		skipWaits(t);
		const {engine, socket, messages} = await openWithPhone(5);
		messages[2] = replyToMine('M2', 'REAL', 2);
		await engine.getMessages(anna, {limit: 5});
		socket.emit('messages.upsert', {
			requestId: 'last',
			type: 'notify',
			messages: [
				makeMessage(
					{id: 'REAL', remoteJid: bruno, fromMe: true},
					'Another chat',
					1,
				),
				makeMessage({id: 'REAL'}, 'Different sender', 1),
				makeMessage({id: 'REAL', fromMe: true}, 'After the reply', 10),
			],
		});
		t.is(await engine.getMessage(anna, mineIn(anna, 'REAL')), undefined);
		t.is(await engine.getMessage(anna, inChat(anna, 'REAL')), undefined);
		const {threads} = await engine.getThreads('chats', {
			limit: 5,
			isNextPage: false,
		});
		t.deepEqual(
			threads.map(({id}) => id),
			[anna],
		);
	},
);

test.serial(
	'an alternate address fills holes without skipping older pages in the main history',
	async t => {
		skipWaits(t);
		const {engine, socket, messages, answer} = await openWithPhone(120, 0, {
			jids: [annaHidden, anna],
		});
		messages[115] = replyToMine('M115', 'REAL', 115);
		const respond = socket.onOlderAsked!;
		socket.onOlderAsked = (id, key, time) => {
			if (key.remoteJid !== annaHidden) {
				respond(id, key, time);
				return;
			}

			const sent = {remoteJid: annaHidden, fromMe: true};
			answer(id, [
				makeMessage({...sent, id: 'OLD'}, 'Much earlier', 1),
				makeMessage({...sent, id: 'REAL'}, 'My original', 114),
			]);
		};

		const latest = await engine.getMessages(anna, {limit: 50});
		t.true(
			latest.messages.some(message => message.id === mineIn(anna, 'REAL')),
		);
		const older = await engine.getMessages(anna, {
			limit: 50,
			cursor: latest.cursor,
		});
		t.is(socket.olderAsked[2]?.key.id, 'M69');
		t.is(older.messages[0]?.id, inChat(anna, 'M21'));
	},
);

test.serial(
	'separate late resends both refresh the chat without announcing a new delivery',
	async t => {
		skipWaits(t);
		const {engine, messages, socket, getLive} = await openWithPhone(5);
		messages[2] = replyToMine('M2', 'ONE', 2);
		messages[3] = replyToMine('M3', 'TWO', 3);
		await engine.getMessages(anna, {limit: 10});
		for (const [index, id] of ['ONE', 'TWO'].entries()) {
			socket.emit('messages.upsert', {
				type: 'notify',
				requestId: 'last',
				messages: [makeMessage({id, fromMe: true}, 'Original', index + 1)],
			});
			t.is(getLive('incomplete').length, index + 1);
		}

		t.deepEqual(getLive('message'), []);
	},
);

test.serial(
	'sending a reply keeps an in-flight check anchored to the incoming message',
	async t => {
		const {engine, socket, answer, messages, getLive} = await openWithPhone(3);
		await engine.getMessages(anna, {limit: 5});
		const calls = socket.olderAsked.length;
		const requested = new Promise<string>(resolve => {
			socket.onOlderAsked = id => {
				if (socket.olderAsked.length === calls + 1) resolve(id);
				else answer(id, []);
			};
		});
		const pending = engine.getMessages(anna, {limit: 5, recheck: true});
		const request = await requested;
		const notices = getLive('incomplete').length;
		await engine.sendText(anna, 'Reply', {sendingId: '1'});
		answer(request, messages.slice(0, 2));
		const page = await pending;
		t.falsy(page.isIncomplete);
		t.true(page.wasChecked);
		t.is(page.messages.length, 4);
		t.is(socket.olderAsked.length, calls + 1);
		t.is(getLive('incomplete').length, notices);
		t.deepEqual(socket.read, []);
	},
);

test.serial(
	'a late end marker releases a pending check even with no new messages',
	async t => {
		skipWaits(t);
		const {engine, socket, answer, getLive} = await openWithPhone(1);
		await engine.getMessages(anna, {limit: 1});
		let request = '';
		socket.onOlderAsked = id => {
			request = id;
		};

		const partial = await engine.getMessages(anna, {limit: 1, recheck: true});
		t.true(partial.isIncomplete);
		const notices = getLive('incomplete').length;
		answer(request, [], End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY);
		t.is(getLive('incomplete').length, notices + 1);
		const complete = await engine.getMessages(anna, {limit: 1});
		t.falsy(complete.isIncomplete);
	},
);
