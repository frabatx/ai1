/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	catchUpMessages,
	mergeMessages,
	refreshThreadList,
	replaceThread,
	updateThreadByMessage,
} from '../source/chat/thread-utils.js';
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
