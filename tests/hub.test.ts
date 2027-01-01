/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import test from 'ava';
import type {Media, Message} from '../source/chat/types.js';
import {readAll} from '../source/media/media-download.js';
import {
	FakeConnector,
	makeConnector,
	makeInfo,
	makeMessage,
	makeThread,
} from './_fake-chat.js';

const {Hub} = await import('../source/chat/hub.js');
const {openServices} = await import('../source/connectors/open-services.js');

/** Two services with the same chats: every id is there twice */
const makeTwo = () => {
	const red = makeConnector();
	const blue = makeConnector();
	const hub = new Hub([
		{info: makeInfo('Red'), connector: red},
		{info: makeInfo('Blue'), connector: blue},
	]);
	return {red, blue, hub};
};

const photo: Media = {
	id: 'm',
	kind: 'photo',
	photos: [{ref: 'picture', width: 1, height: 1}],
	videos: [],
};

const sendingId = '1';

test('what is written only goes to the service of its chat', async t => {
	const {red, blue, hub} = makeTwo();
	const {threads} = await hub.getThreads('blue:primary', {limit: 30});
	t.is(threads[0]!.id, 'blue:alice');
	const {messages} = await hub.getMessages('blue:alice', {limit: 30});
	const [message] = messages;
	t.is(message!.id, 'blue:alice:hello from alice');
	t.is(message!.threadId, 'blue:alice');

	t.is(
		await hub.sendText('blue:alice', 'hi', {sendingId, replyTo: message}),
		'blue:sent:hi',
	);
	await hub.markAsSeen('blue:alice', message!.id, true);
	await hub.markAsUnread('blue:alice');
	await hub.sendReaction('blue:alice', message!.id, '❤️');
	await hub.unsend('blue:alice', message!.id);
	await hub.markAsOpened('blue:alice', message!.id, false);
	await hub.acceptRequest('blue:alice');
	const again = await hub.getMessage('blue:alice', message!.id);
	t.is(again!.id, message!.id);
	t.deepEqual(
		await hub.sendMedia(
			'blue:alice',
			[{kind: 'photo', width: 1, height: 2}] as never,
			'keep',
		),
		['blue:sent:1x2'],
	);

	t.deepEqual(blue.sendingIds, [sendingId]);
	t.deepEqual(blue.names(), [
		'reply alice hi alice:hello from alice',
		'seen alice alice:hello from alice',
		'unread alice',
		'react alice alice:hello from alice ❤️',
		'unsend alice alice:hello from alice',
		'opened alice alice:hello from alice',
		'accept alice',
		'again alice alice:hello from alice',
		'photo alice 1x2 keep',
	]);
	t.deepEqual(red.names(), []);
	await t.throwsAsync(hub.sendText('alice', 'hi', {sendingId}));
	await t.throwsAsync(hub.sendText('green:alice', 'hi', {sendingId}));
	t.throws(() => hub.getService('blue'));
});

test('photos, posts and people come from the service that told of them', async t => {
	const {red, blue, hub} = makeTwo();
	const base = makeMessage('alice', 'base');
	const post = {
		id: 'p',
		author: 'someone',
		likeCount: 0,
		commentCount: 0,
		items: [photo],
	};
	blue.messages['alice'] = [
		{...base, itemType: 'media', media: photo},
		{...base, itemType: 'share', shareKind: 'reel', post, fetchId: 'p'},
		{...base, itemType: 'voice', file: {ref: 'sound'}},
		{
			...base,
			itemType: 'view_once',
			viewMode: 'once',
			mediaKind: 'photo',
			media: photo,
			openCount: 0,
		},
	] as Message[];
	const {messages} = await hub.getMessages('blue:alice', {limit: 30});
	const refs = messages.map(message => {
		if (message.itemType === 'share') {
			return [message.post.items[0]!.photos[0]!.ref, message.fetchId];
		}

		if (message.itemType === 'voice') return message.file.ref;
		return 'media' in message && message.media!.photos[0]!.ref;
	});
	t.deepEqual(refs, [
		'blue:picture',
		['blue:picture', 'blue:p'],
		'blue:sound',
		'blue:picture',
	]);

	red.download = () => t.fail() as never;
	const data = await readAll(hub.download({ref: 'blue:picture'}));
	t.true(Buffer.from(data).length > 0);
	t.is(hub.getWebAddress({ref: 'blue:x'}), 'https://localhost:1/x');

	blue.found = [makeThread('person_1', {personId: '1'})];
	const {threads} = await hub.searchPeople('someone');
	t.is(threads[0]!.personId, 'blue:1');
	const opened = await hub.openPerson('blue:1');
	t.is(opened.id, 'blue:1');
	t.deepEqual(blue.names(), ['person 1']);
});

test('what comes live says which service it is of', t => {
	const {red, blue, hub} = makeTwo();
	const events: unknown[] = [];
	hub.on('message', ({id, threadId}) => events.push([id, threadId]));
	hub.on('seen', event => events.push(event));
	hub.on('typing', event => events.push(event));
	hub.on('removal', event => events.push(event));
	hub.on('incomplete', event => events.push(event));
	hub.on('status', (...event) => events.push(event));
	red.emit('message', makeMessage('alice', 'one'));
	blue.emit('message', makeMessage('alice', 'one'));
	blue.emit('seen', {threadId: 'alice', messageId: '1'});
	const typing = {threadId: 'alice', userId: 'alice', isTyping: true};
	red.emit('typing', typing);
	blue.emit('typing', typing);
	red.emit('removal', {threadId: 'bob', messageIds: ['1', '2']});
	red.emit('incomplete', 'bob');
	blue.setStatus('disconnected', 'It dropped');
	t.deepEqual(events, [
		['red:alice:one', 'red:alice'],
		['blue:alice:one', 'blue:alice'],
		{threadId: 'blue:alice', messageId: 'blue:1'},
		{...typing, threadId: 'red:alice'},
		{...typing, threadId: 'blue:alice'},
		{threadId: 'red:bob', messageIds: ['red:1', 'red:2']},
		'red:bob',
		['blue', 'disconnected', 'It dropped'],
	]);
});

test('a search looks everywhere or in one, and says who did not answer', async t => {
	const {red, blue, hub} = makeTwo();
	red.found = ['r1', 'r2', 'r3'].map(id => makeThread(id));
	blue.found = [makeThread('b1')];
	const getTitles = async (serviceId?: string) => {
		const {threads, missing} = await hub.searchThreads('x', serviceId);
		return [...threads, ...missing.map(({name}) => ({title: `no ${name}`}))]
			.map(({title}) => title)
			.join(' ');
	};

	t.is(await getTitles(), 'r1 b1 r2 r3');
	red.calls = [];
	t.is(await getTitles('blue'), 'b1');
	t.deepEqual(red.calls, []);

	const refuse = async () => {
		throw new Error('Not now');
	};

	red.searchThreads = refuse;
	t.is(await getTitles(), 'b1 no Red');
	blue.searchThreads = refuse;
	await t.throwsAsync(getTitles(), {message: 'Not now'});
});

test('what is done on its own counts so for every service', async t => {
	const {red, blue, hub} = makeTwo();
	const running = new Set<string>();
	for (const [name, connector] of Object.entries({red, blue})) {
		connector.runInBackground = async work => {
			running.add(name);
			try {
				return await work();
			} finally {
				running.delete(name);
			}
		};
	}

	t.is(
		await hub.runInBackground(async () => [...running].sort().join(' ')),
		'blue red',
	);
	t.is(running.size, 0);
});

test('a service that cannot be opened does not stop the others', async t => {
	const red = new FakeConnector();
	const services = {
		red: {info: makeInfo('Red'), open: async () => red},
		blue: {
			info: makeInfo('Blue'),
			async open(): Promise<FakeConnector> {
				throw new Error('Log in again');
			},
		},
	} as const;
	const toService = (service: (typeof services)['red' | 'blue']) => ({
		...service,
		settings: [],
		isLoggedIn: () => true,
	});

	const hub = await openServices([
		toService(services.red),
		toService(services.blue),
	]);
	t.deepEqual(
		hub.services.map(({name}) => name),
		['Red'],
	);
	t.deepEqual(
		hub.closed.map(({service, problem}) => hub.sign(service, problem)),
		['Blue: Log in again'],
	);
	t.false(hub.hasMany);

	await t.throwsAsync(openServices([toService(services.blue)]), {
		message: 'Log in again',
	});
	await t.throwsAsync(
		openServices([toService(services.blue), toService(services.blue)]),
		{message: 'Blue: Log in again\nBlue: Log in again'},
	);
});
