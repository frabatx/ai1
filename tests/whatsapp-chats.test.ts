/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import {Buffer} from 'node:buffer';
import test from 'ava';
import {proto, WAMessageStatus, type WAMessage} from 'baileys';
import type {Message} from '../source/chat/types.js';
import {parseLiveEvent} from '../source/connectors/whatsapp/protocol.js';
import {
	anna,
	annaHidden,
	bruno,
	brunoHidden,
	group,
	inChat,
	makeMessage,
	makeSavedChat,
	me,
	openEngine,
	settle,
	start,
	mineIn,
} from './_whatsapp.js';

const getText = (message: Message | undefined) =>
	message && 'text' in message ? message.text : undefined;
const page = {limit: 50, isNextPage: false};
const getTexts = (messages: readonly Message[]) =>
	messages.map(message => getText(message));

test('the same person, called in two ways, has one chat', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, 'By number', 1));
	receive(
		makeMessage(
			{id: 'B', remoteJid: annaHidden, remoteJidAlt: anna},
			'By the other id',
			2,
		),
	);
	getSocket().emit('contacts.upsert', [{id: anna, name: 'Anna'}]);

	const {threads} = await engine.getThreads('chats', page);
	t.is(threads.length, 1);
	t.is(threads[0]!.title, 'Anna');
	const {messages} = await engine.getMessages(threads[0]!.id, {limit: 2});
	t.deepEqual(getTexts(messages), ['By number', 'By the other id']);
	// The answer goes where the last message came from
	await engine.sendText(threads[0]!.id, 'Hello', {sendingId: '1'});
	t.is(getSocket().sent[0]!.to, annaHidden);
});

test('two chats that turn out to be with the same person become one', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'One', 1));
	receive(makeMessage({id: 'B', remoteJid: annaHidden}, 'Two', 2));
	const before = await engine.getThreads('chats', page);
	t.is(before.threads.length, 2);

	getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads.length, 1);
	t.is(getLive('incomplete').length, 1);
	// Whichever id the screen still has
	for (const {id} of before.threads) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const {messages} = await engine.getMessages(id, {limit: 2});
		t.deepEqual(getTexts(messages), ['One', 'Two']);
	}
});

test('a number that passes to someone else does not take the chat with it', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'A', remoteJid: annaHidden, remoteJidAlt: anna}, 'Me'),
	);
	const {threads} = await engine.getThreads('chats', page);
	const {id} = threads[0]!;
	// Now the number is of someone else
	getSocket().emit('lid-mapping.update', {lid: brunoHidden, pn: anna});
	receive(
		makeMessage(
			{id: 'B', remoteJid: brunoHidden, remoteJidAlt: anna},
			'Someone new',
			5,
		),
	);

	const {messages} = await engine.getMessages(id, {limit: 1});
	t.deepEqual(getTexts(messages), ['Me']);
	await engine.sendText(id, 'Only for the first one', {sendingId: '1'});
	t.is(getSocket().sent[0]!.to, annaHidden);
});

test('names: contacts first, then the one they gave themselves, then the number', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi', 0));
	const getTitle = async () => {
		const {threads} = await engine.getThreads('chats', page);
		return threads[0]!.title;
	};

	t.is(await getTitle(), '+15550100001');
	receive(makeMessage({id: 'B'}, 'Hi', 1, {pushName: 'Annie'}));
	t.is(await getTitle(), '~Annie');
	getSocket().emit('contacts.update', [{id: anna, name: 'Anna Example'}]);
	t.is(await getTitle(), 'Anna Example');
	t.is(getLive('thread').at(-1)!.title, 'Anna Example');
});

test('a late contact name fixes the author, quotes and group list already shown', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	const socket = getSocket();
	socket.emit('groups.update', [
		{id: group, participants: [{id: annaHidden}, {id: bruno}]},
	]);
	receive(
		makeMessage({id: 'A', remoteJid: group, participant: annaHidden}, 'One'),
		makeMessage(
			{id: 'B', remoteJid: group, participant: bruno},
			{
				extendedTextMessage: {
					text: 'Two',
					contextInfo: {
						participant: annaHidden,
						stanzaId: 'A',
						quotedMessage: {conversation: 'One'},
					},
				},
			},
			1,
		),
	);
	await engine.getThreads('chats', page);
	t.is(getLive('message')[0]!.username, 'Unknown number');
	socket.emit('contacts.update', [{id: anna, name: 'Anna'}]);
	receive(
		makeMessage(
			{
				id: 'C',
				remoteJid: group,
				participant: anna,
				participantAlt: annaHidden,
			},
			'Three',
			2,
		),
	);
	await settle();
	const changes = getLive('change');
	t.like(
		changes.find(({id}) => id === inChat(group, 'A')),
		{username: 'Anna', userId: annaHidden},
	);
	t.like(
		changes.find(({id}) => id === inChat(group, 'B')),
		{userId: bruno, repliedTo: {username: 'Anna', userId: annaHidden}},
	);
	t.is(getLive('thread').at(-1)?.users[0]?.username, 'Anna');
	t.is(getLive('message').at(-1)?.username, 'Anna');
	t.is(getLive('message').length, 3);
});

test('a profile name received with a later group message also fixes earlier labels', async t => {
	const {receive, getLive} = await openEngine();
	const key = {remoteJid: group, participant: annaHidden};
	receive(makeMessage({...key, id: 'A'}, 'One'));
	receive(makeMessage({...key, id: 'B'}, 'Two', 1, {pushName: 'Annie'}));
	await settle();
	t.like(getLive('change')[0], {id: inChat(group, 'A'), username: '~Annie'});
});

test('a tag uses the current hidden address and survives quoting another message', async t => {
	const {engine, receive, getSocket} = await openEngine();
	const socket = getSocket();
	socket.emit('groups.update', [
		{id: group, participants: [{id: anna}, {id: bruno}]},
	]);
	receive(makeMessage({id: 'A', remoteJid: group, participant: bruno}, 'One'));
	socket.emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	await engine.sendText(group, '👋 @Anna and @Anna', {
		sendingId: '111',
		replyToId: inChat(group, 'A'),
		mentions: [
			{userId: anna, offset: 3, length: 5},
			{userId: anna, offset: 13, length: 5},
		],
	});
	const sent = socket.sent[0]!.message.extendedTextMessage!;
	t.is(sent.text, '👋 @900000000001 and @900000000001');
	t.deepEqual(sent.contextInfo?.mentionedJid, [annaHidden]);
	t.is(sent.contextInfo?.stanzaId, 'A');
	t.is(sent.contextInfo?.participant, bruno);
	await t.throwsAsync(
		engine.sendText(group, '@Other', {
			sendingId: '112',
			mentions: [{userId: brunoHidden, offset: 0, length: 6}],
		}),
	);
	t.is(socket.sent.length, 1);
});

test('a participant on the envelope gets the name from the group without gaining edit rights', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(
		makeMessage({id: 'A', remoteJid: group}, 'First', 1, {
			participant: annaHidden,
		}),
	);
	getSocket().emit('groups.update', [
		{
			id: group,
			participants: [{id: annaHidden, phoneNumber: anna, name: 'Anna'}],
		},
	]);
	await settle();
	t.like(getLive('change')[0], {userId: annaHidden, username: 'Anna'});
	getSocket().emit('messages.update', [
		{
			key: {id: 'A', remoteJid: group, participant: annaHidden, fromMe: false},
			update: {message: null},
		},
	]);
	const {messages} = await engine.getMessages(group, {limit: 1});
	t.is(getText(messages[0]), 'First');
});

test('pinned, muted and archived chats, and those that are not chats', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(
		makeMessage({id: 'A'}, 'First', 1),
		makeMessage({id: 'B', remoteJid: bruno}, 'Second', 2),
		makeMessage({id: 'C', remoteJid: group, participant: anna}, 'Third', 3),
		makeMessage(
			{id: 'D', remoteJid: 'status@broadcast', participant: anna},
			'No',
		),
		makeMessage({id: 'E', remoteJid: '1@newsletter'}, 'No'),
	);
	getSocket().emit('chats.update', [
		{id: anna, pinned: 1, muteEndTime: -1},
		{id: group, archived: true},
	]);
	const {threads} = await engine.getThreads('chats', page);
	t.deepEqual(
		threads.map(({id, isPinned, muted}) => [id, isPinned, muted]),
		[
			[anna, true, true],
			[bruno, undefined, false],
		],
	);
	const archived = await engine.getThreads('archived', page);
	t.deepEqual(
		archived.threads.map(({id, isGroup}) => [id, isGroup]),
		[[group, true]],
	);

	// The phone takes it out of there: it is in another list
	getSocket().emit('chats.update', [{id: group, archived: false}]);
	t.deepEqual(getLive('incomplete'), [group]);
});

test('pages go on from where they got to, without the same chat twice', async t => {
	const {engine, receive} = await openEngine();
	receive(
		makeMessage({id: 'A'}, 'First', 1),
		makeMessage({id: 'B', remoteJid: bruno}, 'Second', 2),
		makeMessage({id: 'C', remoteJid: group, participant: anna}, 'Third', 3),
	);
	const first = await engine.getThreads('chats', {limit: 1, isNextPage: false});
	t.true(first.hasMore);
	// Now it would be the second one
	receive(makeMessage({id: 'D'}, 'Again', 9));
	const second = await engine.getThreads('chats', {limit: 5, isNextPage: true});
	t.deepEqual(
		[...first.threads, ...second.threads].map(({id}) => id).sort(),
		[anna, bruno, group].sort(),
	);
	t.false(second.hasMore);
});

test('who wrote in a group, and what it answers to', async t => {
	const {engine, receive, getSocket} = await openEngine();
	getSocket().emit('contacts.upsert', [
		{id: anna, name: 'Anna'},
		{id: bruno, name: 'Bruno'},
	]);
	receive(
		makeMessage({id: 'A', remoteJid: group, participant: anna}, 'Dinner?', 1),
		makeMessage(
			{id: 'B', remoteJid: group, participant: bruno},
			{
				extendedTextMessage: {
					text: 'Yes',
					contextInfo: {
						stanzaId: 'A',
						participant: anna,
						// Who answers could change what was said
						quotedMessage: {conversation: 'Something else'},
					},
				},
			},
			2,
		),
	);
	const {messages} = await engine.getMessages(group, {limit: 2});
	t.deepEqual(
		messages.map(({username}) => username),
		['Anna', 'Bruno'],
	);
	t.like(messages[1]!.repliedTo, {
		id: inChat(group, 'A'),
		username: 'Anna',
		text: 'Dinner?',
	});
});

test('only who wrote a message can correct it', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	const key = {id: 'A', remoteJid: group, participant: anna, fromMe: false};
	receive(makeMessage(key, 'Before'));
	const edit = (participant: string, text: string) => {
		getSocket().emit('messages.update', [
			{
				key: {...key, participant},
				update: {message: {editedMessage: {message: {conversation: text}}}},
			},
		]);
	};

	edit(bruno, 'Not mine');
	t.is(getLive('change').length, 0);
	edit(anna, 'After');
	const [changed] = getLive('change');
	t.is(getText(changed), 'After');
	t.true(changed!.isEdited);
	const {messages} = await engine.getMessages(group, {limit: 1});
	t.is(getText(messages[0]), 'After');
});

test('a message is taken back by who wrote it, or by who manages the group', async t => {
	const {receive, getSocket, getLive} = await openEngine();
	getSocket().emit('groups.update', [
		{
			id: group,
			subject: 'Trip',
			participants: [{id: anna}, {id: bruno, admin: 'admin'}, {id: me}],
		},
	]);
	const revoke = (id: string, participant: string) => {
		getSocket().emit('messages.update', [
			{
				key: {id, remoteJid: group, participant, fromMe: false},
				update: {message: null},
			},
		]);
	};

	const byMe = {remoteJid: group, fromMe: true, participant: me};
	receive(
		makeMessage({id: 'A', remoteJid: group, participant: anna}, 'One', 1),
		makeMessage({id: 'B', remoteJid: group, participant: bruno}, 'Two', 2),
		makeMessage({...byMe, id: 'C'}, 'Three', 3),
	);
	revoke('B', anna);
	t.is(getLive('removal').length, 0);
	revoke('A', anna);
	revoke('C', bruno);
	t.deepEqual(
		getLive('removal').map(({messageIds}) => messageIds),
		[[inChat(group, 'A')], [mineIn(group, 'C')]],
	);
});

test('a change of a message from before is asked for again', async t => {
	const {getSocket, getLive} = await openEngine({
		chats: [makeSavedChat(anna, 'OLD')],
	});
	getSocket().emit('messages.update', [
		{key: {id: 'OLD', remoteJid: anna, fromMe: false}, update: {message: null}},
	]);
	t.deepEqual(getLive('incomplete'), [anna]);
});

test('reactions: a new one is told, one that changes is told with its message', async t => {
	const {receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A', fromMe: true}, 'Good news'));
	const react = (text: string) => {
		getSocket().emit('messages.reaction', [
			{
				key: {id: 'A', remoteJid: anna, fromMe: true},
				reaction: {text, key: {remoteJid: anna, fromMe: false}},
			},
		]);
	};

	react('👍');
	t.deepEqual(getLive('reaction'), [
		{threadId: anna, messageId: mineIn(anna, 'A'), senderId: anna, emoji: '👍'},
	]);
	react('❤️');
	t.deepEqual(getLive('change').at(-1)!.reactions, [
		{senderId: anna, emoji: '❤️'},
	]);
	react('');
	t.is(getLive('change').at(-1)!.reactions, undefined);
});

test('seen by the others: in a group only once all of them have', async t => {
	const {receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A', fromMe: true}, 'Hi'));
	const own = {id: 'A', remoteJid: anna, fromMe: true};
	getSocket().emit('messages.update', [
		{key: own, update: {status: WAMessageStatus.DELIVERY_ACK}},
	]);
	t.is(getLive('seen').length, 0);
	getSocket().emit('messages.update', [
		{key: own, update: {status: WAMessageStatus.READ}},
	]);
	t.deepEqual(getLive('seen'), [
		{threadId: anna, messageId: mineIn(anna, 'A')},
	]);

	getSocket().emit('groups.update', [
		{id: group, participants: [{id: anna}, {id: bruno}, {id: me}]},
	]);
	const inGroup = {id: 'G', remoteJid: group, fromMe: true, participant: me};
	receive(makeMessage(inGroup, 'Hi all', 1));
	const read = (userJid: string) => {
		getSocket().emit('message-receipt.update', [
			{key: inGroup, receipt: {userJid, readTimestamp: start + 5}},
		]);
	};

	read(anna);
	t.is(getLive('seen').length, 1);
	read(bruno);
	t.deepEqual(getLive('seen').at(-1), {
		threadId: group,
		messageId: mineIn(group, 'G'),
	});
});

test('what is read on the phone is read here too', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	const {threads} = await engine.getThreads('chats', page);
	t.true(threads[0]!.unread);
	getSocket().emit('chats.update', [{id: anna, unreadCount: 0}]);
	t.false(getLive('thread').at(-1)!.unread);

	getSocket().emit('chats.update', [{id: anna, unreadCount: -1}]);
	t.true(getLive('thread').at(-1)!.isMarkedUnread);
});

test('what the phone knew before does not mark as read what came after', async t => {
	let finish!: () => void;
	const {engine, receive, getSocket, connect} = await openEngine({
		isOpen: false,
	});
	const socket = getSocket();
	socket.resyncAppState = async () =>
		new Promise(resolve => {
			finish = resolve;
		});
	await connect();
	receive(makeMessage({id: 'A'}, 'New'));
	// From days ago, read again only now
	socket.emit('chats.update', [{id: anna, unreadCount: 0}]);
	socket.emit('chats.delete', [anna]);
	finish();
	await settle();
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads.length, 1);
	t.true(threads[0]!.unread);
});

test('messages that disappear do it here too', async t => {
	const {engine, receive, getLive} = await openEngine();
	const now = Math.floor(Date.now() / 1000);
	const makeShort = (id: string, seconds: number, expiration: number) =>
		makeMessage(
			{id},
			{extendedTextMessage: {text: id, contextInfo: {expiration}}},
			0,
			{messageTimestamp: now + seconds},
		);
	receive(makeShort('gone', -100, 60), makeShort('here', 1, 1));
	const {messages} = await engine.getMessages(anna, {limit: 1});
	t.deepEqual(getTexts(messages), ['here']);
	await new Promise(resolve => {
		setTimeout(resolve, 3200);
	});
	t.deepEqual(getLive('removal'), [
		{threadId: anna, messageIds: [inChat(anna, 'here')]},
	]);
});

test('on the disk: which chats and until when, never names or texts', async t => {
	const {engine, receive, getSocket, saved} = await openEngine();
	getSocket().emit('contacts.upsert', [{id: anna, name: 'Anna Example'}]);
	getSocket().emit('groups.update', [{id: group, subject: 'Secret trip'}]);
	receive(
		makeMessage({id: 'A'}, 'A very private text', 1, {pushName: 'Annie'}),
		makeMessage({id: 'B', remoteJid: group, participant: bruno}, 'More', 2),
	);
	await engine.finish();
	const text = JSON.stringify(saved);
	t.regex(text, /15550100001/);
	for (const secret of ['Anna Example', 'private', 'Annie', 'Secret', 'More']) {
		t.false(text.includes(secret), `It says ${secret}`);
	}

	const last = saved.findLast(change => change.chats !== undefined);
	const chats = JSON.parse(String(last?.chats)) as Array<
		Record<string, unknown>
	>;
	t.deepEqual(
		Object.keys(chats[0]!).sort(),
		['address', 'id', 'jids', 'last', 'missed'].sort(),
	);
	// Of what is to read, only how to name it to WhatsApp
	t.deepEqual(
		chats.map(({missed}) => missed),
		[
			[{id: 'B', participant: bruno, time: (start + 2) * 1000}],
			[{id: 'A', time: (start + 1) * 1000}],
		],
	);
});

test('a chat found again has the same things to read', async t => {
	const first = await openEngine();
	first.receive(
		makeMessage({id: 'A'}, 'Read', 1),
		makeMessage({id: 'B', remoteJid: bruno}, 'To read', 2),
	);
	await first.engine.markAsSeen(anna, inChat(anna, 'A'));
	await first.engine.finish();
	const {chats} = first.saved.findLast(change => change.chats !== undefined)!;

	const {engine} = await openEngine({
		chats: JSON.parse(String(chats)) as unknown[],
		isOpen: false,
	});
	const {threads} = await engine.getThreads('chats', page);
	t.deepEqual(
		threads.map(({id, unread}) => [id, unread]),
		[
			[bruno, true],
			[anna, false],
		],
	);
	t.is(threads[0]!.lastMessage, undefined);
	t.is(threads[0]!.lastActivity.getTime(), (start + 2) * 1000);
});

test('someone called in two ways is still one after the app is closed', async t => {
	const {engine, receive} = await openEngine({
		chats: [makeSavedChat(anna, 'OLD', 0, {jids: [anna, annaHidden]})],
	});
	receive(makeMessage({id: 'B', remoteJid: annaHidden}, 'Again', 2));
	const {threads} = await engine.getThreads('chats', page);
	t.deepEqual(
		threads.map(({id}) => id),
		[anna],
	);
});

test('searching looks in names and numbers of who is already known', async t => {
	const {engine, receive, getSocket} = await openEngine();
	getSocket().emit('contacts.upsert', [
		{id: anna, name: 'Anna Example'},
		{id: bruno, name: 'Bruno Example'},
	]);
	receive(makeMessage({id: 'A'}, 'Hi'));
	const chats = await engine.searchThreads('exam ann');
	t.deepEqual(
		chats.map(({title}) => title),
		['Anna Example'],
	);
	const people = await engine.searchPeople('example');
	t.deepEqual(people.map(({title}) => title).sort(), [
		'Anna Example',
		'Bruno Example',
	]);
	const byNumber = await engine.searchPeople('+1 555 010 0002');
	t.deepEqual(
		byNumber.map(({id}) => id),
		[bruno],
	);
	// Opened without ever writing there: there is nothing, and it is not an error
	const opened = await engine.openPerson(bruno);
	t.deepEqual(await engine.getMessages(opened.id, {limit: 20}), {
		messages: [],
		cursor: undefined,
	});
	t.is(getSocket().olderAsked.length, 0);
});

test('the names of a message cannot be anything', async t => {
	const {engine, receive} = await openEngine();
	receive(
		makeMessage({id: 'bad id'}, 'No'),
		// Too long together with the one of its chat
		makeMessage({id: 'x'.repeat(280)}, 'No'),
		makeMessage({id: 'A', remoteJid: 'a\u001B[2J@s.whatsapp.net'}, 'No'),
		makeMessage({id: 'OK'}, 'Yes'),
	);
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads.length, 1);
	const {messages} = await engine.getMessages(anna, {limit: 1});
	t.deepEqual(
		messages.map(({id}) => id),
		[inChat(anna, 'OK')],
	);
});

test('the same id in two chats is of two messages', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(
		makeMessage({id: 'SAME'}, 'From Anna', 1),
		makeMessage({id: 'SAME', remoteJid: bruno}, 'From Bruno', 2),
	);
	const [first, second] = getLive('message');
	t.not(first!.id, second!.id);
	t.is(getText(await engine.getMessage(anna, first!.id)), 'From Anna');
	t.is(getText(await engine.getMessage(bruno, second!.id)), 'From Bruno');

	// Never in a chat something said in another one
	t.is(await engine.getMessage(anna, second!.id), undefined);
	t.is(await engine.getMessage(anna, 'SAME'), undefined);
	await t.throwsAsync(
		engine.sendText(anna, 'Yes', {sendingId: '1', replyToId: second!.id}),
		{
			message: 'gone',
		},
	);
	await t.throwsAsync(engine.unsend(anna, second!.id), {message: 'gone'});
	t.is(getSocket().sent.length, 0);
});

test('an id given before knowing who someone is still works', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'By number', 1));
	const [message] = getLive('message');
	getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	t.is(getText(await engine.getMessage(annaHidden, message!.id)), 'By number');
	t.is(
		getText(await engine.getMessage(anna, inChat(annaHidden, 'A'))),
		'By number',
	);
});

test('a message that did not open is replaced only by who sent it', async t => {
	const {receive, getLive} = await openEngine();
	const closed: Partial<WAMessage> = {
		messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
		messageStubParameters: ['No session'],
	};
	const key = {id: 'A', remoteJid: group, participant: anna};
	receive(makeMessage(key, undefined, 0, closed));
	t.is(getLive('message')[0]!.itemType, 'placeholder');
	receive(makeMessage({...key, participant: bruno}, 'Fake'));
	t.is(getLive('change').length, 0);
	receive(makeMessage(key, 'Here it is'));
	t.is(getText(getLive('change')[0]), 'Here it is');
	// Only one message came
	t.is(getLive('message').length, 1);
});

test('the pieces of a small picture come from what is in memory', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage(
			{id: 'A'},
			{
				videoMessage: {jpegThumbnail: Buffer.from('small')},
			},
		),
	);
	const {messages} = await engine.getMessages(anna, {limit: 1});
	const [video] = messages;
	t.is(video?.itemType, 'media');
	if (video?.itemType !== 'media') return;
	const pieces: Uint8Array[] = [];
	for await (const piece of engine.download(video.media.photos[0]!.ref)) {
		pieces.push(piece);
	}

	t.is(Buffer.concat(pieces).toString(), 'small');
	t.false(getSocket().calls.includes('updateMediaMessage'));
	await t.throwsAsync(engine.download('["nobody","A","file"]').next(), {
		message: 'gone',
	});
});

test('contact names survive partial sync, but a real removal still takes effect', async t => {
	const {engine, receive, getSocket} = await openEngine();
	const socket = getSocket();
	receive(makeMessage({id: 'A'}, 'Hi', 0, {pushName: 'Annie'}));
	const title = async () => {
		const {threads} = await engine.getThreads('chats', page);
		return threads[0]!.title;
	};

	const history = (name?: string) => {
		socket.emit('messaging-history.set', {
			chats: [],
			messages: [],
			contacts: [{id: anna, name}],
			syncType: proto.HistorySync.HistorySyncType.ON_DEMAND,
		});
	};

	socket.emit('contacts.upsert', [{id: anna, name: 'Anna Example'}]);
	history();
	t.is(await title(), 'Anna Example');
	history('Old name');
	socket.emit('contacts.upsert', [{id: anna, name: undefined}]);
	socket.emit('contacts.upsert', [
		{id: anna, name: 'annie123', username: 'annie123'},
	]);
	t.is(await title(), 'Anna Example');
	socket.emit('contacts.update', [
		{id: anna, name: undefined, notify: undefined},
	]);
	history('Old name');
	t.is(await title(), '~Annie');
	t.deepEqual(await engine.searchPeople('Old name'), []);
	socket.emit('contacts.update', [{id: anna, name: 'New name'}]);
	t.is(await title(), 'New name');
});

test('a late number link refreshes the open chat title and beats a history name', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	const socket = getSocket();
	receive(
		makeMessage({id: 'A', remoteJid: annaHidden}, 'Hi', 0, {pushName: 'Annie'}),
	);
	socket.emit('messaging-history.set', {
		chats: [],
		messages: [],
		contacts: [{id: annaHidden, name: 'Old name'}],
		syncType: proto.HistorySync.HistorySyncType.ON_DEMAND,
	});
	const {threads} = await engine.getThreads('chats', page);
	t.is(threads[0]!.title, 'Old name');
	socket.emit('contacts.upsert', [{id: anna, name: 'Anna Example'}]);
	socket.emit('lid-mapping.update', {lid: annaHidden, pn: anna});
	await settle();
	t.is(getLive('thread').at(-1)?.title, 'Anna Example');
	t.is(getLive('change').at(-1)?.username, 'Anna Example');
});

test('live alerts identify the group even before listing it and distinguish service notices', async t => {
	const {getSocket, receive, getLive} = await openEngine();
	getSocket().emit('groups.update', [{id: group, subject: 'Hiking'}]);
	const key = {remoteJid: group, participant: anna};
	receive(makeMessage({...key, id: 'A'}, 'Hi', 0, {pushName: 'Annie'}));
	t.like(parseLiveEvent('message', getLive('message')[0])?.value, {
		threadInfo: {isGroup: true, title: 'Hiking', muted: false},
	});
	receive(
		makeMessage({...key, id: 'B'}, undefined, 1, {
			messageStubType: proto.WebMessageInfo.StubType.GROUP_CHANGE_SUBJECT,
			messageStubParameters: ['Walk'],
		}),
	);
	t.like(parseLiveEvent('message', getLive('message')[1])?.value, {
		isService: true,
	});
});

test('phone reads reach the screen even before the first list of chats', async t => {
	const {getSocket, receive, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, 'Hi'));
	getSocket().emit('chats.update', [{id: anna, unreadCount: 0}]);
	t.like(getLive('thread').at(-1), {id: anna, unread: false});
});

test('a replay of the last read message fills the preview without a second alert', async t => {
	const {engine, getSocket, getLive} = await openEngine({
		chats: [makeSavedChat(anna, 'A')],
	});
	const socket = getSocket();
	socket.emit('messages.upsert', {
		type: 'append',
		messages: [makeMessage({id: 'A'}, 'Old')],
	});
	const {threads} = await engine.getThreads('chats', page);
	t.is(getText(threads[0]?.lastMessage), 'Old');
	t.false(threads[0]?.unread);
	t.deepEqual(getLive('message'), []);
	// The same second does not imply the same message.
	socket.emit('messages.upsert', {
		type: 'append',
		messages: [makeMessage({id: 'B'}, 'New')],
	});
	t.deepEqual(getTexts(getLive('message')), ['New']);
});

test('a queued message that was still unread is announced', async t => {
	const {getSocket, getLive} = await openEngine({
		chats: [
			makeSavedChat(anna, 'A', 0, {missed: [{id: 'A', time: start * 1000}]}),
		],
	});
	getSocket().emit('messages.upsert', {
		type: 'append',
		messages: [makeMessage({id: 'A'}, 'Unread')],
	});
	t.deepEqual(getTexts(getLive('message')), ['Unread']);
});
