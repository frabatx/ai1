/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	catchUpMessages,
	mergeMessages,
	refreshThreadList,
	replaceThread,
	updateThreadByMessage,
} from '../source/chat/thread-utils.js';
import {receiveMessage} from '../source/chat/chat-updates.js';
import {getSettledIds} from '../source/chat/read-state.js';
import type {Thread, Message} from '../source/chat/types.js';
import {makeMessage, makeThread} from './_fake-chat.js';

test('a chat with a new message goes to the top, as it was', t => {
	const threads = [makeThread('a'), makeThread('b', {unread: false})];
	const message = makeMessage('b', 'news');
	const [first, second] = updateThreadByMessage(threads, message);
	t.is(second, threads[0]);
	t.like(first, {id: 'b', unread: false, lastActivity: message.timestamp});
	t.is(first!.lastMessage, message);
	// It is not in this list
	t.is(updateThreadByMessage(threads, makeMessage('c', 'news')), threads);
});

test('chats kept above the others stay there', t => {
	const old = {isPinned: true, lastActivity: new Date(2020, 0, 1)};
	const threads = [
		makeThread('pinned', old),
		makeThread('second', old),
		makeThread('a'),
		makeThread('b'),
	];
	const names = (list: Thread[]) => list.map(({id}) => id).join(' ');
	const receive = (id: string) =>
		names(updateThreadByMessage(threads, makeMessage(id, 'news')));
	t.is(receive('b'), 'pinned second b a');
	t.is(receive('second'), 'pinned second a b');

	// How old they are says nothing of the others
	const older = makeThread('older', {lastActivity: new Date(2025, 0, 1)});
	const refreshed = refreshThreadList([...threads, older], threads, true);
	t.is(names(refreshed), 'pinned second a b older');

	const change = (thread: Thread) => names(replaceThread(refreshed, thread));
	t.is(change({...older, isPinned: true}), 'older pinned second a b');
	t.is(change({...threads[0]!, isPinned: false}), 'second a b older pinned');
	t.is(change({...threads[2]!, muted: true}), 'pinned second a b older');
	t.is(change(makeThread('elsewhere')), 'pinned second a b older');
});

const at = (id: string, minute: number): Message => ({
	...makeMessage('t', id),
	id,
	timestamp: new Date(2026, 0, 1, 10, minute),
});
const toIds = (messages: Message[]) => messages.map(({id}) => id);

test('messages are joined in order and without repetitions', t => {
	const joined = mergeMessages(
		[at('b', 2), at('d', 4)],
		[at('a', 1), at('d', 4), at('c', 3)],
	);
	t.deepEqual(toIds(joined), ['a', 'b', 'c', 'd']);
});

test('what was opened here stays opened after loading the chat again', t => {
	const viewOnce = {
		...at('v', 1),
		itemType: 'view_once',
		viewMode: 'once',
		mediaKind: 'photo',
	} as const;
	const [message] = mergeMessages(
		[{...viewOnce, openCount: 1}],
		[{...viewOnce, openCount: 0}],
	);
	t.like(message, {openCount: 1});

	// Also when it comes again live, whichever of the two was told last
	const media = {id: 'v', kind: 'photo', photos: [], videos: []} as const;
	const whole = {...viewOnce, openCount: 0, media};
	const over = {...viewOnce, openCount: 1, isOver: true};
	const alreadyOver = {...viewOnce, openCount: 0, isOver: true};
	for (const [known, received] of [
		[over, whole],
		[whole, over],
		[alreadyOver, whole],
		[whole, alreadyOver],
	] as const) {
		const [latest] = receiveMessage([known], received);
		t.like(latest, {isOver: true, media: undefined});
	}

	// It can come first without what is in it, or only then
	const empty = {...viewOnce, openCount: 0};
	t.like(receiveMessage([empty], whole)[0], {isOver: false, media});
	t.like(receiveMessage([whole], empty)[0], {isOver: false, media});
	// What was sent to stay is not what was asked for: it has to be told
	const kept = {...at('v', 1), itemType: 'media', media} as const;
	t.is(receiveMessage([empty], kept)[0]!.itemType, 'media');
	// An opened photo cannot become one that can be saved
	t.is(receiveMessage([over], kept)[0], over);
	t.is(mergeMessages([over], [kept])[0], over);
	const sent = {...over, isOutgoing: true};
	t.is(
		receiveMessage([sent], {...kept, isOutgoing: true})[0]!.itemType,
		'media',
	);
	// Of the rest nothing new is told: this could be from before a correction
	const text = at('text', 1);
	const known: Message[] = [{...text, itemType: 'text', text: 'corrected'}];
	t.is(receiveMessage(known, text), known);
});

test('an opened photo stays closed across a gap in the chat', t => {
	const photo = {
		...at('photo', 9),
		itemType: 'view_once',
		viewMode: 'once',
		mediaKind: 'photo',
		openCount: 0,
		media: {id: 'photo', kind: 'photo', photos: [{ref: 'one'}], videos: []},
	} as const;
	const opened = {...photo, openCount: 1, isOver: true, media: undefined};
	const {messages, hasGap} = catchUpMessages(
		[at('first', 1), opened],
		[at('after', 8), photo],
		{before: new Set(), loose: new Set([photo.id]), isWhole: false},
	);
	t.true(hasGap);
	t.deepEqual(toIds(messages), ['after', 'photo']);
	t.like(messages[1], {openCount: 1, isOver: true, media: undefined});
});

test('catching up adds what was missed and removes what was unsent', t => {
	const open = [at('a', 1), at('b', 2), at('unsent', 3), at('live', 9)];
	const page = [at('b', 2), at('c', 4), at('d', 5)];
	const nothing = {before: new Set<string>(), isWhole: false};
	const {messages, hasGap} = catchUpMessages(open, page, nothing);
	t.false(hasGap);
	t.deepEqual(toIds(messages), ['a', 'b', 'c', 'd', 'live']);

	// The last one was unsent too, and there is nothing before the page
	const before = new Set(['a', 'b', 'unsent', 'live']);
	for (const [isWhole, left] of [
		[false, ['a', 'b', 'c', 'd']],
		[true, ['b', 'c', 'd']],
	] as const) {
		const known = catchUpMessages(open, page, {before, isWhole});
		t.deepEqual(toIds(known.messages), left);
	}
});

test('nothing is left of a chat that was emptied elsewhere', t => {
	const mine = {...at('mine', 6), delivery: 'sent'} as const;
	const open = [at('a', 1), mine, at('live', 9)];
	const before = new Set(['a', 'mine']);
	const read = (isWhole: boolean) =>
		toIds(catchUpMessages(open, [], {before, isWhole}).messages);
	t.deepEqual(read(true), ['mine', 'live']);
	t.deepEqual(read(false), ['a', 'mine', 'live']);
	const recent = {...at('recent', 0), timestamp: new Date()};
	t.deepEqual([...getSettledIds([at('a', 1), recent])], ['a']);
});

test('after missing more than a page the chat starts again from the latest', t => {
	const sending = {...at('mine', 6), delivery: 'sending'} as const;
	const {messages, hasGap} = catchUpMessages(
		[at('a', 1), at('b', 2), sending],
		[at('y', 8), at('z', 9)],
		{before: new Set(['a', 'b']), isWhole: false},
	);
	t.true(hasGap);
	// What is still leaving stays last
	t.deepEqual(toIds(messages), ['y', 'z', 'mine']);
});

test('chats moved or deleted elsewhere leave the list when it is refreshed', t => {
	const getThread = (id: string, minute: number): Thread => ({
		...makeThread(id),
		lastActivity: new Date(2026, 0, 1, 10, minute),
	});
	const current = [getThread('gone', 9), getThread('a', 8), getThread('z', 1)];
	const page = [getThread('new', 10), getThread('a', 8), getThread('b', 7)];
	const refreshed = refreshThreadList(current, page, true);
	t.deepEqual(
		refreshed.map(({id}) => id),
		['new', 'a', 'b', 'z'],
	);
	t.is(refreshThreadList(current, page, false), page);
});
