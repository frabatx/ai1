/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {proto, WAMessageStubType, type WAMessage} from 'baileys';
import {
	anna,
	annaHidden,
	bruno,
	group,
	makeMessage,
	me,
	openEngine,
} from './_whatsapp.js';

const page = {limit: 50, isNextPage: false};
const {ON_DEMAND} = proto.HistorySync.HistorySyncType;
const {COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY: END} =
	proto.Conversation.EndOfHistoryTransferType;

type Opened = Awaited<ReturnType<typeof openEngine>>;

/** @param id - of what was asked for */
const give = (
	{getSocket}: Opened,
	messages: WAMessage[],
	id?: string,
	chatId = anna,
) => {
	getSocket().emit('messaging-history.set', {
		chats: [{id: chatId, endOfHistoryTransferType: END}],
		contacts: [],
		messages,
		syncType: ON_DEMAND,
		peerDataRequestSessionId: id,
	});
};

/** What happens between the question and the answer, which has this message */
const answerAfter = (
	opened: Opened,
	late: WAMessage[],
	happen: () => void,
	chatId = anna,
) => {
	opened.getSocket().onOlderAsked = id => {
		happen();
		give(opened, late, id, chatId);
	};
};

const takeBack = (
	{getSocket}: Opened,
	id: string,
	from: Record<string, unknown> = {},
) => {
	getSocket().emit('messages.update', [
		{
			key: {id, remoteJid: anna, fromMe: false, ...from},
			update: {message: null, messageStubType: WAMessageStubType.REVOKE},
		},
	]);
};

const getTexts = async (opened: Opened, chatId = anna) => {
	const {engine, getSocket} = opened;
	// There is nothing else on the phone
	getSocket().onOlderAsked ??= id => {
		give(opened, [], id, chatId);
	};

	const {messages} = await engine.getMessages(chatId, {limit: 20});
	return messages.map(message => 'text' in message && message.text);
};

const old = makeMessage({id: 'OLD'}, 'Taken back', 1);

test('what was taken back does not come again with an answer that was late', async t => {
	const ways: ReadonlyArray<[string, (opened: Opened) => void]> = [
		[
			'by who wrote it',
			opened => {
				takeBack(opened, 'OLD');
			},
		],
		[
			'on the phone, only here',
			({getSocket}) => {
				const keys = [{id: 'OLD', remoteJid: anna, fromMe: false}];
				getSocket().emit('messages.delete', {keys});
			},
		],
	];
	for (const [name, takeAway] of ways) {
		for (const isHere of [true, false]) {
			// eslint-disable-next-line no-await-in-loop -- one after the other
			const opened = await openEngine();
			if (isHere) opened.receive(old);
			opened.receive(makeMessage({id: 'NEW'}, 'Still there', 5));
			answerAfter(opened, [old], () => {
				takeAway(opened);
			});
			// eslint-disable-next-line no-await-in-loop -- as above
			t.deepEqual(await getTexts(opened), ['Still there'], `${name}`);
			// Not even much later, or as something new
			give(opened, [old]);
			opened.receive(old);
			// eslint-disable-next-line no-await-in-loop -- as above
			t.deepEqual(await getTexts(opened), ['Still there'], `${name}`);
			t.is(opened.getLive('message').length, isHere ? 2 : 1, `${name}`);
			// eslint-disable-next-line no-await-in-loop -- as above
			const {threads} = await opened.engine.getThreads('chats', page);
			t.is(threads.length, 1);
		}
	}
});

test('nor does what was sent from here and taken back', async t => {
	const opened = await openEngine();
	opened.receive(makeMessage({id: 'NEW'}, 'Still there', 5));
	const id = await opened.engine.sendText(anna, 'Wrong', {sendingId: '1'});
	const {messageId = ''} = opened.getSocket().asked[0]!;
	await opened.engine.unsend(anna, id);
	give(opened, [makeMessage({id: messageId, fromMe: true}, 'Wrong', 6)]);
	t.deepEqual(await getTexts(opened), ['Still there']);
});

test('nor with the other id of the same person', async t => {
	const opened = await openEngine();
	opened.receive(old, makeMessage({id: 'NEW'}, 'Still there', 5));
	takeBack(opened, 'OLD');
	opened.getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	give(opened, [
		makeMessage({id: 'OLD', remoteJid: annaHidden}, 'Taken back', 1),
	]);
	t.deepEqual(await getTexts(opened), ['Still there']);

	// Also if it came there before the two chats became one
	const other = await openEngine();
	other.receive(old, makeMessage({id: 'NEW'}, 'Still there', 5));
	takeBack(other, 'OLD');
	other.receive(
		makeMessage({id: 'OLD', remoteJid: annaHidden}, 'Taken back', 1),
	);
	other.getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	t.deepEqual(await getTexts(other), ['Still there']);
});

test('only who can take it back does', async t => {
	const opened = await openEngine();
	const participants = [
		{id: me},
		{id: anna},
		{id: bruno, admin: 'admin' as const},
	];
	const {getSocket} = opened;
	getSocket().emit('groups.upsert', [
		{id: group, subject: 'Trip', owner: undefined, participants},
	]);
	const from = {remoteJid: group, participant: anna};
	const byAnna = (id: string, seconds: number) =>
		makeMessage({id, ...from}, id, seconds);
	const byBruno = makeMessage(
		{id: 'BRUNO', remoteJid: group, participant: bruno},
		'BRUNO',
		2,
	);
	opened.receive(byAnna('NEW', 5));
	answerAfter(
		opened,
		[byAnna('ANNA', 3), byBruno, byAnna('ANNA-TOO', 1)],
		() => {
			// Who runs the group can, and the others cannot
			takeBack(opened, 'ANNA', {remoteJid: group, participant: bruno});
			takeBack(opened, 'BRUNO', {remoteJid: group, participant: anna});
			takeBack(opened, 'ANNA-TOO', {remoteJid: group, participant: undefined});
		},
		group,
	);
	t.deepEqual(await getTexts(opened, group), ['ANNA-TOO', 'BRUNO', 'NEW']);
});

test('who runs a group can take back also what is of someone else', async t => {
	const opened = await openEngine();
	const {getSocket, engine} = opened;
	const participants = [
		{id: me, admin: 'admin' as const},
		{id: anna},
		{id: bruno, admin: 'admin' as const},
	];
	getSocket().emit('groups.upsert', [
		{id: group, subject: 'Trip', owner: undefined, participants},
	]);
	opened.receive(
		makeMessage({id: 'A', remoteJid: group, participant: anna}, 'One', 1),
		makeMessage({id: 'B', remoteJid: group, participant: anna}, 'Two', 2),
	);
	await engine.sendText(group, 'Mine', {sendingId: '1'});
	const {messageId = ''} = getSocket().asked[0]!;
	// WhatsApp says who takes it back, and not whose it was
	takeBack(opened, messageId, {remoteJid: group, participant: bruno});
	takeBack(opened, 'A', {remoteJid: group, participant: me, fromMe: true});
	t.deepEqual(await getTexts(opened, group), ['Two']);
});

test('a chat that was emptied does not come back with old answers', async t => {
	const opened = await openEngine();
	const {getSocket, receive} = opened;
	receive(old, makeMessage({id: 'LAST'}, 'The last one', 5));
	const older = makeMessage({id: 'OLDER'}, 'Even before', 0);
	answerAfter(opened, [old, older], () => {
		getSocket().emit('messages.delete', {jid: anna, all: true});
	});
	t.deepEqual(await getTexts(opened), []);
	give(opened, [makeMessage({id: 'LAST'}, 'The last one', 5)]);
	t.deepEqual(await getTexts(opened), []);
	receive(makeMessage({id: 'NEW'}, 'Hello again', 9));
	t.deepEqual(await getTexts(opened), ['Hello again']);
});

test('nor does one that was deleted, until someone writes there', async t => {
	const opened = await openEngine();
	const {getSocket, receive, engine} = opened;
	receive(
		makeMessage({id: 'LAST'}, 'The last one', 5),
		makeMessage({id: 'B', remoteJid: bruno}, 'Someone else', 1),
	);
	const getIds = async () => {
		const {threads} = await engine.getThreads('chats', page);
		return threads.map(({id}) => id);
	};

	answerAfter(opened, [old], () => {
		getSocket().emit('chats.delete', [anna]);
	});
	await t.throwsAsync(getTexts(opened), {message: 'gone'});
	t.deepEqual(await getIds(), [bruno]);
	give(opened, [makeMessage({id: 'LAST'}, 'The last one', 5)]);
	t.deepEqual(await getIds(), [bruno]);
	receive(makeMessage({id: 'AGAIN'}, 'Are you there?', 10));
	t.deepEqual(await getIds(), [anna, bruno]);
});

test('what was corrected before it came is as it was corrected', async t => {
	const opened = await openEngine();
	const {getSocket, receive, engine} = opened;
	receive(makeMessage({id: 'NEW'}, 'Still there', 5));
	const correct = (text: string, from: Record<string, unknown> = {}) => {
		getSocket().emit('messages.update', [
			{
				key: {id: 'OLD', remoteJid: anna, fromMe: false, ...from},
				update: {
					message: {editedMessage: {message: {conversation: text}}},
				},
			},
		]);
	};

	answerAfter(opened, [makeMessage({id: 'OLD'}, 'Wrogn', 1)], () => {
		correct('Almost');
		correct('Wrong');
		// Only who wrote it can
		correct('Not mine', {fromMe: true});
	});
	t.deepEqual(await getTexts(opened), ['Wrong', 'Still there']);
	const {messages} = await engine.getMessages(anna, {limit: 2});
	t.deepEqual(
		messages.map(({isEdited}) => isEdited),
		[true, undefined],
	);
});

test('a removal before the first message still counts', async t => {
	const opened = await openEngine();
	takeBack(opened, 'OLD');
	opened.receive(old, makeMessage({id: 'NEW'}, 'Still there', 5));
	t.deepEqual(await getTexts(opened), ['Still there']);
});

test('deleting a chat cancels old answers also if someone writes again at once', async t => {
	const opened = await openEngine();
	opened.receive(makeMessage({id: 'LAST'}, 'Gone', 5));
	answerAfter(opened, [old], () => {
		opened.getSocket().onOlderAsked = id => {
			give(opened, [], id);
		};

		opened.getSocket().emit('chats.delete', [anna]);
		opened.receive(makeMessage({id: 'NEW'}, 'After', 8));
	});
	t.deepEqual(await getTexts(opened), ['After']);
});

test('emptying a chat forgets what was still to read outside memory', async t => {
	const first = await openEngine();
	first.receive(old, makeMessage({id: 'LAST'}, 'Gone', 5));
	await first.engine.finish();
	const last = first.saved.findLast(change => change.chats);
	const chats = JSON.parse(String(last?.chats)) as unknown[];
	const opened = await openEngine({chats});
	opened.getSocket().emit('messages.delete', {jid: anna, all: true});
	give(opened, [old]);
	opened.receive(makeMessage({id: 'NEW'}, 'After', 8));
	t.deepEqual(await getTexts(opened), ['After']);
});
