/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	anna,
	annaHidden,
	bruno,
	brunoHidden,
	inChat,
	makeMessage,
	makeSavedChat,
	openEngine,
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
