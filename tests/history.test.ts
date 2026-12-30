/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import type {MessagePage, TextMessage} from '../source/chat/types.js';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {ConfigManager} = await import('../source/config.js');
const {History} = await import('../source/chat/history.js');
const {Inbox} = await import('../source/chat/inbox.js');
const {receiveMessage} = await import('../source/chat/chat-updates.js');

const AT_ONCE = 10;
test.before(async () => {
	await ConfigManager.getInstance().set('chat.messagesAtOnce', AT_ONCE);
});

const makeMessage = (number: number): TextMessage => ({
	id: String(number),
	threadId: 'alice',
	itemType: 'text',
	text: `number ${number}`,
	timestamp: new Date(number * 1000),
	userId: 'alice',
	username: 'alice',
	isOutgoing: false,
});

/** All the numbers from one to the other */
const range = (first: number, last: number) =>
	Array.from({length: last - first + 1}, (_, index) => first + index);

/** The chat as the service has it, which the test can change */
const makeHistory = (length: number) => {
	const messages = range(1, length).map(number => makeMessage(number));
	const requests: string[] = [];
	const connector = {
		folders: [],
		async getMessages(
			threadId: string,
			{cursor, limit}: {cursor?: string; limit: number},
		): Promise<MessagePage> {
			requests.push(cursor ? `${threadId} before ${cursor}` : threadId);
			const end = cursor ? Number(cursor) : messages.length;
			const start = Math.max(0, end - limit);
			return {
				messages: messages.slice(start, end),
				cursor: start > 0 ? String(start) : undefined,
			};
		},
	};
	const history = new History(
		connector,
		new Inbox({...connector, getService: () => ({id: 'service'})} as never),
	);
	const getShown = () => history.getShown('alice').map(({id}) => Number(id));
	return {history, messages, requests, getShown};
};

test('a chat opened again shows what it had without asking', async t => {
	const {history, requests, getShown} = makeHistory(35);
	history.open('alice');
	t.false(history.isLoaded('alice'));
	t.true(await history.load('alice'));
	t.deepEqual(getShown(), range(26, 35));

	// What arrives while another one is open is there too
	history.open('bob');
	history.change('alice', messages =>
		receiveMessage(messages, makeMessage(36)),
	);
	history.open('alice');
	t.true(history.isLoaded('alice'));
	t.false(history.isBehind('alice'));
	t.deepEqual(getShown(), range(27, 36));
	t.deepEqual(requests, ['alice']);
});

test('older messages are asked for only once', async t => {
	const {history, requests, getShown} = makeHistory(24);
	history.open('alice');
	await history.load('alice');
	t.false(history.showOlder('alice'));
	t.true(history.hasOlder('alice'));
	await history.loadOlder('alice');
	t.deepEqual(getShown(), range(5, 24));

	history.open('alice');
	t.deepEqual(getShown(), range(15, 24));
	t.true(history.showOlder('alice'));
	t.deepEqual(getShown(), range(5, 24));
	t.deepEqual(requests, ['alice', 'alice before 14']);

	// Until there are no more
	await history.loadOlder('alice');
	t.deepEqual(getShown(), range(1, 24));
	t.false(history.hasOlder('alice'));
	t.false(history.showOlder('alice'));
	await history.loadOlder('alice');
	t.is(requests.length, 3);
});

test('what is added or taken away leaves the others where they are', async t => {
	const {history, getShown} = makeHistory(30);
	history.open('alice');
	await history.load('alice');
	await history.loadOlder('alice');
	history.open('alice');
	const shown = history.getShown('alice');
	t.is(history.getShown('alice'), shown);

	history.change('alice', messages => [...messages, makeMessage(31)]);
	t.deepEqual(getShown(), range(21, 31));
	// Also when it is the first one on screen that goes away
	history.change('alice', messages => messages.filter(({id}) => id !== '21'));
	t.deepEqual(getShown(), range(22, 31));
	history.change('alice', messages => messages);
	t.deepEqual(getShown(), range(22, 31));
	t.is(history.getMessage('alice', '15')?.id, '15');
	t.is(history.getMessage('alice', '21'), undefined);
});

test('what may be missing is asked for when the chat is opened', async t => {
	const {history, messages, requests, getShown} = makeHistory(15);
	history.open('alice');
	await history.load('alice');
	history.expire('alice');
	messages.push(makeMessage(16));
	history.open('alice');
	t.true(history.isBehind('alice'));
	t.deepEqual(getShown(), range(6, 15));
	t.true(await history.load('alice'));
	t.false(history.isBehind('alice'));
	t.deepEqual(getShown(), range(6, 16));
	// Nothing new
	t.false(await history.load('alice'));

	// Too many came meanwhile: those in between are not here, so it starts again
	messages.push(...range(17, 40).map(number => makeMessage(number)));
	await history.load('alice');
	t.deepEqual(getShown(), range(31, 40));
	t.true(history.hasOlder('alice'));
	await history.loadOlder('alice');
	t.deepEqual(getShown(), range(21, 40));
	t.is(requests.length, 5);
});

test.serial(
	'after half an hour a chat starts again from a new page',
	async t => {
		const {history, messages, getShown} = makeHistory(30);
		const {now} = Date;
		t.teardown(() => {
			Date.now = now;
		});
		history.open('alice');
		await history.load('alice');
		await history.loadOlder('alice');

		Date.now = () => now() + 31 * 60_000;
		// Taken away by who wrote it, and nobody said so
		messages.splice(14, 1);
		history.open('alice');
		t.true(history.isBehind('alice'));
		// Meanwhile there is something to read
		t.deepEqual(getShown(), range(21, 30));
		await history.load('alice');
		t.false(history.isBehind('alice'));
		await history.loadOlder('alice');
		t.deepEqual(getShown(), [...range(10, 14), ...range(16, 30)]);
	},
);

test('only what came live is not a chat', async t => {
	const {history, getShown} = makeHistory(14);
	history.change('alice', messages => [...messages, makeMessage(14)]);
	t.false(history.isLoaded('alice'));
	history.open('alice');
	// Something new can come before the first page
	const latest = {...makeMessage(15), timestamp: new Date()};
	history.change('alice', messages => [...messages, latest]);
	t.false(history.isLoaded('alice'));
	await history.load('alice');
	t.deepEqual(getShown(), range(5, 15));
});

test('the chats opened longest ago are let go', async t => {
	const {history} = makeHistory(14);
	history.open('alice');
	await history.load('alice');
	for (let index = 0; index < 49; index++) history.open(`other ${index}`);
	t.true(history.isLoaded('alice'));
	history.open('one more');
	t.false(history.isLoaded('alice'));
});
