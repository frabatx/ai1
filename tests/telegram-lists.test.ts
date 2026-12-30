/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import {Long, type tl} from '@mtcute/core';
import {
	alice,
	ALICE,
	bigGroup,
	BIG_GROUP,
	bob,
	BOB,
	BOT,
	channel,
	CHANNEL,
	chats,
	FakeServer,
	group,
	GROUP,
	makeDialog,
	makeDialogs,
	makeMessage,
	open,
	refuse,
	SELF,
	toPeer,
	users,
	until,
} from './_telegram.js';

test('chats have their name, and say what they are', async t => {
	const server = new FakeServer();
	server.answer('messages.getDialogs', () =>
		makeDialogs(
			[
				makeDialog(ALICE, 9, {
					pinned: true,
					readInboxMaxId: 7,
					unreadCount: 2,
				}),
				makeDialog(CHANNEL, 8, {
					notifySettings: {
						_: 'peerNotifySettings',
						muteUntil: 2_147_483_647,
					},
				}),
				makeDialog(GROUP, 7, {unreadMark: true}),
				makeDialog(SELF, 6),
			],
			[
				makeMessage(9, ALICE),
				makeMessage(8, CHANNEL, {fromId: undefined}),
				makeMessage(7, GROUP),
				makeMessage(6, SELF, {out: true}),
			],
		),
	);
	const {client} = await open(t, server);
	t.is(client.getStatus(), 'connected');
	t.is(client.getUsername(), 'my_name');

	const {threads, hasMore} = await client.getThreads('main', {limit: 20});
	t.false(hasMore);
	t.deepEqual(
		threads.map(thread => [thread.id, thread.title]),
		[
			[alice, 'Alice'],
			[channel, 'News of the sea'],
			[group, 'Walks'],
			[String(SELF), 'Saved Messages'],
		],
	);
	const [first, second, third] = threads;
	t.true(first?.isPinned);
	t.true(first?.unread);
	t.false(first?.isMarkedUnread);
	t.is(first?.lastMessage?.id, `${alice}/9`);
	t.true(second?.muted);
	t.true(second?.isReadOnly);
	t.true(third?.isGroup);
	t.true(third?.unread);
	t.true(third?.isMarkedUnread);
	t.false(third?.isReadOnly);
});

const ids = (threads: ReadonlyArray<{id: string}>) => threads.map(({id}) => id);

/** Every chat there is, with a message for each: the last one is the latest */
const makeList = (
	...chats: Array<[id: number, more?: Partial<tl.RawDialog>]>
) => {
	const dialogs = chats.map(([id, more], index) =>
		makeDialog(id, chats.length - index, more),
	);
	const messages = chats.map(([id], index) =>
		makeMessage(chats.length - index, id),
	);
	return makeDialogs(dialogs, messages);
};

test('a page is as long as asked, however few chats come at a time', async t => {
	const server = new FakeServer();
	const {client} = await open(t, server);
	const slice = (count: number, list: ReturnType<typeof makeList>) => () => ({
		...list,
		_: 'messages.dialogsSlice',
		count,
	});
	// The one kept above is the oldest of all: the next ones do not start there
	server.answer(
		'messages.getDialogs',
		slice(4, {
			...makeDialogs(
				[makeDialog(BOB, 1, {pinned: true}), makeDialog(ALICE, 9)],
				[makeMessage(1, BOB), makeMessage(9, ALICE)],
			),
		}),
		slice(3, makeDialogs([makeDialog(GROUP, 8)], [makeMessage(8, GROUP)])),
		slice(3, makeDialogs([makeDialog(CHANNEL, 7)], [makeMessage(7, CHANNEL)])),
		slice(3, makeDialogs([], [])),
	);
	const first = await client.getThreads('main', {limit: 3});
	t.deepEqual(ids(first.threads), [bob, alice, group]);
	t.true(first.hasMore);

	const second = await client.getThreads('main', {limit: 3, isNextPage: true});
	t.deepEqual(ids(second.threads), [channel]);
	t.false(second.hasMore);

	const asked = server.getAsked('messages.getDialogs');
	t.deepEqual(
		asked.map(one => [one['excludePinned'], one['offsetId'], one['limit']]),
		[
			[false, 0, 3],
			[true, 9, 1],
			[true, 8, 3],
			[true, 7, 2],
		],
	);
	t.is(asked[1]!['offsetPeer'].userId, ALICE);
});

test('chats all kept above do not stop the list', async t => {
	const server = new FakeServer();
	const {client} = await open(t, server);
	server.answer(
		'messages.getDialogs',
		() => ({
			...makeDialogs(
				[makeDialog(BOB, 1, {pinned: true})],
				[makeMessage(1, BOB)],
			),
			_: 'messages.dialogsSlice',
			count: 2,
		}),
		() => makeList([ALICE]),
	);
	const {threads} = await client.getThreads('main', {limit: 5});
	t.deepEqual(ids(threads), [bob, alice]);
	const [, second] = server.getAsked('messages.getDialogs');
	t.is(second!['offsetPeer']._, 'inputPeerEmpty');
});

test('the archive is a list of its own', async t => {
	const server = new FakeServer();
	server.answer('messages.getDialogs', ({folderId}) =>
		folderId === 1 ? makeList([BOB, {folderId: 1}]) : makeList([ALICE]),
	);
	const {client} = await open(t, server);
	t.deepEqual(ids(client.folders), ['main', 'archive']);
	const main = await client.getThreads('main', {limit: 5});
	const archive = await client.getThreads('archive', {limit: 5});
	t.deepEqual(ids(main.threads), [alice]);
	t.deepEqual(ids(archive.threads), [bob]);
});

const toInput = (id: number) =>
	id >= CHANNEL
		? {_: 'inputPeerChannel', channelId: id, accessHash: Long.ONE}
		: id >= GROUP
			? {_: 'inputPeerChat', chatId: id}
			: {_: 'inputPeerUser', userId: id, accessHash: Long.ONE};

const makeFolder = (more: Partial<tl.RawDialogFilter>) => ({
	_: 'dialogFilter',
	id: 2,
	title: {_: 'textWithEntities', text: 'Nice\u001B[31m ones', entities: []},
	pinnedPeers: [],
	includePeers: [],
	excludePeers: [],
	...more,
});

test('a folder of the user has the chats that follow its rules', async t => {
	const server = new FakeServer();
	server.answer('messages.getDialogFilters', () => ({
		_: 'messages.dialogFilters',
		filters: [
			{_: 'dialogFilterDefault'},
			makeFolder({
				contacts: true,
				groups: true,
				excludeArchived: true,
				pinnedPeers: [{_: 'inputPeerSelf'}],
				includePeers: [toInput(BOB)],
				excludePeers: [toInput(BIG_GROUP)],
			}),
		],
	}));
	const {client} = await open(t, server);
	t.deepEqual(
		client.folders.map(({label}) => label),
		['Chats', 'Nice ones', 'Archived'],
	);

	// Bob is older than everything that comes with the first request
	server.answer('messages.getPeerDialogs', () =>
		makeDialogs(
			[makeDialog(SELF, 1), makeDialog(BOB, 2)],
			[makeMessage(1, SELF, {out: true}), makeMessage(2, BOB)],
		),
	);
	server.answer(
		'messages.getDialogs',
		() => ({
			...makeDialogs(
				[
					makeDialog(BOT, 9),
					makeDialog(BIG_GROUP, 8),
					makeDialog(GROUP, 7, {folderId: 1}),
					makeDialog(CHANNEL, 6),
				],
				[
					makeMessage(9, BOT),
					makeMessage(8, BIG_GROUP),
					makeMessage(7, GROUP),
					makeMessage(6, CHANNEL),
				],
			),
			_: 'messages.dialogsSlice',
			count: 6,
		}),
		() =>
			makeDialogs(
				[makeDialog(ALICE, 5), makeDialog(BOB, 2)],
				[makeMessage(5, ALICE), makeMessage(2, BOB)],
			),
	);
	const {threads, hasMore} = await client.getThreads('folder_2', {limit: 2});
	t.deepEqual(ids(threads), [String(SELF), alice]);
	t.true(threads[0]?.isPinned);
	t.false(threads[1]?.isPinned);
	t.true(hasMore);

	const next = await client.getThreads('folder_2', {
		limit: 2,
		isNextPage: true,
	});
	t.deepEqual(ids(next.threads), [bob]);
	t.false(next.hasMore);
});

test('folders changed on the phone change here too', async t => {
	const {client, server, getEvents} = await open(t);
	const getLabels = () => client.folders.map(({label}) => label);
	const count = () => getEvents('folders').length;
	t.is(count(), 0);
	t.deepEqual(getLabels(), ['Chats', 'Archived']);

	const title = {_: 'textWithEntities' as const, text: 'Walks', entities: []};
	const walks = makeFolder({groups: true, title});
	const {id} = walks;
	server.push({_: 'updateDialogFilter', id, filter: walks});
	await until(() => count() === 1);
	t.deepEqual(getLabels(), ['Chats', 'Walks', 'Archived']);

	// Which chats go in it is not its name
	const others = {...walks, groups: false, contacts: true};
	server.push({_: 'updateDialogFilter', id, filter: others});
	const news = {...walks, id: 7, title: {...title, text: 'News'}};
	server.push({_: 'updateDialogFilter', id: 7, filter: news});
	await until(() => count() === 2);
	server.push({_: 'updateDialogFilterOrder', order: [0, 7, id]});
	await until(() => count() === 3);
	t.deepEqual(getLabels(), ['Chats', 'News', 'Walks', 'Archived']);
	const before = server.getAsked('messages.getDialogFilters').length;
	t.is(before, 1);

	// When it does not say what, it has to be asked
	server.answer('messages.getDialogFilters', () => ({
		_: 'messages.dialogFilters',
		filters: [{_: 'dialogFilterDefault'}, news],
	}));
	server.push({_: 'updateDialogFilters'}, {_: 'updateDialogFilters'});
	await until(() => count() === 4);
	server.push({_: 'updateDialogFilter', id: 7});
	await until(() => count() === 5);
	t.deepEqual(getLabels(), ['Chats', 'Archived']);
	await t.throwsAsync(client.getThreads('folder_7', {limit: 5}));
	t.is(server.getAsked('messages.getDialogs').length, 0);
});

test('a folder of chats chosen one by one asks only for those', async t => {
	const server = new FakeServer();
	server.answer('messages.getDialogFilters', () => ({
		_: 'messages.dialogFilters',
		filters: [makeFolder({includePeers: [toInput(GROUP), toInput(ALICE)]})],
	}));
	server.answer('messages.getPeerDialogs', () =>
		makeDialogs(
			[makeDialog(GROUP, 3), makeDialog(ALICE, 4)],
			[makeMessage(3, GROUP), makeMessage(4, ALICE)],
		),
	);
	const {client} = await open(t, server);
	const {threads, hasMore} = await client.getThreads('folder_2', {limit: 9});
	t.deepEqual(ids(threads), [alice, group]);
	t.false(hasMore);
	t.is(server.getAsked('messages.getDialogs').length, 0);
});

test('whole kinds of chats can be silent', async t => {
	const server = new FakeServer();
	server.answer('account.getNotifySettings', ({peer}) => ({
		_: 'peerNotifySettings',
		muteUntil: peer._ === 'inputNotifyBroadcasts' ? 2_147_483_647 : 0,
	}));
	server.answer('messages.getDialogs', () => makeList([CHANNEL], [ALICE]));
	const {client} = await open(t, server);
	const {threads} = await client.getThreads('main', {limit: 5});
	t.deepEqual(
		threads.map(({muted}) => muted),
		[true, false],
	);
});

test('without folders and settings the chats are there all the same', async t => {
	const server = new FakeServer();
	server.answer('messages.getDialogFilters', () => refuse(400, 'STRANGE'));
	server.answer('account.getNotifySettings', () => refuse(400, 'STRANGE'));
	server.answer('messages.getDialogs', () => makeList([ALICE]));
	const {client} = await open(t, server);
	t.is(client.getStatus(), 'connected');
	const {threads} = await client.getThreads('main', {limit: 5});
	t.deepEqual(ids(threads), [alice]);
});

test('a search finds old chats, and people without a chat', async t => {
	const server = new FakeServer();
	server.answer('messages.getDialogs', () => makeList([GROUP], [CHANNEL]));
	server.answer('contacts.search', () => ({
		_: 'contacts.found',
		myResults: [toPeer(ALICE), toPeer(BOB)],
		results: [toPeer(BOT), toPeer(BIG_GROUP)],
		users,
		chats,
	}));
	// Bob is a contact, but nobody has ever written
	server.answer('messages.getPeerDialogs', () =>
		makeDialogs(
			[makeDialog(ALICE, 4), makeDialog(BOB, 0)],
			[makeMessage(4, ALICE)],
		),
	);
	const {client} = await open(t, server);
	await client.getThreads('main', {limit: 5});
	const threads = await client.searchThreads('walk');
	t.deepEqual(ids(threads), [group, alice]);

	const people = await client.searchPeople('someone');
	t.deepEqual(
		people.map(({title, personId}) => [title, personId]),
		[
			['Alice (@alice_example)', alice],
			['Bob Example', bob],
			['Weather', String(BOT)],
		],
	);
	const chat = await client.openPerson(bob);
	t.is(chat.id, bob);
	t.is(chat.title, 'Bob Example');
	t.is(chat.personId, undefined);
});

test('a search too short finds only what is here', async t => {
	const server = new FakeServer();
	server.answer('messages.getDialogs', () => makeList([GROUP]));
	server.answer('contacts.search', () => refuse(400, 'QUERY_TOO_SHORT'));
	const {client} = await open(t, server);
	await client.getThreads('main', {limit: 5});
	t.deepEqual(ids(await client.searchThreads('wa')), [group]);
	t.deepEqual(await client.searchPeople('wa'), []);
});

test('nothing is asked for a chat nobody has seen', async t => {
	const {client, server} = await open(t);
	const before = server.asked.length;
	await t.throwsAsync(client.getMessages('555', {limit: 5}), {
		message: 'This chat is not known here yet: refresh the list',
	});
	await t.throwsAsync(client.sendText(bigGroup, 'Hello', {sendingId: '1'}), {
		message: 'This chat is not known here yet: refresh the list',
	});
	t.is(server.asked.length, before);
});
