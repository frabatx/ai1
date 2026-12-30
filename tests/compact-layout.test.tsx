/* eslint-disable @typescript-eslint/no-unsafe-call */

import {stripVTControlCharacters} from 'node:util';
import React from 'react';
import test from 'ava';
import chalk from 'chalk';
import {Box, Text} from 'ink';
import {render} from 'ink-testing-library';
import CompactThreadItem from '../source/ui/components/compact-thread-item.js';
import CompactMessageList from '../source/ui/components/compact-message-list.js';
import InputBox from '../source/ui/components/input-box.js';
import ThreadList from '../source/ui/components/thread-list.js';
import {MouseProvider} from '../source/ui/context/mouse-context.js';
import {mockThreads, mockMessages} from '../source/mocks/mock-data.js';
import type {Message, Thread} from '../source/types/instagram.js';

// Force chalk to emit ANSI color codes so the cursor highlight is visible in
// the captured frame output. This must be set before any rendering occurs.
chalk.level = 3;

const delay = async (ms: number) =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

test('a chat keeps title, last message and time on one row', t => {
	const thread = {
		...mockThreads[0]!,
		title: 'Alice',
		unread: true,
		muted: true,
		users: [],
		lastActivity: new Date(2020, 0, 2, 9, 5),
		lastMessage: {
			...mockMessages.find(message => message.itemType === 'text')!,
			isOutgoing: true,
			text: `first line\nsecond line ${'long '.repeat(40)}`,
		},
	};

	const {lastFrame, unmount} = render(
		<CompactThreadItem
			thread={thread}
			isSelected={false}
			isHovered={false}
			titleWidth={10}
		/>,
	);
	const rows = stripVTControlCharacters(String(lastFrame())).split('\n');

	t.is(rows.length, 1);
	t.regex(
		rows[0]!,
		/^ \*m Alice {7}You {2}first line second line .*… {2}02\/01\/20 ?$/,
	);
	unmount();
});

test.serial(
	'ThreadList opens the only thread wherever it is clicked',
	async t => {
		for (const col of [4, 30, 98]) {
			let opened = 0;
			const {stdin, unmount} = render(
				<MouseProvider>
					<ThreadList
						isCompact
						threads={[mockThreads[0]!]}
						onSelect={() => {
							opened++;
						}}
					/>
				</MouseProvider>,
			);
			// eslint-disable-next-line no-await-in-loop
			await delay(100);
			stdin.write(`\u001B[<0;${col};1M`);
			// eslint-disable-next-line no-await-in-loop
			await delay(100);
			t.is(opened, 1, `click on column ${col}`);
			unmount();
		}
	},
);

test('a conversation puts the message next to the sender and wraps in its column', t => {
	const base = mockMessages.find(message => message.itemType === 'text')!;
	const older = new Date(2020, 0, 2, 9, 5);
	const {lastFrame, unmount} = render(
		<CompactMessageList
			messages={[
				{
					...base,
					id: 'long',
					isOutgoing: false,
					username: 'bob',
					text: 'word '.repeat(30).trim(),
					timestamp: older,
					repliedTo: undefined,
					reactions: undefined,
				},
				{
					...base,
					id: 'short',
					isOutgoing: true,
					text: 'ok',
					timestamp: older,
					repliedTo: undefined,
					reactions: [{emoji: '👍', senderId: 'user2'}],
				},
			]}
		/>,
	);
	const rows = stripVTControlCharacters(String(lastFrame())).split('\n');

	t.is(rows.length, 4);
	t.is(rows[0]!.trimEnd(), '  Thu 2 January 2020');
	t.regex(rows[1]!, /^ {4}bob {2}word .*word {2,}09:05 ?$/);
	t.regex(rows[2]!, /^ {9}word/);
	t.regex(rows[3]!, /^ {4}You {2}ok .*👍 {2}09:05 ?$/);
	unmount();
});

test('the selection stays on the same chat when the list changes order', async t => {
	const opened: string[] = [];
	const getList = (threads: Thread[]) => (
		<MouseProvider>
			<Box flexDirection="column" height={3}>
				<ThreadList
					isCompact
					threads={threads}
					onSelect={(thread: Thread) => {
						opened.push(thread.id);
					}}
				/>
				<Text>below</Text>
			</Box>
		</MouseProvider>
	);
	const threads = mockThreads.slice(0, 2);
	const {stdin, rerender, unmount} = render(getList(threads));
	await delay(100);
	rerender(getList([...threads].reverse()));
	await delay(100);
	stdin.write('\r');
	await delay(100);
	t.deepEqual(opened, [threads[0]!.id]);

	// A click on what is under the list opens nothing
	rerender(getList(mockThreads));
	await delay(100);
	stdin.write('\u001B[<0;4;3M');
	await delay(100);
	t.is(opened.length, 1);
	unmount();
});

test('a conversation says until where the other person has read', t => {
	const getMessage = (id: string, minute: number): Message => ({
		id,
		threadId: 'thread',
		itemType: 'text',
		text: id,
		userId: 'me',
		username: 'me',
		isOutgoing: true,
		timestamp: new Date(2020, 0, 2, 9, minute),
	});
	const {lastFrame, unmount} = render(
		<CompactMessageList
			currentThread={{
				...mockThreads[1]!,
				seenAt: new Date(2020, 0, 2, 9, 30),
			}}
			messages={[
				getMessage('first', 0),
				getMessage('second', 10),
				{...getMessage('third', 40), delivery: 'sending'},
			]}
		/>,
	);
	const rows = stripVTControlCharacters(String(lastFrame())).split('\n');
	t.regex(rows[1]!, /first .* {2}09:00 ?$/);
	t.false(rows[1]!.includes('Seen'));
	t.regex(rows[2]!, /second .*Seen {2}09:10 ?$/);
	t.true(rows.at(-1)!.trimEnd().endsWith('Sending'));
	unmount();
});

test('a click in the composer moves the cursor there', async t => {
	const {lastFrame, stdin, unmount} = render(
		<MouseProvider>
			<InputBox isCompact onSend={() => {}} />
		</MouseProvider>,
	);
	await delay(100);
	stdin.write('😀abc');
	await delay(100);
	// The text starts after the prompt, and the emoji takes two columns
	stdin.write('\u001B[<0;5;1M');
	await delay(100);
	t.true(String(lastFrame()).includes('😀\u001B[7ma\u001B[27mbc'));
	unmount();
});
