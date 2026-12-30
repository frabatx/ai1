/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import type {Message} from '../source/types/instagram.js';
import type {LiveConnection} from '../source/utils/live-connection.js';
import {
	describeAddress,
	describeError,
	describeShape,
} from '../source/utils/shape.js';
import {makeNetworkError} from './_fake-chat.js';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {InstagramClient} = await import('../source/client.js');

const ME = '1001';
const makeItem = (id: string, changes: Record<string, unknown> = {}) => ({
	item_id: id,
	user_id: 1002,
	timestamp: '1767171600000000',
	item_type: 'text',
	text: 'hello',
	...changes,
});
const makeLike = (id: string, userId = 1002) =>
	makeItem(id, {
		user_id: userId,
		item_type: 'action_log',
		hide_in_thread: 1,
		action_log: {description: 'Liked a message', is_reaction_log: true},
	});

const makeClient = () => {
	const client = new InstagramClient('someone');
	const requests: Array<Record<string, unknown>> = [];
	const inner = client as unknown as {
		ig: Record<string, unknown> & {state: Record<string, unknown>};
		handleLiveEvent: (wrapper: unknown) => void;
	};
	let items: unknown[] = [];
	Object.defineProperty(inner.ig.state, 'cookieUserId', {value: ME});
	Object.defineProperty(inner.ig.state, 'cookieCsrfToken', {value: 'token'});
	inner.ig['feed'] = {
		directThread: () => ({items: async () => items, cursor: undefined}),
	};
	inner.ig['request'] = {
		async send(options: Record<string, unknown>) {
			requests.push(options);
		},
		sign: (form: unknown) => form,
	};
	return {
		client,
		requests,
		setItems(newItems: unknown[]) {
			items = newItems;
		},
		receive(delta_type: string, message: unknown) {
			inner.handleLiveEvent({delta_type, message});
		},
	};
};

test('a like comes with the messages, but not among them', async t => {
	const {client, setItems} = makeClient();
	setItems([
		makeLike('mine', Number(ME)),
		makeLike('newer'),
		makeLike('older'),
		makeItem('text'),
	]);
	const {messages, activity} = await client.getMessages('7');
	t.deepEqual(
		messages.map(({id}) => id),
		['text'],
	);
	t.like(activity, {id: 'newer', text: 'Liked a message', isOutgoing: false});

	setItems([makeItem('text')]);
	const page = await client.getMessages('7');
	t.is(page.activity, undefined);
});

test('a like that arrives now is told apart from a message', t => {
	const {client, receive} = makeClient();
	const told: string[] = [];
	client.on('message', ({id}: Message) => {
		told.push(`message ${id}`);
	});
	client.on('activity', ({id, threadId}: Message) => {
		told.push(`activity ${id} in ${threadId}`);
	});

	receive('deltaNewMessage', {...makeItem('a'), thread_id: '7'});
	receive('deltaNewMessage', {...makeLike('b'), thread_id: '7'});
	receive('deltaCreateReaction', {...makeLike('b2'), thread_id: '7'});
	receive('deltaCreateReaction', {
		...makeLike('c'),
		action_type: 'action_log',
		thread_id: '7',
	});
	// What was done here, or cannot be read, is not news
	receive('deltaNewMessage', {...makeLike('d', Number(ME)), thread_id: '7'});
	receive('deltaCreateReaction', {thread_id: '7', emoji: '❤'});
	receive('deltaCreateReaction', undefined);
	receive('deltaMarkRead', undefined);
	t.deepEqual(told, [
		'message a',
		'activity b in 7',
		'activity b2 in 7',
		'activity c in 7',
	]);
});

test('view-once media that arrives now is a message like the others', t => {
	const {client, receive} = makeClient();
	const told: Message[] = [];
	const incomplete: string[] = [];
	client.on('message', (message: Message) => told.push(message));
	client.on('incomplete', (threadId: string) => incomplete.push(threadId));

	const url = 'https://scontent.cdninstagram.com/a.mp4';
	const makeEvent = (id: string, media: unknown, user_id = 1002) => ({
		...makeItem(id, {user_id, item_type: undefined, text: undefined}),
		visual_media: {view_mode: 'once', seen_user_ids: [], media},
		thread_id: '7',
	});
	const video = {
		id: '1',
		media_type: 2,
		video_versions: [{url, width: 1, height: 1}],
	};
	receive('deltaNewRavenMessage', makeEvent('video', video));
	receive(
		'deltaNewRavenMessage',
		makeEvent('mine', {media_type: 1}, Number(ME)),
	);
	t.deepEqual(incomplete, []);
	t.like(told[0], {
		id: 'video',
		threadId: '7',
		itemType: 'view_once',
		mediaKind: 'video',
		media: {video_versions: [{url}]},
		isOutgoing: false,
		isOver: false,
	});
	t.like(told[1], {id: 'mine', isOutgoing: true});

	// What it does not say has to be asked for
	receive('deltaNewRavenMessage', makeEvent('bare', undefined));
	receive('deltaNewRavenMessage', makeEvent('empty', {}, Number(ME)));
	receive('deltaNewRavenMessage', {thread_id: '8', visual_media: undefined});
	receive('deltaNewRavenMessage', {
		...makeEvent('nobody', video),
		user_id: undefined,
		thread_id: '9',
	});
	receive('deltaNewRavenMessage', {item_id: 'nowhere'});
	receive('deltaNewRavenMessage', undefined);
	receive('deltaRavenAction', {thread_id: '7', item_id: 'mine'});
	t.deepEqual(
		told.map(({id}) => id),
		['video', 'mine', 'bare', 'empty'],
	);
	t.deepEqual(incomplete, ['7', '7', '8', '9']);
});

test('what was opened here stays so, whatever Instagram says for now', async t => {
	const {client, setItems, requests} = makeClient();
	const makeViewOnce = (id: string, view_mode: string) => ({
		...makeItem(id, {item_type: 'raven_media', text: undefined}),
		visual_media: {
			view_mode,
			seen_user_ids: [],
			media: {
				id: '1',
				media_type: 1,
				image_versions2: {
					candidates: [
						{url: 'https://cdninstagram.com/a.jpg', width: 1, height: 1},
					],
				},
			},
		},
	});
	setItems([makeViewOnce('b', 'replayable'), makeViewOnce('a', 'once')]);
	const read = async () => {
		const {messages} = await client.getMessages('7');
		return messages.map(message =>
			message.itemType === 'view_once'
				? [message.id, message.openCount, message.isOver]
				: [],
		);
	};

	t.deepEqual(await read(), [
		['a', 0, false],
		['b', 0, false],
	]);
	await client.markViewOnceAsOpened('7', 'a');
	await client.markViewOnceAsOpened('7', 'b');
	t.deepEqual(await read(), [
		['a', 1, true],
		['b', 1, false],
	]);
	await client.markViewOnceAsOpened('7', 'b', true);
	t.deepEqual(await read(), [
		['a', 1, true],
		['b', 2, true],
	]);
	t.is(requests.length, 3);

	await client.shutdown();
	await t.throwsAsync(client.markViewOnceAsOpened('7', 'c'), {
		message: 'The app is closing',
	});
	t.is(requests.length, 3);
});

test('a chat goes back among those to read', async t => {
	const {client, requests} = makeClient();
	await client.markThreadAsUnread('7');
	t.is(requests.length, 1);
	t.like(requests[0], {
		url: '/api/v1/direct_v2/threads/7/mark_unread/',
		method: 'POST',
	});
});

test('the live connection can be opened again, unless the app is closing', async t => {
	const {client} = makeClient();
	const inner = client as unknown as {
		ig: {feed: Record<string, unknown>};
		realtimeStatus: string;
		liveConnection: LiveConnection | undefined;
	};
	let attempts = 0;
	let answer = async (): Promise<unknown> => {
		throw makeNetworkError();
	};

	inner.ig.feed['directInbox'] = () => ({
		async request() {
			attempts++;
			return answer();
		},
	});

	inner.realtimeStatus = 'error';
	for (const expected of [1, 2]) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await t.throwsAsync(client.retryRealtime(), {message: /ENOTFOUND/});
		t.is(attempts, expected);
		t.true(client.hasLostRealtime());
	}

	// For good: Instagram answered
	answer = async () => {
		throw new Error('login_required');
	};

	await t.throwsAsync(client.retryRealtime(), {message: 'login_required'});
	t.false(client.hasLostRealtime());

	// Closed while the answer was on its way
	answer = async () => {
		await client.shutdown();
		return {seq_id: 1, snapshot_at_ms: 1};
	};

	await client.retryRealtime();
	t.not(client.getRealtimeStatus(), 'connected');
	inner.realtimeStatus = 'error';
	await client.retryRealtime();
	t.is(attempts, 4);
});

test('nothing is marked once the app closes, or while requests are paused', async t => {
	const {client, requests} = makeClient();
	const inner = client as unknown as {
		realtime: unknown;
		realtimeStatus: string;
		requestGuard: {restore: (pause: unknown) => void};
	};
	let problem: (() => void) | undefined;
	inner.realtimeStatus = 'connected';
	inner.realtime = {
		direct: {
			markAsSeen: async () =>
				new Promise((_, reject) => {
					problem = () => {
						reject(new Error('closed'));
					};
				}),
		},
	};
	const marking = client.markItemAsSeen('7', '1');
	await client.shutdown();
	problem!();
	await marking;
	t.deepEqual(requests, []);

	inner.requestGuard.restore({pausedUntil: Date.now() + 60_000, strikes: 1});
	await t.throwsAsync(client.markItemAsSeen('7', '1'), {
		message: /slow down/,
	});
});

test('the logs say what something looks like, not what it says', t => {
	t.is(
		describeShape({
			path: '/direct_v2/threads/340282/items/99/reactions',
			emoji: '❤',
			1002: {name: 'Alice'},
			alice: 1,
			bob: 2,
			item_carol_1003: 3,
		}),
		'#:object, path=/direct_v2/threads/#/items/#/reactions, emoji:string, …:number×2, item_…_#:number',
	);
	t.is(
		describeShape({path: '/direct_v2/threads/alice/Ab3-x'}),
		'path=/direct_v2/threads/…/…',
	);
	// Words of Instagram can be the name of someone too
	t.is(
		describeShape({path: '/direct_v2/inbox/threads/story/items/reel/likes'}),
		'path=/direct_v2/inbox/threads/…/items/…/likes',
	);
	t.is(
		describeError(
			Object.assign(new Error('alice wrote hello'), {
				name: 'IgResponseError',
				response: {statusCode: 400, body: {message: 'alice'}},
			}),
		),
		'IgResponseError 400',
	);
	t.is(describeShape(undefined), 'undefined');
	t.is(
		describeAddress(
			'https://www.instagram.com/stories/alice/123?igsh=secret&alice=1&bob=2',
		),
		'https://www.instagram.com/stories/…/#?igsh&…×2',
	);
	// Someone can be called like that
	t.is(
		describeAddress('https://www.instagram.com/stories/reel/123/'),
		'https://www.instagram.com/stories/…/#',
	);
	t.is(
		describeAddress('https://www.instagram.com/reel/Cx1_ab/'),
		'https://www.instagram.com/reel/…',
	);
	t.is(describeAddress('https://alice.example/me'), 'https://…/…');
	t.is(describeAddress('alice://secret'), '…://…');
	t.is(describeAddress('alice'), 'not an address');
	t.is(describeAddress(undefined), 'no address');
});
