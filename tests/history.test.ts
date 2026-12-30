/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import type {MessagePage, TextMessage} from '../source/chat/types.js';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';
import {makeGate, makeThread} from './_fake-chat.js';

const {ConfigManager} = await import('../source/config.js');
const {History} = await import('../source/chat/history.js');
const {Inbox} = await import('../source/chat/inbox.js');
const {replaceMessage} = await import('../source/chat/chat-updates.js');

const AT_ONCE = 10;
test.before(async () => {
	await ConfigManager.getInstance().set('chat.messagesAtOnce', AT_ONCE);
});

/** @param second - Services without anything smaller have many in the same one */
const makeMessage = (number: number, second = number): TextMessage => ({
	id: String(number),
	threadId: 'alice',
	itemType: 'text',
	text: `number ${number}`,
	timestamp: new Date(second * 1000),
	microseconds: second * 1_000_000 + number,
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
	const delays: Array<Promise<void>> = [];
	const connector = {
		folders: [],
		async getMessages(
			threadId: string,
			{cursor, limit}: {cursor?: string; limit: number},
		): Promise<MessagePage> {
			requests.push(cursor ? `${threadId} before ${cursor}` : threadId);
			const end = cursor ? Number(cursor) : messages.length;
			const start = Math.max(0, end - limit);
			// As it is when it is asked for, however long the answer takes
			const page = {
				messages: messages.slice(start, end),
				cursor: start > 0 ? String(start) : undefined,
			};
			await delays.shift();
			return page;
		},
	};
	const getService = () => ({id: 'service'});
	const inbox = new Inbox({...connector, getService} as never);
	const history = new History(connector, inbox);
	const getShown = () => history.getShown('alice').map(({id}) => Number(id));
	/** It is written now, and told by the live connection */
	const receive = (number: number, second?: number) => {
		const message = makeMessage(number, second);
		messages.push(message);
		inbox.receive(message);
		history.receive(message);
	};

	return {history, inbox, messages, requests, delays, getShown, receive};
};

test('only recent chats of the selected service are due, one at a time', async t => {
	const {history, delays, requests} = makeHistory(3);
	const interval = 300_000;
	const due = (now: number) =>
		history.nextCheck(id => id !== 'other', interval, now);
	for (const id of ['old', 'alice', 'bob', 'other', 'carol']) {
		history.open(id);
		// eslint-disable-next-line no-await-in-loop -- visit one chat at a time
		await history.load(id);
	}

	const now = Date.now();
	t.is(due(now), undefined);
	t.is(due(now + interval), 'carol');
	const {gate, open} = makeGate();
	delays.push(gate);
	const first = history.load('carol', true);
	const same = history.load('carol', true);
	t.true(history.isChecking('carol'));
	t.is(due(now + interval), undefined);
	open();
	await Promise.all([first, same]);
	t.is(requests.length, 6);
	t.false(history.isChecking('carol'));
	// A recently checked chat keeps its place in the cap. A fourth,
	// older chat never starts another round of requests.
	const fresh = new Set(['carol']);
	history.getAskedTime = id => (fresh.has(id) ? now + interval : now);
	t.is(due(now + interval), 'bob');
	fresh.add('bob');
	t.is(due(now + interval), 'alice');
	fresh.add('alice');
	t.is(due(now + interval), undefined);
	history.close();
	t.is(due(now + 31 * 60_000), undefined);
	history.open('bob');
	t.is(due(now + 31 * 60_000), 'bob');
	history.open('empty');
	t.is(due(now + 31 * 60_000), undefined);
});

test('a failed check holds reads and cannot be cleared by a cached response', async t => {
	const requests: boolean[] = [];
	const connector = {
		folders: [],
		getService: () => ({id: 'phone'}),
		async getMessages(_id: string, {recheck}: {recheck?: boolean}) {
			requests.push(Boolean(recheck));
			if (requests.length === 2) throw new Error('offline');
			return {
				messages: [makeMessage(1)],
				cursor: undefined,
				wasChecked: recheck,
			};
		},
	};
	const history = new History(connector, new Inbox(connector as never));
	history.open('alice');
	await history.load('alice');
	await t.throwsAsync(history.load('alice', true), {message: 'offline'});
	t.true(history.isIncomplete('alice'));
	t.false(history.isChecking('alice'));
	t.is(history.getCheckedTime('alice'), undefined);
	t.is(history.getShown('alice').length, 1);
	await history.load('alice');
	t.deepEqual(requests, [false, true, true]);
	t.false(history.isIncomplete('alice'));
	t.truthy(history.getCheckedTime('alice'));
});

test('a chat opened again shows what it had without asking', async t => {
	const {history, requests, getShown, receive} = makeHistory(35);
	history.open('alice');
	t.false(history.isLoaded('alice'));
	t.true(await history.load('alice'));
	t.deepEqual(getShown(), range(26, 35));

	// What arrives while another one is open is there too
	history.open('bob');
	receive(36);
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
	const {history, inbox, messages, requests, getShown} = makeHistory(15);
	history.open('alice');
	await history.load('alice');
	inbox.readState.noteIncomplete('alice');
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

test('what comes after an interruption does not hide what was missed', async t => {
	const {history, inbox, messages, getShown, receive} = makeHistory(10);
	history.open('alice');
	await history.load('alice');
	inbox.readState.interrupt('service');
	messages.push(...range(11, 39).map(number => makeMessage(number)));
	inbox.readState.resume('service');

	// The first one after it comes before anyone asks for the others
	receive(40);
	t.deepEqual(getShown(), [...range(1, 10), 40]);
	t.true(history.isBehind('alice'));
	await history.load('alice');
	t.false(history.isBehind('alice'));
	t.deepEqual(getShown(), range(31, 40));
	await history.loadOlder('alice');
	t.deepEqual(getShown(), range(21, 40));

	// With only a few missed, what was here stays
	inbox.readState.interrupt('service');
	messages.push(makeMessage(41));
	inbox.readState.resume('service');
	receive(42);
	await history.load('alice');
	t.deepEqual(getShown(), range(21, 42));
});

test('nothing stays missing in the middle, whenever that is known', async t => {
	for (const isSameSecond of [true, false]) {
		for (const isKnownBefore of [true, false]) {
			const {history, messages, getShown, receive} = makeHistory(0);
			const second = isSameSecond ? 1 : undefined;
			const add = (first: number, last: number) => {
				messages.push(
					...range(first, last).map(number => makeMessage(number, second)),
				);
			};

			add(1, 10);
			history.open('alice');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await history.load('alice');
			add(11, 39);
			if (isKnownBefore) history.noteIncomplete('alice');
			receive(40, second);
			if (!isKnownBefore) history.noteIncomplete('alice');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await history.load('alice');
			t.deepEqual(getShown(), range(31, 40));
			t.true(history.hasOlder('alice'));
		}
	}
});

test('if the first page was taken back the chat still opens with messages', async t => {
	const {history, delays, requests, getShown} = makeHistory(40);
	history.open('alice');
	const {gate, open: answer} = makeGate();
	delays.push(gate);
	const loading = history.load('alice');
	history.edit('alice', messages =>
		messages.filter(({id}) => Number(id) <= 30),
	);
	answer();
	await loading;
	t.deepEqual(getShown(), range(21, 30));
	t.deepEqual(requests, ['alice', 'alice before 30']);
	await history.loadOlder('alice');
	t.deepEqual(getShown(), range(11, 30));
});

test('going back does not stop at messages taken back meanwhile', async t => {
	const {history, delays, requests, getShown} = makeHistory(40);
	history.open('alice');
	await history.load('alice');
	const {gate, open: answer} = makeGate();
	delays.push(gate);
	const loading = history.loadOlder('alice');
	const isGone = (id: string) => range(21, 30).includes(Number(id));
	history.edit('alice', messages => messages.filter(({id}) => !isGone(id)));
	answer();
	await loading;
	t.deepEqual(getShown(), [...range(11, 20), ...range(31, 40)]);
	t.true(history.hasOlder('alice'));
	t.is(requests.length, 3);
});

test('a chat that was empty can be asked for what came before', async t => {
	const {history, inbox, messages, getShown} = makeHistory(0);
	history.open('alice');
	await history.load('alice');
	inbox.readState.noteIncomplete('alice');
	messages.push(...range(1, 25).map(number => makeMessage(number)));
	await history.load('alice');
	t.deepEqual(getShown(), range(16, 25));
	await history.loadOlder('alice');
	t.deepEqual(getShown(), range(6, 25));
});

test('a late answer does not undo what changed since it was asked for', async t => {
	const {history, inbox, delays, getShown} = makeHistory(12);
	const edited = {...makeMessage(8), text: 'corrected', isEdited: true};
	const editAll = () => {
		inbox.changeMessage(edited);
		history.edit('alice', messages => replaceMessage(messages, edited));
		inbox.removeMessages('alice', ['9']);
		history.edit('alice', messages => messages.filter(({id}) => id !== '9'));
	};

	history.open('alice');
	await history.load('alice');
	for (const isOlder of [false, true]) {
		const {gate, open: answer} = makeGate();
		delays.push(gate);
		const loading = isOlder
			? history.loadOlder('alice')
			: history.load('alice');
		editAll();
		answer();
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await loading;
		t.deepEqual(getShown(), [...range(isOlder ? 1 : 3, 8), ...range(10, 12)]);
		t.like(history.getMessage('alice', '8'), {text: 'corrected'});
	}
});

test('something written from the phone is asked for', async t => {
	const {history, inbox, messages, getShown} = makeHistory(10);
	const load = (last: TextMessage, askedAt = inbox.now()) => {
		const thread = makeThread('alice', {
			unread: false,
			lastMessage: last,
			lastActivity: last.timestamp,
		});
		inbox.addFirstPage('all', {threads: [thread], hasMore: false, askedAt});
	};

	const before = inbox.now();
	history.open('alice');
	await history.load('alice');
	load(messages.at(-1)!);
	t.false(history.isBehind('alice'));

	const mine = {...makeMessage(11), isOutgoing: true};
	messages.push(mine);
	// An answer from before the messages says nothing
	load(mine, before);
	t.false(history.isBehind('alice'));
	load(mine);
	t.true(history.isBehind('alice'));
	history.open('alice');
	await history.load('alice');
	t.false(history.isBehind('alice'));
	t.deepEqual(getShown(), range(1, 11));
});

test('a chat does not grow forever while the app is open', async t => {
	const {history, getShown, receive} = makeHistory(10);
	history.open('alice');
	await history.load('alice');
	for (const number of range(11, 520)) receive(number);
	// It is on screen: it starts again when it is opened
	t.is(getShown().length, 520);
	history.open('alice');
	t.true(history.isBehind('alice'));
	await history.load('alice');
	t.deepEqual(getShown(), range(511, 520));

	// Not on screen anymore, whether another one is or not
	let last = 520;
	const close = () => {
		history.close();
	};

	const openBob = () => {
		history.open('bob');
	};

	for (const leave of [close, openBob]) {
		history.open('alice');
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await history.load('alice');
		leave();
		for (const number of range(last + 1, last + 500)) receive(number);
		last += 500;
		t.false(history.isLoaded('alice'));
	}

	history.open('alice');
	await history.load('alice');
	for (const number of range(last + 1, last + 500)) receive(number);
	t.true(history.isLoaded('alice'));
	history.close();
	t.false(history.isLoaded('alice'));
});
