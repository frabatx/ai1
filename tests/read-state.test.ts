/* eslint-disable @typescript-eslint/no-unsafe-call */

import test, {type ExecutionContext} from 'ava';
import type {ServiceInfo} from '../source/chat/connector.js';
import type {Message, Thread} from '../source/chat/types.js';
import {Inbox} from '../source/chat/inbox.js';
import {isHidden} from '../source/chat/thread-utils.js';
import {makeGate} from './_fake-chat.js';

// What is to read, whatever comes twice, late or together. Times are in seconds

const makeItem = (
	id: string,
	seconds: number,
	changes: Partial<Message> = {},
): Message => {
	const message = {
		id,
		threadId: 'a',
		itemType: 'text',
		text: id,
		isOutgoing: false,
		userId: '2',
		username: 'alice',
		microseconds: seconds * 1_000_000,
		timestamp: new Date(seconds * 1000),
		...changes,
	};
	return message as Message;
};

const own = {isOutgoing: true};
/** There are older messages before those of a page */
const cursor = 'older';
const makeLike = (id: string, seconds: number) =>
	makeItem(id, seconds, {itemType: 'placeholder', isHidden: true});

const makeThread = (
	lastMessage: Message | undefined,
	unread = false,
	changes: Partial<Thread> = {},
): Thread => ({
	id: 'a',
	title: 'alice',
	users: [],
	lastMessage,
	lastActivity: lastMessage?.timestamp ?? new Date(0),
	unread,
	muted: false,
	...changes,
});

const service: ServiceInfo = {
	id: 'service',
	name: 'Service',
	shortName: 'SE',
	colors: ['red'],
};

const makeInbox = (...threads: Thread[]) => {
	const sent: string[] = [];
	const answer: {gate?: Promise<void>; problem?: Error} = {};
	const inbox = new Inbox({
		folders: [
			{id: 'primary', label: 'Primary', service},
			{id: 'requests', label: 'Requests', isRequests: true, service},
		],
		getService: () => service,
		async markAsSeen(_threadId, messageId, isLive) {
			sent.push(`${messageId}${isLive ? ' live' : ''}`);
			await answer.gate;
			if (answer.problem) throw answer.problem;
		},
	});
	const load = (loaded: Thread[], askedAt = inbox.now(), hasMore = true) => {
		inbox.addFirstPage('primary', {threads: loaded, hasMore, askedAt});
	};

	const show = () =>
		inbox
			.getList('primary')!
			.threads.map(
				({unread, lastMessage}) => `${unread ? '*' : ''}${lastMessage?.id}`,
			)
			.join(' ');
	/** What reading these messages tells the sender */
	const read = async (...messages: Message[]) => {
		const receipt = inbox.readState.getReceipt('a', messages);
		if (receipt) await inbox.readState.mark('a', receipt);
		return receipt?.item.id;
	};

	const openChat = (...messages: Message[]) => {
		inbox.addPage('a', {messages, cursor}, inbox.now());
	};

	load(threads);
	// As Instagram gives it: what the list tells is there, if it is a message
	openChat(
		...threads.flatMap(({id, lastMessage}) =>
			id === 'a' && lastMessage && !isHidden(lastMessage) ? [lastMessage] : [],
		),
	);
	return {inbox, sent, answer, load, openChat, show, read};
};

const passTime = (t: ExecutionContext, ms: number) => {
	const {now} = Date;
	Date.now = () => now() + ms;
	t.teardown(() => {
		Date.now = now;
	});
};

test.serial('what comes twice or late is news only once', async t => {
	const first = makeItem('first', 10);
	const {inbox, show, read} = makeInbox(makeThread(first));
	t.is(show(), 'first');
	// The live connection repeats what the list already told
	t.false(inbox.receive(first));
	t.is(show(), 'first');

	const next = makeItem('next', 12);
	t.true(inbox.receive(next));
	t.false(inbox.receive(next));
	t.is(show(), '*next');
	t.is(await read(first, next), 'next');
	t.false(inbox.receive(next));
	t.is(show(), 'next');

	// Late: older than what is shown, but new all the same
	t.true(inbox.receive(makeItem('late', 11)));
	t.is(show(), '*next');

	// Told by the list first: the user still has to know
	const {inbox: other} = makeInbox(makeThread(first, true));
	t.true(other.receive(first));
	t.false(other.receive(first));
});

test.serial('what was sent from here does not hide the rest', async t => {
	const like = makeLike('like', 10);
	const {inbox, show, read} = makeInbox(makeThread(makeItem('first', 9)));
	inbox.receive(like);
	t.is(await read(makeItem('first', 9)), 'like');
	// The clock of this computer is ahead
	inbox.addOwn(makeItem('mine', 99, {...own, delivery: 'sent'}));
	t.is(show(), 'mine');
	t.false(inbox.receive(like));
	t.is(show(), 'mine');
	t.true(inbox.receive(makeItem('answer', 12)));
	t.is(show(), '*answer');

	// Instagram sent it back before saying that it was sent
	inbox.receive(makeItem('again', 13, own));
	inbox.receive(makeItem('news', 14));
	inbox.addOwn(makeItem('again', 99, {...own, delivery: 'sent'}));
	t.is(show(), '*news');
});

test.serial('things of the same millisecond keep their order', t => {
	const first = makeItem('first', 1.000_001);
	const second = makeItem('second', 1.000_002);
	for (const items of [
		[first, second],
		[second, first],
	]) {
		const {inbox} = makeInbox(makeThread(makeItem('older', 1)));
		for (const item of items) inbox.receive(item);
		t.is(inbox.readState.getReceipt('a')!.item.id, 'second');
	}
});

test.serial('the receipt is for the last thing in front', async t => {
	const received = makeItem('received', 1);
	const mine = makeItem('mine', 2, own);
	const sending = makeItem('x', 3, {...own, delivery: 'sending'});
	const {inbox, read, sent} = makeInbox(makeThread(mine));
	t.is(await read(received, mine), undefined);

	// Put back by hand, with nothing new
	inbox.readState.markUnread('a');
	t.is(await read(received, mine, sending), 'mine');
	t.is(await read(received, mine, sending), undefined);

	const like = makeLike('like', 4);
	inbox.receive(like);
	t.is(await read(received, mine, sending), 'like');

	// Something older that comes late: Instagram already has the rest
	const late = makeItem('late', 1.5);
	inbox.receive(late);
	t.is(await read(received, late, mine), 'mine');
	t.is(await read(received, late, mine), undefined);
	t.deepEqual(sent, ['mine', 'like', 'mine']);
});

test.serial('what is not shown is never marked, nor what follows', async t => {
	const shown = makeItem('shown', 1);
	const answer = makeItem('answer', 3, {itemType: 'placeholder'});
	const {inbox, read, show, load} = makeInbox(makeThread(answer, true));
	t.is(await read(shown), undefined);
	inbox.receive(makeLike('like', 4));
	t.is(await read(shown), undefined);

	const between = makeItem('between', 2);
	inbox.receive(between);
	t.is(await read(shown, between), 'between');
	t.is(await read(shown, between), undefined);
	t.is(show(), '*like');

	// From the list the user can say that it is read all the same
	const receipt = inbox.readState.getReceipt('a')!;
	t.is(receipt.item.id, 'like');
	await inbox.readState.mark('a', receipt);
	t.is(show(), 'like');
	load([makeThread(answer, true)]);
	t.is(show(), 'answer');
});

test.serial(
	'what comes while the receipt is on its way stays to read',
	async t => {
		const first = makeItem('first', 1);
		const {inbox, show, read, answer} = makeInbox(makeThread(first, true));
		const {gate, open} = makeGate();
		answer.gate = gate;
		const reading = read(first);
		inbox.receive(makeItem('second', 2));
		inbox.receive(makeItem('mine', 3, own));
		open();
		await reading;
		t.is(show(), '*mine');
	},
);

test.serial(
	'a receipt asked twice is sent once, and again if it failed',
	async t => {
		const first = makeItem('first', 1);
		const {show, read, answer, sent} = makeInbox(makeThread(first, true));
		let {gate, open} = makeGate();
		answer.gate = gate;
		answer.problem = new Error('no');
		const failed = [read(first), read(first)];
		open();
		for (const {status} of await Promise.allSettled(failed)) {
			t.is(status, 'rejected');
		}

		t.is(show(), '*first');
		answer.problem = undefined;
		({gate, open} = makeGate());
		answer.gate = gate;
		const worked = [read(first), read(first)];
		open();
		await Promise.all(worked);
		t.is(show(), 'first');
		t.deepEqual(sent, ['first', 'first']);
	},
);

test.serial('the list says what was read on the phone', async t => {
	const first = makeItem('first', 1);
	const second = makeItem('second', 2);
	const {inbox, show, load, read} = makeInbox(makeThread(first, true));
	load([makeThread(first)]);
	t.is(show(), 'first');

	// It may not know yet of what has just come, but later it does
	const askedBefore = inbox.now();
	inbox.receive(second);
	load([makeThread(first)], askedBefore);
	t.is(show(), '*second');
	load([makeThread(first)]);
	t.is(show(), '*first');
	passTime(t, 61_000);
	load([makeThread(first)]);
	t.is(show(), 'first');

	// Marked there after having been read here
	inbox.receive(makeItem('third', 3));
	const third = makeItem('third', 3);
	t.is(await read(first, second, third), 'third');
	const marked = makeThread(third, true, {isMarkedUnread: true});
	load([makeThread(third, true)]);
	t.is(show(), 'third');
	load([marked]);
	t.is(show(), 'third');
	passTime(t, 61_000);
	load([makeThread(third, true)]);
	t.is(show(), 'third');
	load([marked]);
	t.is(show(), '*third');
});

test.serial('a message taken back is no longer to read', t => {
	const first = makeItem('first', 1);
	const {inbox, show} = makeInbox(makeThread(first));
	inbox.receive(makeItem('gone', 2));
	const page = {messages: [first], cursor};
	inbox.addPage('a', page, inbox.now());
	t.is(show(), '*gone');
	passTime(t, 61_000);
	inbox.addPage('a', page, inbox.now());
	t.is(show(), 'gone');
});

test.serial('a page of messages can have news', async t => {
	const first = makeItem('first', 1);
	const {inbox, show, read} = makeInbox(makeThread(first));
	const older = makeItem('older', 0.5);
	const news = makeItem('news', 2);
	inbox.addPage('a', {messages: [older, first], cursor}, inbox.now());
	t.is(show(), 'first');
	const activity = makeLike('like', 3);
	inbox.addPage('a', {messages: [first, news], activity, cursor}, inbox.now());
	t.is(show(), '*first');
	t.is(await read(older, first, news), 'like');
});

test.serial('a late answer keeps what is new on both sides', t => {
	const make = (id: string, seconds: number, changes: Partial<Thread> = {}) =>
		makeThread(makeItem(`${id}${seconds}`, seconds, {threadId: id}), false, {
			id,
			...changes,
		});
	const {inbox, show, load} = makeInbox(make('b', 9), make('a', 8));

	// Changed here, but the answer has something newer
	let askedAt = inbox.now();
	inbox.setSeenByOthers(makeItem('a8', 8, {threadId: 'a'}));
	load([make('a', 10, {unread: true, muted: true}), make('b', 9)], askedAt);
	t.is(show(), '*a10 b9');
	t.true(inbox.getThread('a')!.muted);

	// Something that the answer does not know
	askedAt = inbox.now();
	inbox.receive(makeItem('b11', 11, {threadId: 'b'}));
	load([make('a', 10, {title: 'renamed'}), make('b', 9)], askedAt);
	t.is(show(), '*b11 a10');
	t.is(inbox.getThread('a')!.title, 'renamed');

	// The next page: newer rows, in their place, and no asterisk back
	inbox.addNextPage('primary', {
		threads: [make('a', 10, {title: 'again'}), make('c', 7)],
		hasMore: false,
		askedAt: inbox.now(),
	});
	t.is(show(), '*b11 a10 c7');
	t.is(inbox.getThread('a')!.title, 'again');
	t.false(inbox.getList('primary')!.hasMore);
});

test.serial('a next page does not bring an asterisk back', async t => {
	const first = makeItem('first', 1);
	const {inbox, show, read} = makeInbox(makeThread(first, true));
	await read(first);
	inbox.addNextPage('primary', {
		threads: [makeThread(first, true)],
		hasMore: false,
		askedAt: inbox.now(),
	});
	t.is(show(), 'first');
});

test.serial('a chat is the same in every folder, and when open', t => {
	const first = makeItem('first', 1);
	const {inbox, load} = makeInbox(makeThread(first));
	const askedAt = inbox.now();
	const page = {threads: [makeThread(first)], hasMore: false, askedAt};
	inbox.addFirstPage('general', page);
	inbox.open(makeThread(first));
	inbox.receive(makeItem('second', 2));
	inbox.addFirstPage('general', {...page, threads: [], askedAt: inbox.now()});
	load([], inbox.now(), false);
	t.false(inbox.isListed('a'));
	t.like(inbox.getThread('a'), {unread: true, lastMessage: {id: 'second'}});

	// Found by searching, as it was some minutes ago
	const old = inbox.open(makeThread(first));
	t.like(old, {unread: true, lastMessage: {id: 'second'}});
	const found = makeThread(makeItem('x', 1, {threadId: 'new'}), false);
	t.false(inbox.open({...found, id: 'new'}).unread);

	const request = makeThread(first, true, {id: 'r', isRequest: true});
	inbox.addFirstPage('requests', {
		threads: [request],
		hasMore: false,
		askedAt: inbox.now(),
	});
	inbox.accept(request);
	t.deepEqual(inbox.getList('requests')!.threads, []);
	t.like(inbox.getThread('r'), {isRequest: false, unread: true});
});

test.serial('a list a bit behind does not undo what was done here', t => {
	const first = makeItem('first', 1);
	const {inbox, show, load} = makeInbox(makeThread(first));
	inbox.readState.markUnread('a');
	load([makeThread(first)]);
	t.is(show(), '*first');
	passTime(t, 61_000);
	load([makeThread(first)]);
	t.is(show(), 'first');

	inbox.receive(makeLike('like', 2));
	load([makeThread(first)]);
	t.is(show(), '*first');
	passTime(t, 61_000);
	load([makeThread(first)]);
	t.is(show(), 'first');
});

test.serial('after an interruption only a new page has it all', async t => {
	const first = makeItem('first', 1);
	const missed = makeItem('missed', 2);
	const like = makeLike('like', 3);
	const live = makeItem('live', 4);
	const {inbox, read, load, openChat, sent} = makeInbox(makeThread(first));
	openChat(first);
	inbox.readState.interrupt(service.id);
	inbox.readState.resume(service.id);
	t.true(inbox.readState.isBehind('a', () => true));

	// The list tells of the like, and not of what came before it
	load([makeThread(like, true)]);
	t.is(await read(first), undefined);
	inbox.receive(live);
	t.is(await read(first, live), undefined);
	inbox.addPage('a', {messages: [first, missed, live], cursor}, inbox.now());
	t.false(inbox.readState.isBehind('a', () => true));
	t.is(await read(first, live), undefined);
	t.is(await read(first, missed, live), 'live');
	t.deepEqual(sent, ['live']);

	// Without a live connection a page is enough for what it has
	const second = makeItem('second', 5);
	openChat(first, missed, live, second);
	inbox.readState.interrupt(service.id);
	inbox.receive(makeItem('third', 6));
	t.is(await read(live, second, makeItem('third', 6)), 'second');
});

test.serial(
	'a page loaded without connection has nothing after it',
	async t => {
		const first = makeItem('first', 1);
		const like = makeLike('like', 4);
		const {inbox, read, load, openChat} = makeInbox(makeThread(first));
		inbox.readState.interrupt(service.id);
		openChat(first);
		t.true(inbox.readState.isBehind('a', () => true));
		// Live again, but not from where it stopped: something came at 3
		inbox.receive(like);
		t.is(await read(first), undefined);
		inbox.readState.resume(service.id);
		t.is(await read(first), undefined);
		t.true(inbox.readState.isBehind('a', () => true));
		openChat(first, makeItem('missed', 3));
		t.is(await read(first), undefined);
		t.is(await read(first, makeItem('missed', 3)), 'like');

		// What was known before asking for the page has nothing missing before it
		inbox.readState.interrupt(service.id);
		load([makeThread(makeLike('second like', 5), true)]);
		openChat(first, makeItem('missed', 3));
		t.is(await read(first, makeItem('missed', 3)), 'second like');
	},
);

test.serial('a list that says nothing of the last thing undoes nothing', t => {
	const first = makeItem('first', 1);
	const {inbox, show, load} = makeInbox(makeThread(first));
	inbox.receive(makeLike('like', 2));
	load([makeThread(undefined)]);
	t.true(show().startsWith('*'));
	passTime(t, 61_000);
	load([makeThread(undefined)]);
	t.false(show().startsWith('*'));
});

test.serial('the oldest message of a chat can be taken back too', async t => {
	const {inbox, read, show} = makeInbox(makeThread(undefined));
	const second = makeItem('second', 2);
	inbox.receive(makeItem('gone', 1));
	inbox.receive(second);
	passTime(t, 61_000);
	const messages = [second];
	// There may be more before it
	inbox.addPage('a', {messages, cursor}, inbox.now());
	t.is(await read(second), undefined);
	inbox.addPage('a', {messages, cursor: undefined}, inbox.now());
	t.is(await read(second), 'second');
	t.is(show(), 'second');
});

test.serial('the list alone can have missed something', async t => {
	const first = makeItem('first', 1);
	const {inbox, read, load, openChat} = makeInbox(makeThread(first));
	openChat(first);
	const askedAt = inbox.now();
	load([makeThread(makeLike('like', 3), true)]);
	t.is(await read(first), undefined);
	t.true(inbox.readState.isBehind('a', () => true));
	// Asked before the list answered
	inbox.addPage('a', {messages: [first], cursor}, askedAt);
	t.is(await read(first), undefined);
	openChat(first);
	t.false(inbox.readState.isBehind('a', () => true));
	t.is(await read(first), 'like');
});

test.serial('what the list told first still needs a page', async t => {
	const first = makeItem('first', 1);
	const like = makeLike('like', 3);
	const {inbox, read, load, openChat} = makeInbox(makeThread(first));
	openChat(first);
	load([makeThread(like, true)]);
	inbox.receive(like);
	t.is(await read(first), undefined);
	t.true(inbox.readState.isBehind('a', () => true));
	openChat(first, makeItem('missed', 2));
	t.is(await read(first), undefined);
	t.is(await read(first, makeItem('missed', 2)), 'like');
});

test.serial('a page that is behind does not end the wait', async t => {
	const first = makeItem('first', 1);
	const second = makeItem('second', 2);
	const third = makeItem('third', 3);
	const {inbox, read, load, openChat} = makeInbox(makeThread(first));
	openChat(first);
	load([makeThread(third, true)]);
	inbox.receive(third);
	openChat(first);
	t.true(inbox.readState.isBehind('a', () => true));
	t.is(await read(first, third), undefined);
	openChat(first, second, third);
	t.false(inbox.readState.isBehind('a', () => true));
	t.is(await read(first, third), undefined);
	t.is(await read(first, second, third), 'third');
});

test.serial('what was taken back never holds the rest', async t => {
	const first = makeItem('first', 1);
	const gone = makeItem('gone', 2);
	const next = makeItem('next', 3);
	for (const learn of [
		(inbox: Inbox) => {
			inbox.addPage('a', {messages: [first, gone], cursor}, inbox.now());
		},
		(inbox: Inbox) => {
			inbox.addFirstPage('primary', {
				threads: [makeThread(gone, true)],
				hasMore: false,
				askedAt: inbox.now(),
			});
		},
		(inbox: Inbox) => {
			inbox.receive(gone);
			for (let count = 0; count < 5001; count++) {
				inbox.receive(makeItem(`b${count}`, count, {threadId: 'b'}));
			}
		},
	]) {
		const {inbox, read, openChat, show} = makeInbox(makeThread(first));
		learn(inbox);
		t.true(show().startsWith('*'));
		passTime(t, 61_000);
		inbox.receive(next);
		openChat(first, next);
		// eslint-disable-next-line no-await-in-loop -- one after the other
		t.is(await read(first, next), 'next');
		t.is(show(), 'next');
	}
});

test.serial('an older answer never takes the place of a newer one', t => {
	const first = makeItem('first', 1);
	const {inbox, show, load} = makeInbox(makeThread(first));
	const askedAt = inbox.now();
	load([makeThread(first)]);
	const old = {threads: [makeThread(first, true)], hasMore: true, askedAt};
	inbox.addFirstPage('primary', old);
	inbox.addNextPage('primary', {...old, hasMore: false});
	inbox.addFirstPage('general', old);
	t.is(show(), 'first');
	t.true(inbox.getList('primary')!.hasMore);

	// An accepted request can still be among the others for a while
	const request = makeThread(first, true, {id: 'r', isRequest: true});
	const page = {threads: [request], hasMore: true};
	inbox.addFirstPage('requests', {...page, askedAt: inbox.now()});
	const askedBefore = inbox.now();
	inbox.accept(request);
	for (const at of [askedBefore, inbox.now()]) {
		inbox.addFirstPage('requests', {...page, askedAt: at});
		inbox.addNextPage('requests', {...page, askedAt: at});
		t.false(inbox.getThread('r')!.isRequest);
	}

	// The list on screen stays while the new one is on its way
	t.is(show(), 'first');
	t.is(inbox.getList('primary')!.loadedAt, 0);
});

test.serial('a page that stays behind never reads what it lacks', async t => {
	const first = makeItem('first', 1);
	const second = makeItem('second', 2);
	const third = makeItem('third', 3);
	const fourth = makeItem('fourth', 4);
	const {inbox, read, load, openChat} = makeInbox(makeThread(first));
	openChat(first);
	load([makeThread(third, true)]);
	inbox.receive(third);
	passTime(t, 61_000);
	inbox.receive(fourth);
	// It lacks also what has just come: it says nothing about the third
	openChat(first);
	t.true(inbox.readState.isBehind('a', () => true));
	t.is(await read(first, third, fourth), undefined);
	openChat(first, second, third, fourth);
	t.is(await read(first, third, fourth), undefined);
	t.is(await read(first, second, third, fourth), 'fourth');
});

test.serial(
	'a page asked for too early does not free what follows',
	async t => {
		const first = makeItem('first', 1);
		const second = makeItem('second', 2);
		const third = makeItem('third', 3);
		const messages = [first, second, third];
		for (const isLiveFirst of [true, false]) {
			const {inbox, read, openChat, sent} = makeInbox(makeThread(first));
			// The second came, but not whole
			inbox.readState.noteIncomplete('a');
			if (isLiveFirst) inbox.receive(third);
			openChat(first);
			if (!isLiveFirst) inbox.receive(third);
			t.true(inbox.readState.isBehind('a', () => true));
			// eslint-disable-next-line no-await-in-loop -- one after the other
			t.is(await read(first, third), undefined);

			openChat(...messages);
			t.false(inbox.readState.isBehind('a', () => true));
			// eslint-disable-next-line no-await-in-loop -- one after the other
			t.is(await read(...messages), 'third');
			t.deepEqual(sent, ['third']);
		}
	},
);

test.serial(
	'an event that brought nothing holds the rest no longer',
	async t => {
		const first = makeItem('first', 1);
		const second = makeItem('second', 2);
		const third = makeItem('third', 3);
		const {inbox, read, openChat} = makeInbox(makeThread(first));
		inbox.readState.noteIncomplete('a');
		passTime(t, 61_000);
		openChat(first);
		inbox.receive(second);
		t.is(await read(first, second), 'second');

		// It was about what had just come, which is in the page
		inbox.receive(third);
		inbox.readState.noteIncomplete('a');
		openChat(first, second, third);
		const fourth = makeItem('fourth', 4);
		inbox.receive(fourth);
		t.is(await read(first, second, third, fourth), 'fourth');
	},
);

test.serial(
	'what the list tells holds what follows until it is here',
	async t => {
		const first = makeItem('first', 1);
		const missed = makeItem('missed', 2);
		const mine = makeItem('mine', 3, own);
		const live = makeItem('live', 4);
		const isHere = (id: string) => id === 'first';
		const {inbox, read, load, openChat} = makeInbox(makeThread(first));
		load([makeThread(mine, true)]);
		inbox.receive(live);
		t.is(await read(first, live), 'first');
		// The page can still be as it was
		openChat(first);
		t.true(inbox.readState.isBehind('a', isHere));
		t.is(await read(first, live), undefined);
		openChat(first, missed, mine, live);
		t.is(await read(first, missed, mine, live), 'live');
	},
);

test.serial(
	'a live copy of what the list told does not fill the gap before it',
	async t => {
		const first = makeItem('first', 1);
		const missed = makeItem('missed', 2);
		const mine = makeItem('mine', 3, own);
		const live = makeItem('live', 4);
		const {inbox, read, load, openChat} = makeInbox(makeThread(first));
		load([makeThread(mine, true)]);
		inbox.receive(mine);
		inbox.receive(live);
		load([makeThread(live, true)]);
		t.is(await read(first, mine, live), 'first');
		t.true(inbox.readState.isBehind('a', () => true));
		openChat(first);
		t.is(await read(first, mine, live), undefined);
		openChat(first, missed, mine, live);
		t.false(inbox.readState.isBehind('a', () => true));
		t.is(await read(first, missed, mine, live), 'live');
	},
);

test.serial(
	'a list that repeats live messages needs no extra page',
	async t => {
		const first = makeItem('first', 1);
		const mine = makeItem('mine', 2, own);
		const live = makeItem('live', 3);
		const {inbox, read, load} = makeInbox(makeThread(first));
		inbox.receive(mine);
		load([makeThread(mine)]);
		inbox.receive(live);
		load([makeThread(live, true)]);
		t.false(inbox.readState.isBehind('a', () => true));
		t.is(await read(first, mine, live), 'live');
	},
);

test.serial('what only the list tells is not waited for forever', t => {
	const first = makeItem('first', 1);
	const isHere = (id: string) => id === 'first';
	const {inbox, load, openChat} = makeInbox(makeThread(first));
	// Written on the phone, and then taken back
	load([makeThread(makeItem('mine', 3, own))]);
	openChat(first);
	t.true(inbox.readState.isBehind('a', isHere));
	passTime(t, 61_000);
	openChat(first);
	t.false(inbox.readState.isBehind('a', isHere));
});

test('a list asked before a message was changed does not bring it back', t => {
	const first = makeItem('first', 1);
	const {inbox, load, show} = makeInbox(makeThread(first));
	const askedAt = inbox.now();
	inbox.changeMessage(makeItem('first', 1, {text: 'corrected'}));
	load([makeThread(first)], askedAt);
	t.like(inbox.getThread('a')!.lastMessage, {text: 'corrected'});

	inbox.removeMessages('a', ['first']);
	load([makeThread(first)], askedAt);
	t.is(show(), 'undefined');
	inbox.addNextPage('primary', {
		threads: [makeThread(first)],
		hasMore: false,
		askedAt,
	});
	t.is(show(), 'undefined');
	// Asked for later, it knows better
	load([makeThread(first)]);
	t.is(show(), 'first');
});

test.serial(
	'chat notices keep the latest remaining message and clear on a read receipt',
	async t => {
		const {inbox, read} = makeInbox();
		const {readState} = inbox;
		const first = makeItem('first', 1);
		const second = makeItem('second', 2, {threadId: 'b'});
		const third = makeItem('third', 3);
		for (const message of [first, second, third]) {
			t.true(inbox.receive(message));
			readState.announce(message);
		}

		const notices = () =>
			readState.getNotices().map(({threadId, count}) => [threadId, count]);
		t.deepEqual(notices(), [
			['b', 1],
			['a', 2],
		]);
		inbox.removeMessages('a', ['third']);
		t.deepEqual(notices(), [
			['a', 1],
			['b', 1],
		]);
		inbox.open(makeThread(second, true, {id: 'b'}));
		t.true(readState.isUnread('b'));
		t.deepEqual(notices(), [['a', 1]]);
		await read(first);
		t.deepEqual(notices(), []);
	},
);

test.serial(
	'a service event stays in the chat without becoming a new unread message',
	t => {
		const {inbox, show} = makeInbox(makeThread(undefined));
		const event = makeItem('event', 1, {
			isService: true,
			itemType: 'placeholder',
		});
		t.false(inbox.receive(event));
		t.is(show(), 'event');
		t.false(inbox.readState.isUnread('a'));
		const pending = makeItem('waiting', 2, {itemType: 'placeholder'});
		t.true(inbox.receive(pending));
		t.is(show(), '*waiting');
	},
);

for (const previewFirst of [true, false]) {
	test.serial(
		`a confirmed reply cannot block reading live messages (preview first: ${previewFirst})`,
		async t => {
			const first = makeItem('first', 1);
			const {inbox, read, show, sent} = makeInbox(makeThread(first));
			const next = makeItem('next', 2);
			inbox.receive(next);
			const answer = makeItem('answer', 3, own);
			const local = {...answer, delivery: 'sent' as const};
			if (previewFirst) inbox.changeThread(makeThread(answer, true));
			inbox.addOwn(local);
			if (!previewFirst) inbox.changeThread(makeThread(answer, true));
			t.is(show(), '*answer');
			t.is(await read(first, next, local), 'next');
			t.is(show(), 'answer');
			inbox.changeThread(makeThread(answer));
			const later = makeItem('later', 4);
			inbox.receive(later);
			t.is(await read(first, next, local, later), 'later');
			t.deepEqual(sent, ['next', 'later']);
		},
	);
}

test.serial(
	'a sent preview during a read receipt does not mark the chat unread again',
	async t => {
		const first = makeItem('first', 1);
		const {inbox, read, show, answer} = makeInbox(makeThread(first, true));
		const {gate, open} = makeGate();
		answer.gate = gate;
		const reading = read(first);
		const reply = makeItem('reply', 2, own);
		inbox.changeThread(makeThread(reply, true));
		inbox.addOwn({...reply, delivery: 'sent'});
		open();
		await reading;
		t.is(show(), 'reply');
	},
);

test.serial(
	'confirming one reply keeps a gap reported by a different device',
	async t => {
		const first = makeItem('first', 1);
		const otherDevice = makeItem('phone', 3, own);
		const local = makeItem('answer', 4, own);
		const later = makeItem('later', 5);
		const {inbox, read, openChat, show} = makeInbox(makeThread(first));
		inbox.changeThread(makeThread(otherDevice));
		inbox.changeThread(makeThread(local));
		inbox.addOwn({...local, delivery: 'sent'});
		inbox.receive(later);
		t.true(inbox.readState.isBehind('a', () => true));
		t.is(await read(first, later), undefined);
		t.is(show(), '*later');
		const missed = makeItem('missed', 2);
		openChat(first, missed, otherDevice, local, later);
		t.is(await read(first, missed, otherDevice, local, later), 'later');
		t.is(show(), 'later');
	},
);

test.serial(
	'a reply during a receipt preserves a manual unread mark and any new delivery',
	async t => {
		const first = makeItem('first', 1);
		const reply = makeItem('reply', 2, own);
		const {inbox, read, show, answer} = makeInbox(makeThread(first, true));
		const {gate, open} = makeGate();
		answer.gate = gate;
		const reading = read(first);
		inbox.changeThread(makeThread(reply, true, {isMarkedUnread: true}));
		inbox.addOwn({...reply, delivery: 'sent'});
		open();
		await reading;
		t.is(show(), '*reply');
		const next = makeItem('next', 3);
		inbox.receive(next);
		t.is(await read(first, reply), 'reply');
		t.is(show(), '*next');
		t.is(await read(first, reply, next), 'next');
		t.is(show(), 'next');
	},
);

for (const confirmation of ['before receipt', 'before list', 'after list']) {
	test.serial(
		`an old list cannot revive unread on a reply confirmed ${confirmation}`,
		async t => {
			const incoming = makeItem('question', 1);
			const reply = makeItem('answer', 2, own);
			const local = {...reply, delivery: 'sent' as const};
			const {inbox, read, show, load} = makeInbox(makeThread(incoming, true));
			if (confirmation === 'before receipt') inbox.addOwn(local);
			const askedAt = inbox.now();
			t.is(await read(incoming), 'question');
			if (confirmation === 'before list') inbox.addOwn(local);
			load([makeThread(reply, true)], askedAt);
			if (confirmation === 'after list') inbox.addOwn(local);
			t.is(show(), 'answer');
			load([makeThread(reply, true, {isMarkedUnread: true})]);
			t.is(show(), '*answer');
		},
	);
}

test.serial(
	'a newer unread flag survives a late reply confirmation',
	async t => {
		const incoming = makeItem('question', 1);
		const reply = makeItem('answer', 2, own);
		const {inbox, read, show, load} = makeInbox(makeThread(incoming, true));
		const askedAt = inbox.now();
		await read(incoming);
		load([makeThread(reply, true)], askedAt);
		t.is(show(), '*answer');
		load([makeThread(reply, true, {isMarkedUnread: true})]);
		inbox.addOwn({...reply, delivery: 'sent'});
		t.is(show(), '*answer');
	},
);

test.serial(
	'an old list can show the first of two confirmed replies',
	async t => {
		const incoming = makeItem('question', 1);
		const first = makeItem('first', 2, own);
		const second = makeItem('second', 3, own);
		const {inbox, read, show, load} = makeInbox(makeThread(incoming, true));
		inbox.addOwn({...first, delivery: 'sent'});
		const askedAt = inbox.now();
		await read(incoming);
		inbox.addOwn({...second, delivery: 'sent'});
		load([makeThread(first, true)], askedAt);
		t.false(inbox.readState.isUnread('a'));
		t.false(show().startsWith('*'));
	},
);
