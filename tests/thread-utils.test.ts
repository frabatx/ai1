/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	catchUpMessages,
	mergeMessages,
	refreshThreadList,
	updateThreadByMessage,
} from '../source/utils/thread-utils.js';
import {mockThreads, generateMessage} from '../source/mocks/mock-data.js';
import type {Thread, Message} from '../source/types/instagram.js';

test('updateThreadByMessage moves updated thread to top', t => {
	const threads: Thread[] = [...mockThreads];
	// Select a thread that is NOT the first one
	const targetThreadId = threads[1]!.id;
	const newMessage = generateMessage(
		'new_msg_1',
		targetThreadId,
		'user3',
		'charlie_brown',
		'New test message',
	);

	const updatedThreads = updateThreadByMessage(threads, newMessage);

	t.is(
		updatedThreads[0]!.id,
		targetThreadId,
		'Updated thread should be moved to the first position',
	);
	t.is(
		updatedThreads[0]!.lastMessage!.id,
		newMessage.id,
		'lastMessage should be updated',
	);
	t.is(
		updatedThreads[0]!.lastActivity,
		newMessage.timestamp,
		'lastActivity should be updated to message timestamp',
	);
});

test('updateThreadByMessage returns original array if thread not found', t => {
	const threads: Thread[] = [...mockThreads];
	const newMessage = generateMessage(
		'new_msg_2',
		'non_existent_thread_id',
		'user1',
		'alice',
		'Hello',
	);

	const updatedThreads = updateThreadByMessage(threads, newMessage);

	t.is(
		updatedThreads,
		threads,
		'Should return the exact same array reference if no update occurs',
	);
});

test('updateThreadByMessage respects markAsUnread option', t => {
	const threads: Thread[] = [...mockThreads];
	// Use a thread that is currently marked as read (unread: false)
	const readThread = threads.find(th => !th.unread);
	t.truthy(readThread, 'Need a read thread for this test');

	const newMessage = generateMessage(
		'new_msg_3',
		readThread!.id,
		'user3',
		'charlie_brown',
		'New test message',
	);

	const updatedThreadsUnread = updateThreadByMessage(threads, newMessage, {
		markAsUnread: true,
	});
	t.true(
		updatedThreadsUnread[0]!.unread,
		'Thread should be marked as unread when option is true',
	);

	const updatedThreadsPreserved = updateThreadByMessage(threads, newMessage, {
		markAsUnread: false,
	});
	t.false(
		updatedThreadsPreserved[0]!.unread,
		'Thread unread state should be preserved (false) when option is false',
	);
});

const at = (id: string, minute: number): Message => ({
	...generateMessage(id, 't', 'u', 'bob', id),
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
		...mockThreads[0]!,
		id,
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
