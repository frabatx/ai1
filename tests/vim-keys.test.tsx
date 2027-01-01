/* eslint-disable @typescript-eslint/no-unsafe-call */

import test, {type ExecutionContext} from 'ava';
import {
	ENTER,
	ESCAPE,
	TAB,
	UP,
	DOWN,
	delay,
	makeConnector,
	makeHub,
	makeMessage,
	makeVoice,
	openApp,
	paste,
	viewOnce,
	openAlice,
	setVimKeys,
} from './_fake-chat.js';

const {getCopyText, getLines, getRange} =
	await import('../source/chat/selection.js');

test.serial(
	'Tab, j, k and i always move between text and messages',
	async t => {
		const {waitFor, press} = await openAlice(t);
		await waitFor(/Tab messages .* Esc inbox/);
		await press(TAB);
		await waitFor(/j\/k move .* Esc write/);
		await press('k', 'r');
		await waitFor('↪ alice: two');
		await press(ESCAPE, TAB, 'g', 'j', 'i', 'jik');
		await waitFor('> jik');

		await press(ESCAPE);
		await waitFor(/alice +Draft {2}jik/);
	},
);

test.serial(
	'with vim keys Esc goes to the messages, then to the list',
	async t => {
		await setVimKeys(true);
		const {connector, waitFor, press, getFrame} = await openAlice(t);
		await waitFor(/Esc messages/);
		await press('to finish', ESCAPE);
		await waitFor(/j\/k move .* i write .* Esc inbox/);

		// Letters are keys here, and Ctrl+D is not a download
		await press('k', '\u0004', 'k', 'r');
		await waitFor('↪ alice: one');
		await waitFor('> to finish');
		await press(ESCAPE);
		await delay(50);
		t.false(getFrame().includes('↪'));
		await press(ESCAPE, 'j', 'i', '!');
		await waitFor('> to finish!');
		t.deepEqual(connector.names(), []);

		await press(ESCAPE, ESCAPE);
		await waitFor(/alice +Draft {2}to finish!/);

		// Nothing to choose from: straight to the list
		connector.messages['bob'] = [];
		await press('j', ENTER);
		await waitFor('No messages here yet');
		await press(ESCAPE);
		await waitFor(/>\* +bob/);
	},
);

test.serial(`a key right after Esc is not typed, nor sent`, async t => {
	await setVimKeys(true);
	const {connector, waitFor, press, getFrame} = await openAlice(t);
	await press('not finished', `${ESCAPE}${ENTER}`);
	await waitFor(/i write/);
	await press('i', '!');
	await waitFor('not finished!');

	// They arrive as one: up by one message
	await press(`${ESCAPE}k`, 'r');
	await waitFor('↪ alice: two');
	t.true(getFrame().includes('not finished!'));
	await press(ESCAPE, `${ESCAPE}G`, 'r');
	await waitFor('↪ alice: three');
	await press(ESCAPE);

	// The suggestions are closed first
	await press('\u0015', ':re', `${ESCAPE}k`);
	await waitFor('> :re');
	await press(ENTER);
	await delay(100);
	t.deepEqual(connector.names(), []);

	await press(ESCAPE, `${ESCAPE}j`);
	await waitFor('hello from bob');
});

test.serial(`Esc and then any key work together`, async t => {
	await setVimKeys(true);
	const {waitFor, press, getFrame} = await openAlice(t);
	await press('text', `${ESCAPE}r`);
	await waitFor('↪ alice: three');
	await press(ESCAPE);
	t.false(getFrame().includes('↪'));
	await press(`${ESCAPE}i`, '!');
	await waitFor('text!');

	// Also the keys that Ink does not tell apart
	await press('\u0015', `${ESCAPE}:`);
	await waitFor('> :');
});

test.serial(`without vim keys nothing leaves either`, async t => {
	await setVimKeys(false);
	const {connector, waitFor, press, getFrame} = await openAlice(t);
	await press('not finished', `${ESCAPE}${ENTER}`);
	await delay(100);
	t.true(getFrame().includes('not finished'));
	await press(TAB, 'k', `${ESCAPE}r`);
	t.false(getFrame().includes('↪'));
	await waitFor('not finished');
	t.deepEqual(connector.names(), []);
});

async function openSelection(t: ExecutionContext, text = 'last 😄') {
	const connector = makeConnector();
	connector.messages['alice'] = [
		makeMessage('alice', 'one\ntwo\n\nthree'),
		makeVoice('alice'),
		makeMessage('alice', text, true),
	];
	const copies: string[] = [];
	const app = await openApp(t, makeHub(connector), {
		async writeClipboard(value: string) {
			copies.push(value);
		},
	});
	await app.waitFor('hello from alice');
	await app.press(ENTER);
	await app.waitFor(text.split('\n').at(-1)!);
	return {...app, connector, copies};
}

test.serial(
	'select backwards across messages, skip audio, preserve blank lines and draft',
	async t => {
		const {press, waitFor, copies, getFrame, connector} =
			await openSelection(t);
		await press('vy draft', TAB);
		await waitFor('v select');
		await press('v', UP, 'k', 'k');
		await waitFor('VISUAL 4');
		await press('a', 'd', 'r', ENTER, paste('y'));
		t.deepEqual(copies, []);
		connector.receive(makeMessage('alice', 'new arrival'));
		await waitFor('new arrival');
		await press('y');
		await waitFor('Copied 4 lines');
		t.deepEqual(copies, ['two\n\nthree\nlast 😄']);
		t.true(getFrame().includes('vy draft'));
		t.false(connector.names().some(name => /^(?:send|react|reply)/.test(name)));
	},
);

test.serial(
	'select forward, shrink, and copy a single whole message with y',
	async t => {
		const {press, waitFor, copies} = await openSelection(t);
		await press(TAB, 'g', 'v', DOWN, 'j', 'k', 'y');
		await waitFor('Copied 2 lines');
		t.deepEqual(copies, ['one\ntwo']);
		await press('y');
		await waitFor('Copied 4 lines');
		t.is(copies[1], 'one\ntwo\n\nthree');
	},
);

test.serial(
	'swap ends to copy just the middle lines of one message',
	async t => {
		const {press, waitFor, copies} = await openSelection(
			t,
			'top\ninside 😃\nnext\nend',
		);
		await press(TAB, 'v', 'j', 'j', 'o', 'j', 'y');
		await waitFor('Copied 2 lines');
		t.deepEqual(copies, ['inside 😃\nnext']);
	},
);

test.serial('Esc only cancels visual mode even with Vim keys', async t => {
	await setVimKeys(true);
	t.teardown(async () => setVimKeys(false));
	const {press, waitFor, copies} = await openSelection(t);
	await press(ESCAPE, 'v', 'k');
	await waitFor('VISUAL 2');
	await press(ESCAPE);
	await waitFor('v select');
	await press('v', 'v', 'i', 'vy');
	await waitFor('> vy');
	t.deepEqual(copies, []);
});

test.serial(
	'older text stays visible while selecting inside a tall message',
	async t => {
		const text = Array.from({length: 50}, (_, index) => `row-${index}.`).join(
			'\n',
		);
		const {press, waitFor, copies} = await openSelection(t, text);
		await press(TAB, 'v');
		await waitFor('row-0.');
		await press('G');
		await waitFor('row-49.');
		await press('y');
		await waitFor('Copied 50 lines');
		t.is(copies[0], text);
	},
);

test.serial('a removed anchor cancels the selection', async t => {
	const {press, waitFor, connector, copies} = await openSelection(t);
	await press(TAB, 'v', 'k');
	await waitFor('VISUAL 2');
	connector.emit('removal', {threadId: 'alice', messageIds: ['alice:last 😄']});
	await waitFor('Selection no longer available');
	t.deepEqual(copies, []);
});

test.serial(
	'a clipboard failure leaves the selection available for retry',
	async t => {
		const connector = makeConnector();
		const copies: string[] = [];
		const {press, waitFor, getFrame} = await openApp(t, makeHub(connector), {
			async writeClipboard(value: string) {
				copies.push(value);
				if (copies.length === 1) throw new Error('private');
			},
		});
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('Today');
		await press(TAB, 'v', 'y');
		await waitFor('Could not copy');
		t.false(getFrame().includes('private'));
		await press('y');
		await waitFor('Copied 1 line');
		t.deepEqual(copies, ['hello from alice', 'hello from alice']);
	},
);

test.serial('v and y cannot open or copy a view-once photo', async t => {
	const connector = makeConnector();
	connector.messages['alice'] = [viewOnce];
	const {press, waitFor, getFrame} = await openApp(t, makeHub(connector));
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('View once photo');
	await press(TAB, 'v', 'y');
	await waitFor('No text to copy');
	t.false(getFrame().includes('will be told'));
});

test('selection follows ids through a prepend and copies only visible bodies', t => {
	const a = makeMessage('alice', 'first');
	const b = makeMessage('alice', 'second');
	const media = {
		...a,
		itemType: 'file',
		file: {ref: 'private'},
		name: 'document',
		caption: 'caption',
	} as const;
	const link = {
		...b,
		itemType: 'link',
		link: {text: 'here', url: 'https://example.org'},
	} as const;
	const lines = getLines(
		[makeMessage('alice', 'older'), media, viewOnce, link],
		true,
	);
	const range = getRange(lines, {
		anchor: {id: b.id, line: 0},
		cursor: {id: a.id, line: 0},
	});
	t.deepEqual(
		range?.selected.map(row => row.value),
		['caption', 'here (https://example.org)'],
	);
	t.is(
		getCopyText(
			{
				...b,
				itemType: 'share',
				shareKind: 'reel',
				post: {
					id: 'post',
					author: 'example',
					items: [],
					likeCount: 0,
					commentCount: 0,
				},
				text: 'hidden',
			},
			false,
		),
		undefined,
	);
});
