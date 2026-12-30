/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {proto} from 'baileys';
import {
	anna,
	annaHidden,
	bruno,
	brunoHidden,
	group,
	inChat,
	makeBoom,
	makeMessage,
	makeSavedChat,
	openEngine,
	settle,
	mineIn,
} from './_whatsapp.js';

const page = {limit: 50, isNextPage: false};
const options = {sendingId: '1'};

type Opened = Awaited<ReturnType<typeof openEngine>>;

/** What the app keeps when it closes, to open it again */
async function close({engine, saved}: Opened): Promise<unknown[]> {
	await engine.finish();
	const {chats} = saved.findLast(change => change.chats !== undefined)!;
	return JSON.parse(String(chats)) as unknown[];
}

/** What is there if the app ends now, without closing */
const getKept = ({saved}: Opened): unknown[] => {
	const last = saved.findLast(change => change.chats !== undefined);
	return JSON.parse(String(last?.chats ?? '[]')) as unknown[];
};

/** Someone else has the number of Anna now, and writes */
const fromBruno = (id: string, seconds: number) =>
	makeMessage(
		{id, remoteJid: anna, remoteJidAlt: brunoHidden},
		'From Bruno',
		seconds,
	);

const getTo = ({getSocket}: Opened) => getSocket().sent.map(({to}) => to);

/** The user of an id, as the library writes it among its keys */
const getUser = (jid: string) => jid.split('@')[0]!;

test('a number that passes to someone else after the app is closed', async t => {
	const first = await openEngine();
	// Known by number, and only later by the other id
	first.receive(makeMessage({id: 'A'}, 'From Anna', 1));
	const [{threadId}] = first.getLive('message') as [{threadId: string}];
	first.getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	const chats = await close(first);

	const {engine, receive, getSocket} = await openEngine({chats});
	getSocket().emit('lid-mapping.update', {lid: brunoHidden, pn: anna});
	receive(
		makeMessage(
			{id: 'B', remoteJid: anna, remoteJidAlt: brunoHidden},
			'From Bruno',
			5,
		),
	);
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads.length, 2);
	await engine.sendText(threadId, 'For Anna', options);
	t.is(getSocket().sent[0]!.to, annaHidden);
	const other = threads.find(({id}) => id !== threadId)!;
	await engine.sendText(other.id, 'For Bruno', {sendingId: '2'});
	t.is(getSocket().sent[1]!.to, brunoHidden);
	// Two chats that look the same are how one writes to the wrong person
	t.not(threads[0]!.title, threads[1]!.title);
});

test('who someone is, is kept as soon as the library knows it', async t => {
	const first = await openEngine();
	first.receive(makeMessage({id: 'A'}, 'From Anna', 1));
	// It asks the servers on its own, and says nothing
	await first.getSocket().options.auth.keys.set({
		'lid-mapping': {
			[getUser(anna)]: getUser(annaHidden),
			[`${getUser(annaHidden)}_reverse`]: getUser(anna),
		},
	});
	const chats = await close(first);

	const {engine, getSocket} = await openEngine({chats});
	await getSocket().options.auth.keys.set({
		'lid-mapping': {[getUser(anna)]: getUser(brunoHidden)},
	});
	await engine.sendText(anna, 'For Anna', options);
	t.is(getSocket().sent[0]!.to, annaHidden);
});

test('what the library knew when the app was closed counts too', async t => {
	const {engine, getSocket} = await openEngine({
		chats: [
			makeSavedChat(anna, 'A', 1, {jids: [anna, annaHidden]}),
			makeSavedChat(brunoHidden, 'B', 2),
		],
		keys: [
			[`lid-mapping/${getUser(anna)}`, JSON.stringify(getUser(brunoHidden))],
		],
	});
	await engine.sendText(anna, 'For Anna', options);
	await engine.sendText(brunoHidden, 'For Bruno', {sendingId: '2'});
	t.deepEqual(
		getSocket().sent.map(({to}) => to),
		[annaHidden, brunoHidden],
	);
});

test('when it is not clear who it is nothing leaves', async t => {
	const first = await openEngine();
	const {receive, getSocket, engine} = first;
	receive(
		// Of her only the number is known
		makeMessage({id: 'A'}, 'From Anna', 1),
		makeMessage(
			{id: 'B', remoteJid: brunoHidden, remoteJidAlt: bruno},
			'From Bruno',
			2,
		),
	);
	// He changed number, and the new one was hers
	getSocket().emit('lid-mapping.update', {lid: brunoHidden, pn: anna});
	const check = async ({engine, getSocket}: Opened) => {
		await t.throwsAsync(engine.sendText(anna, 'For Anna', options), {
			message: 'unclear',
		});
		await engine.sendText(brunoHidden, 'For Bruno', {sendingId: '2'});
		t.deepEqual(
			getSocket().sent.map(({to}) => to),
			[brunoHidden],
		);
	};

	await t.throwsAsync(engine.sendReaction(anna, inChat(anna, 'A'), '👍'), {
		message: 'unclear',
	});
	await check(first);
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads.length, 2);
	t.is(new Set(threads.map(({title}) => title)).size, 2);
	// Nor after the app is closed, until something new is known
	const chats = await close(first);
	await check(await openEngine({chats}));
});

test('it writes to the person, not to the number, once both are known', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A', remoteJid: anna, remoteJidAlt: annaHidden}, 'Hi', 1),
	);
	const {threads} = await engine.getThreads('chats', page);
	const {id} = threads[0]!;
	// The receipts go where the message came from, which is still theirs
	await engine.markAsSeen(id, inChat(id, 'A'));
	t.is(getSocket().read[0]!.remoteJid, anna);
	await engine.sendText(id, 'Hello', {
		sendingId: '1',
		replyToId: inChat(id, 'A'),
	});
	const [sent] = getSocket().sent;
	t.is(sent!.to, annaHidden);
	t.falsy(sent!.message.extendedTextMessage?.contextInfo?.remoteJid);
	await engine.sendReaction(id, inChat(id, 'A'), '👍');
	t.is(
		getSocket().sent[1]!.message.reactionMessage?.key?.remoteJid,
		annaHidden,
	);
});

test('a receipt does not go to who took over the number', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A', remoteJid: anna, remoteJidAlt: annaHidden}, 'Hi', 1),
	);
	const [{threadId, id}] = getLiveIds(await engine.getThreads('chats', page));
	getSocket().emit('lid-mapping.update', {lid: brunoHidden, pn: anna});
	await engine.markAsSeen(threadId, id);
	t.is(getSocket().read[0]!.remoteJid, annaHidden);
});

const getLiveIds = ({
	threads,
}: Awaited<ReturnType<Opened['engine']['getThreads']>>) => {
	const {id: threadId, lastMessage} = threads[0]!;
	return [{threadId, id: lastMessage!.id}] as const;
};

test('two chats that became one stay with the same person after a restart', async t => {
	const first = await openEngine();
	first.receive(
		makeMessage({id: 'A'}, 'By number', 1),
		makeMessage({id: 'B', remoteJid: annaHidden}, 'By the other id', 2),
	);
	// Then it is known that they are both hers
	first.getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	await settle();
	first.receive(fromBruno('C', 3));
	await settle();
	await first.engine.sendText(anna, 'Before', options);
	t.deepEqual(getTo(first), [annaHidden]);

	// The process ends without saying anything, and the screen has the same ids
	for (const id of [anna, annaHidden]) {
		// eslint-disable-next-line no-await-in-loop -- one app at a time
		const second = await openEngine({chats: getKept(first)});
		// eslint-disable-next-line no-await-in-loop -- one app at a time
		await second.engine.sendText(id, 'After', {sendingId: '2'});
		t.deepEqual(getTo(second), [annaHidden]);
	}

	await first.engine.finish();
});

test('who a chat is with is kept at once, and before the number passes', async t => {
	const first = await openEngine();
	first.receive(makeMessage({id: 'A'}, 'From Anna', 1));
	await settle();
	t.like(getKept(first), {0: {id: anna, jids: [anna]}, length: 1});
	first.getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	await settle();
	t.like(getKept(first), {0: {id: anna, jids: [annaHidden, anna]}});

	// The process ends now, and what it finds the next time is of someone else
	const second = await openEngine({
		chats: getKept(first),
		keys: [
			[`lid-mapping/${getUser(anna)}`, JSON.stringify(getUser(brunoHidden))],
		],
	});
	await second.engine.sendText(anna, 'For Anna', options);
	t.deepEqual(getTo(second), [annaHidden]);
	await first.engine.finish();
});

test('a chat just opened is still with the same person after a restart', async t => {
	const first = await openEngine();
	first.getSocket().emit('contacts.upsert', [{id: anna, name: 'Anna'}]);
	const [{id}] = (await first.engine.searchPeople('Anna')) as [{id: string}];
	// Nothing was ever written there
	await first.engine.getMessages(id, {limit: 10});
	first.getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	await settle();

	const second = await openEngine({chats: getKept(first)});
	second.receive(fromBruno('B', 2));
	// It is not in the list, which has only what was written
	const {threads} = await second.engine.getThreads('chats', page);
	t.deepEqual(
		threads.map(thread => thread.id),
		[brunoHidden],
	);
	await second.engine.sendText(id, 'For Anna', options);
	t.deepEqual(getTo(second), [annaHidden]);
	await first.engine.finish();
});

test('an id nobody can explain anymore is not of who has the number', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(fromBruno('B', 1));
	// The screen has it from before a restart: it was given for someone else
	for (const attempt of [
		async () => engine.sendText(anna, 'For Anna', options),
		async () => engine.openPerson(anna),
		async () => engine.getMessages(anna, {limit: 10}),
	]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await t.throwsAsync(attempt(), {message: 'unclear'});
	}

	t.deepEqual(getSocket().sent, []);
	// While nothing says that the number was of others it is only a number
	await engine.sendText(bruno, 'Hi', options);
	t.is(getSocket().sent[0]!.to, bruno);
});

test('a late confirmation goes in the chat where the message was written', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket, getLive} = opened;
	receive(makeMessage({id: 'A'}, 'From Anna', 1));
	getSocket().sendError = makeBoom(408);
	await t.throwsAsync(engine.sendText(anna, 'For Anna', options), {
		message: 'uncertain',
	});
	getSocket().sendError = undefined;
	getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	receive(fromBruno('B', 5));
	const before = getLive('message').length;

	const {messageId} = getSocket().asked[0]!;
	getSocket().emit('messages.update', [
		{key: {remoteJid: anna, id: messageId, fromMe: true}, update: {status: 2}},
	]);
	t.like(getLive('message').slice(before), {
		0: {threadId: anna, text: 'For Anna'},
		length: 1,
	});
	t.is(
		await engine.getMessage(brunoHidden, mineIn(brunoHidden, messageId!)),
		undefined,
	);
});

test('what was sent stays in its chat if the number passes in the meantime', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, 'From Anna', 1));
	getSocket().onSend = () => {
		getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
		receive(fromBruno('B', 5));
	};

	const id = await engine.sendText(anna, 'For Anna', options);
	t.true(id.startsWith(mineIn(anna, '')));
	t.truthy(await engine.getMessage(anna, id));
	t.is(await engine.getMessage(brunoHidden, id), undefined);
});

test('an old message does not say who has the number today', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket, getLive} = opened;
	receive(
		makeMessage({id: 'A', remoteJid: anna, remoteJidAlt: annaHidden}, 'Hi', 1),
		fromBruno('B', 5),
	);
	const old = makeMessage(
		{id: 'OLD', remoteJid: anna, remoteJidAlt: annaHidden},
		'Long ago',
		-100,
	);
	const {ON_DEMAND} = proto.HistorySync.HistorySyncType;
	getSocket().emit('messaging-history.set', {
		chats: [],
		contacts: [{id: anna, lid: annaHidden, name: 'Anna'}],
		messages: [old],
		lidPnMappings: [{lid: annaHidden, pn: anna}],
		syncType: ON_DEMAND,
	});
	// The library keeps what is in the history on its own
	await getSocket().options.auth.keys.set({
		'lid-mapping': {[getUser(anna)]: getUser(annaHidden)},
	});
	getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});

	// Without the other id, as it can come
	receive(makeMessage({id: 'B2'}, 'Bruno again', 6));
	t.is(getLive('message').at(-1)!.threadId, brunoHidden);
	await engine.sendText(brunoHidden, 'For Bruno', options);
	await engine.sendText(annaHidden, 'For Anna', {sendingId: '2'});
	t.deepEqual(getTo(opened), [brunoHidden, annaHidden]);
	// It does say who wrote it, and who has that name
	t.truthy(await engine.getMessage(annaHidden, inChat(annaHidden, 'OLD')));
	const {threads} = await engine.getThreads('chats', page);
	const titles = new Map(threads.map(({id, title}) => [id, title]));
	t.is(titles.get(annaHidden), 'Anna');
	t.not(titles.get(brunoHidden), 'Anna');
});

test('the older messages of a chat are there also by the old number', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A', remoteJid: anna, remoteJidAlt: annaHidden}, 'Hi', 1),
		fromBruno('B', 5),
	);
	const {ON_DEMAND} = proto.HistorySync.HistorySyncType;
	getSocket().onOlderAsked = id => {
		getSocket().emit('messaging-history.set', {
			chats: [
				{
					id: anna,
					endOfHistoryTransferType:
						proto.Conversation.EndOfHistoryTransferType
							.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
				},
			],
			contacts: [],
			messages: [makeMessage({id: 'OLD'}, 'Long ago', -100)],
			syncType: ON_DEMAND,
			peerDataRequestSessionId: id,
		});
	};

	const {messages} = await engine.getMessages(annaHidden, {limit: 10});
	t.deepEqual(
		messages.map(({id, userId}) => [id, userId]),
		[
			[inChat(annaHidden, 'OLD'), annaHidden],
			[inChat(annaHidden, 'A'), annaHidden],
		],
	);
	getSocket().onOlderAsked = undefined;
	const page = await engine.getMessages(brunoHidden, {limit: 1});
	t.deepEqual(
		page.messages.map(({id}) => id),
		[inChat(brunoHidden, 'B')],
	);
});

test('in a group too an old message is not of who has the number now', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A', remoteJid: anna, remoteJidAlt: annaHidden}, 'Hi', 1),
		fromBruno('B', 5),
		makeMessage({id: 'G', remoteJid: group, participant: anna}, 'Now', 6),
	);
	getSocket().emit('messaging-history.set', {
		chats: [],
		contacts: [],
		messages: [
			makeMessage(
				{id: 'OLD', remoteJid: group, participant: anna},
				'Then',
				-100,
			),
		],
		syncType: proto.HistorySync.HistorySyncType.ON_DEMAND,
	});
	const {messages} = await engine.getMessages(group, {limit: 2});
	t.is(messages.find(({id}) => id.endsWith('/G'))!.userId, brunoHidden);
	const old = messages.find(({id}) => id.endsWith('/OLD'))!;
	t.not(old.userId, brunoHidden);
	// It can be of either of them: nothing leaves from there
	await t.throwsAsync(engine.sendText(old.userId, 'Hi', options), {
		message: 'unclear',
	});
});

test('a number can come back to who had it, when they write', async t => {
	const opened = await openEngine();
	const {engine, receive, getLive} = opened;
	receive(
		makeMessage({id: 'A', remoteJid: anna, remoteJidAlt: annaHidden}, 'Hi', 1),
		fromBruno('B', 5),
		makeMessage({id: 'A2', remoteJid: anna, remoteJidAlt: annaHidden}, 'Me', 9),
		makeMessage({id: 'A3'}, 'Without the other id', 10),
	);
	t.deepEqual(
		getLive('message').map(({threadId}) => threadId),
		[annaHidden, brunoHidden, annaHidden, annaHidden],
	);
	await engine.sendText(brunoHidden, 'For Bruno', options);
	t.deepEqual(getTo(opened), [brunoHidden]);
});

test('who writes from a number that was of others has a chat of their own', async t => {
	const first = await openEngine();
	first.receive(makeMessage({id: 'A'}, 'From Anna', 1));
	const socket = first.getSocket();
	socket.emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	// Someone who never wrote has it: it is all that is known of them
	socket.emit('lid-mapping.update', {lid: brunoHidden, pn: anna});
	await settle();
	for (const chats of [undefined, getKept(first)]) {
		// eslint-disable-next-line no-await-in-loop -- one app at a time
		const opened = chats ? await openEngine({chats}) : first;
		opened.receive(makeMessage({id: 'B'}, 'From the number', 5));
		const {threadId} = opened.getLive('message').at(-1)!;
		t.not(threadId, anna);
		// eslint-disable-next-line no-await-in-loop -- one app at a time
		await opened.engine.sendText(threadId, 'Answer', options);
		// eslint-disable-next-line no-await-in-loop -- one app at a time
		await opened.engine.sendText(anna, 'For Anna', {sendingId: '2'});
		t.deepEqual(getTo(opened), [anna, annaHidden]);
		// And it is one with theirs once it is known who they are
		opened.receive(fromBruno('B2', 6));
		// eslint-disable-next-line no-await-in-loop -- one app at a time
		await opened.engine.sendText(threadId, 'Again', {sendingId: '3'});
		t.is(getTo(opened).at(-1), brunoHidden);
	}
});

test('who writes can still correct and take back once two chats are one', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A'}, 'By number', 1),
		makeMessage({id: 'B', remoteJid: annaHidden}, 'By the other id', 2),
	);
	getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	const key = {remoteJid: annaHidden, id: 'A', fromMe: false};
	getSocket().emit('messages.update', [
		{key, update: {message: null, messageStubType: 1, key}},
	]);
	t.is(await engine.getMessage(annaHidden, inChat(annaHidden, 'A')), undefined);
	t.truthy(await engine.getMessage(annaHidden, inChat(annaHidden, 'B')));
});

test('a late update cannot give a number back to its former owner', async t => {
	const opened = await openEngine();
	const {engine, receive, getSocket, getLive} = opened;
	const key = {
		id: 'A',
		remoteJid: anna,
		remoteJidAlt: annaHidden,
		fromMe: false,
	};
	receive(makeMessage(key, 'Before', 1), fromBruno('B', 5));
	getSocket().emit('messages.update', [{key, update: {status: 4}}]);
	receive(makeMessage({id: 'NEW'}, 'From Bruno', 6));
	const {threadId} = getLive('message').at(-1)!;
	await engine.sendText(threadId, 'For Bruno', options);
	t.deepEqual(getTo(opened), [brunoHidden]);
});

test('an old message with its own hidden id goes to that person even in an answer for another', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A', remoteJidAlt: annaHidden}, 'Before', 1),
		fromBruno('B', 5),
	);
	getSocket().onOlderAsked = id => {
		getSocket().emit('messaging-history.set', {
			chats: [
				{
					id: anna,
					endOfHistoryTransferType:
						proto.Conversation.EndOfHistoryTransferType
							.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
				},
			],
			contacts: [],
			messages: [
				makeMessage({id: 'OLD', remoteJidAlt: annaHidden}, 'From Anna', -1),
			],
			syncType: proto.HistorySync.HistorySyncType.ON_DEMAND,
			peerDataRequestSessionId: id,
		});
	};

	const {messages} = await engine.getMessages(brunoHidden, {limit: 5});
	t.deepEqual(
		messages.map(({id}) => id),
		[inChat(brunoHidden, 'B')],
	);
	t.truthy(await engine.getMessage(annaHidden, inChat(annaHidden, 'OLD')));
});

for (const deleted of [false, true]) {
	test(`who a draft is for survives a second restart (deleted: ${deleted})`, async t => {
		const first = await openEngine();
		first.getSocket().emit('contacts.upsert', [{id: anna, name: 'Anna'}]);
		await first.engine.getMessages(anna, {limit: 10});
		first.getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
		if (deleted) {
			first.receive(makeMessage({id: 'A'}, 'Hi'));
			first.getSocket().emit('chats.delete', [anna]);
		}

		const second = await openEngine({chats: await close(first)});
		second.receive(
			makeMessage({id: 'X', remoteJid: group, participant: bruno}, 'Hi'),
		);
		const third = await openEngine({chats: await close(second)});
		third.receive(makeMessage({id: 'NEW'}, 'From Bruno', 5));
		third.getSocket().emit('lid-mapping.update', {lid: brunoHidden, pn: anna});
		await third.engine.sendText(anna, 'Draft for Anna', options);
		t.deepEqual(getTo(third), [annaHidden]);
		await third.engine.finish();
	});
}

test('who the screen found stays the same even before the chat is opened', async t => {
	const first = await openEngine();
	const socket = first.getSocket();
	socket.emit('contacts.upsert', [{id: anna, name: 'Anna'}]);
	socket.emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	const [found] = await first.engine.searchPeople('Anna');
	await settle();
	const second = await openEngine({chats: getKept(first)});
	second.receive(makeMessage({id: 'NEW'}, 'From Bruno', 5));
	second.getSocket().emit('lid-mapping.update', {lid: brunoHidden, pn: anna});
	await second.engine.sendText(found!.id, 'For Anna', options);
	t.deepEqual(getTo(second), [annaHidden]);
});
