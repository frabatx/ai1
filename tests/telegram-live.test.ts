/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {Long, type tl} from '@mtcute/core';
import {
	aMoment,
	alice,
	ALICE,
	bob,
	BOB,
	channel,
	CHANNEL,
	group,
	GROUP,
	makeDialog,
	makeMessage,
	openWith,
	SELF,
	toPeer,
	until,
	users,
	chats,
} from './_telegram.js';

const {Memory} = await import('../source/connectors/telegram/memory.js');

const openChats = async (t: Parameters<typeof openWith>[0]) =>
	openWith(
		t,
		[
			makeDialog(ALICE, 10),
			makeDialog(GROUP, 9),
			makeDialog(CHANNEL, 5, {pts: 50}),
		],
		[
			makeMessage(10, ALICE, {out: true}),
			makeMessage(9, GROUP),
			makeMessage(5, CHANNEL, {fromId: undefined}),
		],
	);

test('a new message arrives once, in its chat', async t => {
	const {server, getEvents, client} = await openChats(t);
	const message = makeMessage(11, ALICE, {message: 'Good\u001B[2J morning'});
	const update: tl.TypeUpdate = {
		_: 'updateNewMessage',
		message,
		...server.count(),
	};
	// The server can say it twice
	for (const same of [update, update]) server.push(same);
	await until(() => getEvents('message').length > 0);
	await aMoment();
	t.is(getEvents('message').length, 1);
	const [received] = getEvents('message');
	t.is(received?.threadId, alice);
	t.is(received?.id, `${alice}/11`);
	t.is(received?.itemType === 'text' && received.text, 'Good morning');
	t.false(received?.isOutgoing);
	t.is(received?.username, 'Alice');

	const {threads} = await client.getThreads('main', {limit: 20});
	t.is(threads[0]?.id, alice);
});

test('the same number in two chats is two messages', async t => {
	const {server, getEvents} = await openChats(t);
	server.push({
		_: 'updateNewChannelMessage',
		message: makeMessage(10, CHANNEL, {fromId: undefined}),
		pts: 51,
		ptsCount: 1,
	});
	await until(() => getEvents('message').length === 1);
	t.is(getEvents('message')[0]?.id, `${channel}/10`);
	t.is(getEvents('message')[0]?.username, 'News of the sea');

	// This one is only the one of Alice
	server.push({
		_: 'updateDeleteMessages',
		messages: [10, 777],
		...server.count(),
	});
	await until(() => getEvents('removal').length === 1);
	t.deepEqual(getEvents('removal'), [
		{threadId: alice, messageIds: [`${alice}/10`]},
	]);

	server.push({
		_: 'updateDeleteChannelMessages',
		channelId: CHANNEL,
		messages: [10],
		pts: 52,
		ptsCount: 1,
	});
	await until(() => getEvents('removal').length === 2);
	t.deepEqual(getEvents('removal')[1], {
		threadId: channel,
		messageIds: [`${channel}/10`],
	});
});

test('a busy chat does not make the others be forgotten', t => {
	const memory = new Memory();
	memory.addMessage(makeMessage(1, ALICE));
	for (let number = 2; number < 5100; number++) {
		memory.addMessage(makeMessage(number, GROUP));
	}

	t.deepEqual(
		memory.findMessages(undefined, [1]).map(({id}) => id),
		[`${alice}/1`],
	);
	t.is(memory.getMessage(`${group}/2`), undefined);
	t.is(memory.getLatest(group)?.id, `${group}/5099`);
});

test('what was corrected takes the place of what it was', async t => {
	const {server, getEvents} = await openChats(t);
	server.push({
		_: 'updateEditMessage',
		message: makeMessage(9, GROUP, {
			message: 'Better so',
			editDate: 1_770_000_000,
		}),
		...server.count(),
	});
	await until(() => getEvents('change').length === 1);
	const [message] = getEvents('change');
	t.is(message?.id, `${group}/9`);
	t.is(message?.itemType === 'text' && message.text, 'Better so');
	t.true(message?.isEdited);
	t.is(getEvents('message').length, 0);
});

test('who has read is told only for a single person', async t => {
	const {server, getEvents, client} = await openChats(t);
	server.push(
		{
			_: 'updateReadHistoryOutbox',
			peer: toPeer(ALICE),
			maxId: 40,
			...server.count(),
		},
		{
			_: 'updateReadHistoryOutbox',
			peer: toPeer(GROUP),
			maxId: 40,
			...server.count(),
		},
	);
	await until(() => getEvents('seen').length === 1);
	await aMoment();
	t.deepEqual(getEvents('seen'), [{threadId: alice, messageId: `${alice}/10`}]);
	const person = await client.openPerson(alice);
	t.truthy(person.seenAt);
	const several = await client.openPerson(group);
	t.is(several.seenAt, undefined);
});

test('of two messages in the same second only the first was read', async t => {
	const same = {out: true, date: 1_760_000_600};
	const {server, client, getEvents} = await openWith(
		t,
		[makeDialog(ALICE, 11, {readOutboxMaxId: 10}), makeDialog(GROUP, 9)],
		[
			makeMessage(11, ALICE, same),
			makeMessage(10, ALICE, same),
			makeMessage(9, GROUP, {out: true}),
		],
	);
	const {seenId, seenAt} = await client.openPerson(alice);
	t.is(seenId, `${alice}/10`);
	t.deepEqual(seenAt, new Date(1_760_000_600_000));

	server.push(
		{
			_: 'updateReadHistoryOutbox',
			peer: toPeer(GROUP),
			maxId: 9,
			...server.count(),
		},
		{
			_: 'updateReadHistoryOutbox',
			peer: toPeer(ALICE),
			maxId: 11,
			...server.count(),
		},
	);
	await until(() => getEvents('seen').length === 1);
	const later = await client.openPerson(alice);
	t.is(later.seenId, `${alice}/11`);
	// In a group nobody can tell who
	const several = await client.openPerson(group);
	t.is(several.seenId, undefined);
});

test('a message taken back is no longer to read', async t => {
	const {server, getEvents} = await openChats(t);
	const getLatest = (id: string) =>
		getEvents('thread').findLast(thread => thread.id === id);
	server.pushMessage(makeMessage(11, ALICE));
	server.pushMessage(makeMessage(12, GROUP));
	server.pushMessage(makeMessage(13, GROUP));
	await until(() => getEvents('message').length === 3);
	const remove = (...messages: number[]) => {
		server.push({_: 'updateDeleteMessages', messages, ...server.count()});
	};

	// Here another one is still to read
	remove(11, 13);
	await until(() => getEvents('removal').length === 2);
	t.false(getLatest(alice)?.unread);
	t.is(getLatest(alice)?.lastMessage?.id, `${alice}/10`);
	t.true(getLatest(group)?.unread);
	remove(12);
	await until(() => getEvents('removal').length === 3);
	t.false(getLatest(group)?.unread);
	// One that was read, or written here, changes nothing
	server.pushMessage(makeMessage(14, GROUP));
	server.pushMessage(makeMessage(15, GROUP, {out: true}));
	await until(() => getEvents('message').length === 5);
	remove(9, 15);
	await until(() => getEvents('removal').length === 4);
	t.true(getLatest(group)?.unread);
});

test('what was marked by hand stays to read, and in a channel too it counts', async t => {
	const {server, getEvents} = await openWith(
		t,
		[
			makeDialog(ALICE, 11, {
				readInboxMaxId: 10,
				unreadCount: 1,
				unreadMark: true,
			}),
			// Of the two that are to read here only the last one is known
			makeDialog(CHANNEL, 9, {readInboxMaxId: 7, unreadCount: 2, pts: 50}),
		],
		[makeMessage(11, ALICE), makeMessage(9, CHANNEL, {fromId: undefined})],
	);
	const getLatest = (id: string) =>
		getEvents('thread').findLast(thread => thread.id === id);
	server.push(
		{_: 'updateDeleteMessages', messages: [11], ...server.count()},
		{
			_: 'updateDeleteChannelMessages',
			channelId: CHANNEL,
			messages: [7, 8, 9],
			pts: 53,
			ptsCount: 3,
		},
	);
	await until(() => getEvents('removal').length === 2);
	t.true(getLatest(alice)?.unread);
	t.true(getLatest(alice)?.isMarkedUnread);
	t.false(getLatest(channel)?.unread);
});

test('what is done from the phone is seen here', async t => {
	const {server, getEvents} = await openChats(t);
	const getLatest = (id: string) =>
		getEvents('thread').findLast(thread => thread.id === id);
	server.pushMessage(makeMessage(12, GROUP));
	server.push({
		_: 'updateNotifySettings',
		peer: {_: 'notifyPeer', peer: toPeer(GROUP)},
		notifySettings: {_: 'peerNotifySettings', muteUntil: 2_147_483_647},
	});
	await until(() => getLatest(group)?.muted === true);
	t.true(getLatest(group)?.unread);

	server.push({
		_: 'updateReadHistoryInbox',
		peer: toPeer(GROUP),
		maxId: 12,
		stillUnreadCount: 0,
		...server.count(),
	});
	await until(() => getLatest(group)?.unread === false);

	server.push(
		{
			_: 'updateDialogUnreadMark',
			unread: true,
			peer: {_: 'dialogPeer', peer: toPeer(ALICE)},
		},
		{
			_: 'updateDialogPinned',
			pinned: true,
			peer: {_: 'dialogPeer', peer: toPeer(CHANNEL)},
		},
	);
	await until(() => getLatest(channel)?.isPinned === true);
	t.true(getLatest(alice)?.isMarkedUnread);
	t.true(getLatest(alice)?.unread);

	server.push({
		_: 'updatePinnedDialogs',
		order: [{_: 'dialogPeer', peer: toPeer(ALICE)}],
	});
	await until(() => getLatest(alice)?.isPinned === true);
	t.false(getLatest(channel)?.isPinned);

	server.push({
		_: 'updateNotifySettings',
		peer: {_: 'notifyBroadcasts'},
		notifySettings: {_: 'peerNotifySettings', muteUntil: 2_147_483_647},
	});
	await until(() => getLatest(channel)?.muted === true);
	t.false(getLatest(alice)?.muted);

	server.push({
		_: 'updateUserName',
		userId: ALICE,
		firstName: 'Alice',
		lastName: 'Sample',
		usernames: [],
	});
	await until(() => getLatest(alice)?.title === 'Alice Sample');
});

test('a chat moved or left makes the list load again', async t => {
	const {server, getEvents} = await openChats(t);
	server.push({
		_: 'updateFolderPeers',
		folderPeers: [{_: 'folderPeer', peer: toPeer(BOB), folderId: 0}],
		...server.count(),
	});
	await until(() => getEvents('incomplete').includes(bob));

	server.library.onServerUpdate.emit({
		_: 'updates',
		updates: [{_: 'updateChannel', channelId: CHANNEL}],
		users: [],
		chats: [{...(chats[1] as tl.RawChannel), left: true}],
		date: 0,
		seq: 0,
	});
	await until(() => getEvents('incomplete').length === 2);
	t.deepEqual(getEvents('incomplete'), [bob, channel]);
});

const countOf = (emoticon: string, count: number, more = {}) => ({
	_: 'reactionCount' as const,
	reaction: {_: 'reactionEmoji' as const, emoticon},
	count,
	...more,
});

test('reactions change on the message, with the own ones', async t => {
	const {server, getEvents} = await openChats(t);
	const push = (reactions: Partial<tl.RawMessageReactions>) => {
		server.push({
			_: 'updateMessageReactions',
			peer: toPeer(GROUP),
			msgId: 9,
			reactions: {_: 'messageReactions', results: [], ...reactions},
		});
	};

	push({
		results: [countOf('👍', 2, {chosenOrder: 0})],
		recentReactions: [
			{
				_: 'messagePeerReaction',
				peerId: toPeer(BOB),
				date: 0,
				reaction: {_: 'reactionEmoji', emoticon: '👍'},
			},
		],
	});
	await until(() => getEvents('change').length === 1);
	t.deepEqual(getEvents('change')[0]?.reactions, [
		{emoji: '👍', senderId: String(SELF)},
		{emoji: '👍', senderId: bob},
	]);

	// Sometimes Telegram does not say which are the own ones
	push({min: true, results: [countOf('👍', 3)]});
	await until(() => getEvents('change').length === 2);
	const reactions = getEvents('change')[1]?.reactions ?? [];
	t.is(reactions.length, 3);
	t.is(reactions.filter(({senderId}) => senderId === String(SELF)).length, 1);

	push({});
	await until(() => getEvents('change').length === 3);
	t.deepEqual(getEvents('change')[2]?.reactions, []);
});

test('a photo opened on the phone cannot be opened again here', async t => {
	const {server, getEvents} = await openChats(t);
	server.pushMessage(
		makeMessage(11, ALICE, {
			message: '',
			media: {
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
			},
		}),
	);
	await until(() => getEvents('message').length === 1);
	const [message] = getEvents('message');
	t.is(message?.itemType, 'view_once');
	t.true(message?.itemType === 'view_once' && message.media !== undefined);

	server.push({
		_: 'updateReadMessagesContents',
		messages: [11],
		...server.count(),
	});
	await until(() => getEvents('change').length === 1);
	const [opened] = getEvents('change');
	t.true(opened?.itemType === 'view_once' && opened.isOver);
	t.is(opened?.itemType === 'view_once' && opened.media, undefined);
});

test('a channel with too much to tell loads again', async t => {
	const {server, getEvents} = await openChats(t);
	server.answer('updates.getChannelDifference', () => ({
		_: 'updates.channelDifferenceTooLong',
		final: true,
		dialog: makeDialog(CHANNEL, 900, {pts: 5000, unreadCount: 80}),
		messages: [makeMessage(900, CHANNEL, {fromId: undefined})],
		users,
		chats,
	}));
	server.push({_: 'updateChannelTooLong', channelId: CHANNEL, pts: 5000});
	await until(() => getEvents('thread').length > 0);
	t.true(getEvents('incomplete').includes(channel));
	const thread = getEvents('thread').at(-1);
	t.is(thread?.id, channel);
	t.is(thread?.lastMessage?.id, `${channel}/900`);
	t.true(thread?.unread);
	t.is(getEvents('message').length, 0);
});

test('while nothing happens nothing is asked', async t => {
	const {server} = await openChats(t);
	const before = server.asked.length;
	server.pushMessage(makeMessage(11, ALICE));
	await aMoment();
	t.is(server.asked.length, before);
});

test('typing in private and group chats comes with the sender, never from ourselves', async t => {
	const {server, getEvents} = await openChats(t);
	const action = {_: 'sendMessageTypingAction'} as const;
	server.push(
		{_: 'updateUserTyping', userId: SELF, action},
		{_: 'updateUserTyping', userId: ALICE, action},
		{_: 'updateChatUserTyping', chatId: GROUP, fromId: toPeer(BOB), action},
		{
			_: 'updateChannelUserTyping',
			channelId: CHANNEL,
			fromId: toPeer(ALICE),
			action,
		},
		{
			_: 'updateUserTyping',
			userId: ALICE,
			action: {_: 'sendMessageCancelAction'},
		},
	);
	await until(() => getEvents('typing').length >= 4);
	t.deepEqual(
		getEvents('typing').map(({threadId, userId, isTyping}) => [
			threadId,
			userId,
			isTyping,
		]),
		[
			[alice, alice, true],
			[group, bob, true],
			[channel, alice, true],
			[alice, alice, false],
		],
	);
});
