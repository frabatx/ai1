/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	catchUpMessages,
	mergeMessages,
	refreshThreadList,
	updateThreadByMessage,
} from '../source/chat/thread-utils.js';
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
	const {messages, hasGap} = catchUpMessages(open, [
		at('b', 2),
		at('c', 4),
		at('d', 5),
	]);
	t.false(hasGap);
	t.deepEqual(toIds(messages), ['a', 'b', 'c', 'd', 'live']);
});

test('nothing is left of a chat that was emptied elsewhere', t => {
	const mine = {...at('mine', 6), delivery: 'sent'} as const;
	const open = [at('a', 1), mine, at('live', 9)];
	const before = new Set(['a', 'mine']);
	const left = catchUpMessages(open, [], before).messages;
	t.deepEqual(toIds(left), ['mine', 'live']);
	// Not known to be the whole chat
	t.deepEqual(catchUpMessages(open, []).messages, open);
});

test('after missing more than a page the chat starts again from the latest', t => {
	const sending = {...at('mine', 6), delivery: 'sending'} as const;
	const {messages, hasGap} = catchUpMessages(
		[at('a', 1), at('b', 2), sending],
		[at('y', 8), at('z', 9)],
	);
	t.true(hasGap);
	t.deepEqual(toIds(messages), ['mine', 'y', 'z']);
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
