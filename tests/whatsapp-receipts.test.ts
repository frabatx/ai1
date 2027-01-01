/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {
	proto,
	WAMessageStatus,
	WAMessageStubType,
	type WAMessage,
} from 'baileys';
import {whatsapp} from '../source/connectors/whatsapp/settings.js';
import {parseLiveEvent} from '../source/connectors/whatsapp/protocol.js';
import {ENTER, ESCAPE, FakeConnector, open} from './_fake-chat.js';
import {
	anna,
	annaHidden,
	bruno,
	group,
	inChat,
	makeMessage,
	mineIn,
	openEngine,
	start,
} from './_whatsapp.js';

const page = {limit: 50, isNextPage: false};
const {ON_DEMAND} = proto.HistorySync.HistorySyncType;

type Opened = Awaited<ReturnType<typeof openEngine>>;

const isUnread = async ({engine}: Opened, chatId = anna) => {
	const {threads} = await engine.getThreads('chats', page);
	return threads.find(({id}) => id === chatId)!.unread;
};

const getReadIds = ({getSocket}: Opened) => getSocket().read.map(({id}) => id);

const give = ({getSocket}: Opened, ...messages: WAMessage[]) => {
	getSocket().emit('messaging-history.set', {
		chats: [],
		contacts: [],
		messages,
		syncType: ON_DEMAND,
	});
};

const makeMany = (count: number, remoteJid = anna) =>
	Array.from({length: count}, (_, index) =>
		makeMessage({id: `M${index}`, remoteJid}, 'Hi', index),
	);

/** The app is closed, and opened again with what it has kept */
const openAgain = async ({engine, saved}: Opened): Promise<Opened> => {
	await engine.finish();
	const {chats = '[]'} = saved.findLast(change => change.chats) ?? {};
	return openEngine({chats: JSON.parse(chats) as unknown[]});
};

/** Others write, and the user looks at them: there is no more room */
const fillMemory = async (opened: Opened) => {
	for (let index = 0; index < 11; index++) {
		const other = `${15_550_200_000 + index}@s.whatsapp.net`;
		give(opened, ...makeMany(500, other).toReversed());
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await opened.engine.getMessages(other, {limit: 1});
	}
};

const tell = (
	{getSocket}: Opened,
	id: string,
	what: 'read' | 'taken back',
	from: Record<string, unknown> = {},
) => {
	getSocket().emit('messages.update', [
		{
			key: {id, remoteJid: anna, fromMe: false, ...from},
			update:
				what === 'read'
					? {status: WAMessageStatus.READ}
					: {message: null, messageStubType: WAMessageStubType.REVOKE},
		},
	]);
};

for (const order of ['AB', 'BA']) {
	test(`of two of the same second, the one to read is still that one the next time: ${order}`, async t => {
		const first = await openEngine();
		first.receive(makeMessage({id: 'A'}, 'One'), makeMessage({id: 'B'}, 'Two'));
		await first.engine.markAsSeen(anna, inChat(anna, 'A'));

		const second = await openAgain(first);
		t.true(await isUnread(second));
		for (const id of order) give(second, makeMessage({id}, 'Again'));
		t.true(await isUnread(second));
		await second.engine.markAsSeen(anna, inChat(anna, 'B'));
		t.deepEqual(getReadIds(second), ['B']);
		t.false(await isUnread(second));
	});
}

test('seeing one does not read another of the same second that has not come yet', async t => {
	const first = await openEngine();
	first.receive(makeMessage({id: 'A'}, 'One'), makeMessage({id: 'B'}, 'Two'));
	await first.engine.markAsSeen(anna, inChat(anna, 'A'));
	const second = await openAgain(first);
	give(second, makeMessage({id: 'A'}, 'One'));
	await second.engine.markAsSeen(anna, inChat(anna, 'A'));
	t.deepEqual(getReadIds(second), []);
	t.true(await isUnread(second));
	// It is still after the other, although it comes later
	give(second, makeMessage({id: 'B'}, 'Two'));
	const {threads} = await second.engine.getThreads('chats', page);
	t.is(threads[0]!.lastMessage!.id, inChat(anna, 'B'));
});

test('who wrote is told that it was read, also if it is no longer in memory', async t => {
	const opened = await openEngine();
	opened.receive(...makeMany(60));
	await fillMemory(opened);
	await opened.engine.markAsSeen(anna, inChat(anna, 'M59'));
	t.is(new Set(getReadIds(opened)).size, 60);
	t.is(getReadIds(opened).length, 60);
	t.false(await isUnread(opened));
	// Once is enough, also when they come again
	give(opened, ...makeMany(60).toReversed());
	await opened.engine.markAsSeen(anna, inChat(anna, 'M59'));
	t.is(getReadIds(opened).length, 60);
	t.false(await isUnread(opened));
});

test('only the ones until that message, also among those not in memory', async t => {
	const opened = await openEngine();
	opened.receive(...makeMany(60));
	await fillMemory(opened);
	give(opened, makeMessage({id: 'M4'}, 'Hi', 4));
	await opened.engine.markAsSeen(anna, inChat(anna, 'M4'));
	t.deepEqual(getReadIds(opened), ['M0', 'M1', 'M2', 'M3', 'M4']);
	t.true(await isUnread(opened));
	await opened.engine.markAsSeen(anna, inChat(anna, 'M59'));
	t.is(getReadIds(opened).length, 60);
});

test('one that is taken back is not to read, also if it is no longer in memory', async t => {
	const opened = await openEngine();
	opened.receive(...makeMany(51));
	await fillMemory(opened);
	// Someone else cannot say it
	tell(opened, 'M0', 'taken back', {participant: bruno, fromMe: true});
	for (let index = 1; index < 51; index++) {
		tell(opened, `M${index}`, 'taken back');
	}

	t.true(await isUnread(opened));
	tell(opened, 'M0', 'taken back');
	t.false(await isUnread(opened));
});

test('one that the phone has read is not told again, and only that one', async t => {
	const opened = await openEngine();
	opened.receive(...makeMany(60));
	await fillMemory(opened);
	tell(opened, 'M3', 'read');
	t.true(await isUnread(opened));
	await opened.engine.markAsSeen(anna, inChat(anna, 'M59'));
	t.is(getReadIds(opened).length, 56);
	t.false(getReadIds(opened).includes('M3'));
});

test('the receipts of a group say who wrote, also the next time', async t => {
	const first = await openEngine();
	first.receive(
		makeMessage({id: 'A', remoteJid: group, participant: anna}, 'One', 1),
		makeMessage({id: 'B', remoteJid: group, participant: bruno}, 'Two', 2),
	);
	const second = await openAgain(first);
	const last = {id: 'B', remoteJid: group, participant: bruno};
	give(second, makeMessage(last, 'Two', 2));
	await second.engine.markAsSeen(group, inChat(group, 'B'));
	t.deepEqual(
		second.getSocket().read.map(({id, remoteJid, participant}) => ({
			id,
			remoteJid,
			participant,
		})),
		[{id: 'A', remoteJid: group, participant: anna}, last],
	);
	t.false(await isUnread(second, group));
});

test('those that disappeared on their own are not to read', async t => {
	const first = await openEngine();
	const contextInfo = {expiration: 3600 + 60};
	first.receive(
		makeMessage({id: 'A'}, {extendedTextMessage: {text: 'Hi', contextInfo}}),
		makeMessage({id: 'B', fromMe: true}, 'Mine', 1),
	);
	await first.engine.finish();
	const {chats = '[]'} = first.saved.findLast(change => change.chats)!;
	const {now} = Date;
	t.teardown(() => {
		Date.now = now;
	});
	Date.now = () => now() + 120_000;
	const second = await openEngine({chats: JSON.parse(chats) as unknown[]});
	t.false(await isUnread(second));
});

test('of very many only the latest are kept by name, and the chat stays to read', async t => {
	const first = await openEngine();
	first.receive(...makeMany(400));
	const second = await openAgain(first);
	t.true(await isUnread(second));
	const all = makeMany(400).toReversed();
	give(second, ...all.slice(0, 1));
	await second.engine.markAsSeen(anna, inChat(anna, 'M399'));
	t.is(new Set(getReadIds(second)).size, 100);
	t.false(await isUnread(second));

	// Those that come before the user has seen the last one are told too
	const third = await openAgain(first);
	give(third, ...all);
	await third.engine.markAsSeen(anna, inChat(anna, 'M399'));
	t.is(new Set(getReadIds(third)).size, 400);
});

test('what comes while the others are being told is told as well', async t => {
	const first = await openEngine();
	first.receive(...makeMany(150));
	const second = await openAgain(first);
	const all = makeMany(150).toReversed();
	give(second, ...all.slice(0, 1));
	const socket = second.getSocket();
	const readMessages = socket.readMessages.bind(socket);
	socket.readMessages = async keys => {
		socket.readMessages = readMessages;
		await readMessages(keys);
		give(second, ...all.slice(1));
	};

	await second.engine.markAsSeen(anna, inChat(anna, 'M149'));
	t.is(getReadIds(second).length, 150);
	t.is(new Set(getReadIds(second)).size, 150);
});

test('nothing is told if it does not leave, and the chat stays to read', async t => {
	const opened = await openEngine();
	opened.receive(makeMessage({id: 'A'}, 'One'));
	opened.getSocket().readMessages = async () => {
		throw new Error('Made up');
	};

	await t.throwsAsync(opened.engine.markAsSeen(anna, inChat(anna, 'A')));
	t.true(await isUnread(opened));
});

// What this computer says comes back to it

test('taking a chat away from those to read does not read what came after', async t => {
	const opened = await openEngine();
	opened.receive(makeMessage({id: 'A'}, 'One', 1));
	await opened.engine.markAsUnread(anna);
	opened.receive(makeMessage({id: 'B'}, 'Two', 2));
	await opened.engine.markAsSeen(anna, inChat(anna, 'A'));
	t.deepEqual(getReadIds(opened), ['A']);
	t.true(await isUnread(opened));
	await opened.engine.markAsSeen(anna, inChat(anna, 'B'));
	t.deepEqual(getReadIds(opened), ['A', 'B']);
	t.false(await isUnread(opened));
});

test('what the phone says of the same chat still counts', async t => {
	const opened = await openEngine();
	opened.receive(makeMessage({id: 'A'}, 'One', 1));
	await opened.engine.markAsUnread(anna);
	opened.getSocket().emit('chats.update', [{id: anna, unreadCount: 0}]);
	t.false(await isUnread(opened));
	opened.getSocket().emit('chats.update', [{id: anna, unreadCount: -1}]);
	t.true(await isUnread(opened));
});

test('a chat that becomes another one while it is read is read too', async t => {
	const opened = await openEngine();
	opened.receive(
		makeMessage({id: 'A'}, 'One', 1),
		makeMessage({id: 'B', remoteJid: annaHidden}, 'Two', 2),
	);
	await opened.engine.markAsUnread(anna);
	const socket = opened.getSocket();
	const readMessages = socket.readMessages.bind(socket);
	socket.readMessages = async keys => {
		await readMessages(keys);
		socket.emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	};

	await opened.engine.markAsSeen(anna, inChat(anna, 'A'));
	const {threads} = await opened.engine.getThreads('chats', page);
	t.is(threads.length, 1);
	t.like(threads[0], {unread: true, isMarkedUnread: undefined});
	t.is(threads[0]!.lastActivity.getTime(), (start + 2) * 1000);
});

test('a late live message is not read while another receipt leaves', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket} = opened;
	receive(makeMessage({id: 'A'}, 'On screen', 5));
	const socket = getSocket();
	const read = socket.readMessages.bind(socket);
	socket.readMessages = async keys => {
		await read(keys);
		socket.readMessages = read;
		receive(makeMessage({id: 'LATE'}, 'Not shown yet', 1));
	};

	await engine.markAsSeen(anna, inChat(anna, 'A'));
	t.deepEqual(getReadIds(opened), ['A']);
	t.true(await isUnread(opened));
	await engine.markAsSeen(anna, inChat(anna, 'A'));
	t.deepEqual(getReadIds(opened), ['A', 'LATE']);
	t.false(await isUnread(opened));
});

test('the last outgoing message still follows one to read of the same second', async t => {
	const first = await openEngine();
	const mine = makeMessage({id: 'B', fromMe: true}, 'Mine');
	first.receive(makeMessage({id: 'A'}, 'One'), mine);
	const second = await openAgain(first);
	give(second, mine);
	await second.engine.markAsSeen(anna, mineIn(anna, 'B'));
	t.deepEqual(getReadIds(second), ['A']);
	t.false(await isUnread(second));
});

test.serial(
	'a WhatsApp reply in the list does not leave the chat unread',
	async t => {
		const connector = new FakeConnector();
		const {engine, getSocket, receive} = await openEngine({
			tell(news) {
				if (news.type !== 'live') return;
				const event = parseLiveEvent(news.name, news.value);
				if (event?.name === 'thread') connector.emit('thread', event.value);
				if (event?.name === 'message') connector.emit('message', event.value);
				if (event?.name === 'incomplete')
					connector.emit('incomplete', event.value);
			},
		});
		t.teardown(async () => engine.finish());
		const socket = getSocket();
		const answerCheck = (id: string) => {
			socket.emit('messaging-history.set', {
				chats: [
					{
						id: anna,
						endOfHistoryTransferType:
							proto.Conversation.EndOfHistoryTransferType
								.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
					},
				],
				contacts: [],
				messages: [],
				syncType: ON_DEMAND,
				peerDataRequestSessionId: id,
			});
		};

		socket.onOlderAsked = answerCheck;
		connector.getThreads = async () => engine.getThreads('chats', page);
		connector.getMessages = async (id, options) =>
			engine.getMessages(id, options);
		connector.sendText = async (id, text, {sendingId}) =>
			engine.sendText(id, text, {sendingId});
		connector.markAsSeen = async (id, messageId) => {
			await engine.markAsSeen(id, messageId);
			connector.calls.push(['seen', messageId]);
		};

		receive(makeMessage({id: 'A'}, 'Earlier', 1));
		await engine.markAsSeen(anna, inChat(anna, 'A'));
		const {waitFor, press, getFrame} = await open(t, connector, whatsapp);
		await waitFor('Earlier');
		await press(ENTER);
		await waitFor('Enter send');
		await press(ESCAPE);
		await waitFor('u mark unread');
		receive(makeMessage({id: 'B'}, 'A question', 2));
		await waitFor(/>\* .*A question/);
		await press(ENTER);
		await waitFor('Enter send');
		await press('My answer', ENTER);
		await waitFor(/You +My answer/);
		await connector.waitForCall('seen');
		t.deepEqual(
			socket.read.map(({id}) => id),
			['A', 'B'],
		);
		await press(ESCAPE);
		await waitFor(/> {3}.*You +My answer/);
		t.false(getFrame().includes('>*'));

		receive(makeMessage({id: 'C'}, 'Another question', 4000));
		await waitFor(/>\* .*Another question/);
		t.deepEqual(
			socket.read.map(({id}) => id),
			['A', 'B'],
		);

		// The user writes while the phone checks the conversation.
		const asked = new Promise<string>(resolve => {
			socket.onOlderAsked = id => {
				resolve(id);
			};
		});
		await press(ENTER);
		await waitFor('Enter send');
		await press(':check', ENTER);
		await waitFor('Sync delayed');
		await press('Second reply', ENTER);
		await waitFor(/You +Second reply +\d\d:\d\d/);
		t.deepEqual(
			socket.read.map(({id}) => id),
			['A', 'B'],
		);
		answerCheck(await asked);
		await connector.waitForCall('seen', 2);
		t.false(getFrame().includes('Sync delayed'));
		t.deepEqual(
			socket.read.map(({id}) => id),
			['A', 'B', 'C'],
		);
		await press(ESCAPE);
		await waitFor(/> {3}.*You +Second reply/);
	},
);

test.serial(
	'opening a WhatsApp chat subscribes and typing works both ways without sending the draft',
	async t => {
		const connector = new FakeConnector();
		const {engine, getSocket, receive} = await openEngine({
			tell(news) {
				if (news.type !== 'live') return;
				const event = parseLiveEvent(news.name, news.value);
				if (event?.name === 'typing') connector.emit('typing', event.value);
			},
		});
		t.teardown(async () => engine.finish());
		const socket = getSocket();
		connector.getThreads = async () => engine.getThreads('chats', page);
		connector.getMessages = async id => engine.getMessages(id, {limit: 1});
		connector.updateTyping = async (id, action) =>
			engine.updateTyping(id, action);
		receive(makeMessage({id: 'A'}, 'Question'));
		const {waitFor, press, getFrame} = await open(t, connector, whatsapp);
		await waitFor('Question');
		t.deepEqual(socket.presence, []);
		await press(ENTER);
		await waitFor('Enter send');
		t.deepEqual(socket.presence, [['subscribe', anna]]);
		socket.emit('presence.update', {
			id: anna,
			presences: {[anna]: {lastKnownPresence: 'composing'}},
		});
		await waitFor('typing...');
		await press('a', 'b', 'c');
		await waitFor(/typing\.{3} .+You are typing\.{3}/);
		t.deepEqual(socket.presence, [
			['subscribe', anna],
			['composing', anna],
		]);
		t.deepEqual(socket.sent, []);
		await press(ENTER);
		await connector.waitForCall(`send ${anna} abc`);
		t.false(getFrame().includes('You are typing...'));
		t.true(getFrame().includes('typing...'));
		t.deepEqual(socket.presence.at(-1), ['paused', anna]);
		socket.emit('presence.update', {
			id: anna,
			presences: {[anna]: {lastKnownPresence: 'available'}},
		});
		await waitFor(/^(?![^]*typing\.{3})/);
	},
);
