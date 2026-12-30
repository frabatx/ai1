/* eslint-disable @typescript-eslint/no-unsafe-call */

import process from 'node:process';
import {PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import React from 'react';
import test, {type ExecutionContext} from 'ava';
import {render, useInput, usePaste} from 'ink';
import {usePasteEvents} from '../source/ui/hooks/use-paste-events.js';

const ESCAPE = '\u001B';
const report = (status: string) =>
	`${ESCAPE}]5522;type=read:status=${status}:pw=eA==${ESCAPE}\\`;
const paste = report('OK') + report('DATA') + report('DONE');

/** What a program in a real terminal gets, piece by piece */
const open = (t: ExecutionContext) => {
	const events: string[] = [];
	function Listener() {
		usePasteEvents(
			() => {
				events.push('paste');
			},
			{isActive: true},
		);
		useInput((input: string, key) => {
			const name = key.escape ? 'escape' : key.upArrow ? 'up' : input;
			events.push(key.return ? 'enter' : name);
		});
		usePaste(text => {
			events.push(`text: ${text}`);
		});
		return null;
	}

	const makeTerminal = () =>
		Object.assign(new PassThrough(), {
			isTTY: true,
			columns: 80,
			rows: 20,
			setRawMode() {},
			ref() {},
			unref() {},
		});
	const stdin = makeTerminal();
	const stdout = makeTerminal();
	const app = render(<Listener />, {
		stdin: stdin as unknown as NodeJS.ReadStream,
		stdout: stdout as unknown as NodeJS.WriteStream,
		patchConsole: false,
	});
	t.teardown(() => {
		app.unmount();
	});
	return {events, stdin};
};

// Elsewhere the terminals that tell it cannot be used yet
const testOnMac =
	process.platform === 'darwin' ? test.serial : test.serial.skip;

test.before(() => {
	delete process.env['SSH_CONNECTION'];
});

testOnMac('a paste cut in two by the terminal is still one', async t => {
	for (const index of [1, 2, 7, 20, paste.length - 1]) {
		const {events, stdin} = open(t);
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(50);
		stdin.write(paste.slice(0, index));
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(5);
		stdin.write(paste.slice(index) + 'a');
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(100);
		t.deepEqual(events, ['paste', 'a'], `cut at ${index}`);
	}
});

testOnMac('the Escape key still works, also next to a paste', async t => {
	const {events, stdin} = open(t);
	await delay(50);
	stdin.write(ESCAPE);
	await delay(150);
	stdin.write(paste + ESCAPE);
	await delay(150);
	stdin.write(`${ESCAPE}[A`);
	stdin.write('b');
	await delay(150);
	t.deepEqual(events, ['escape', 'paste', 'escape', 'up', 'b']);

	// As soon as without this hook: the key after it is another one
	events.length = 0;
	stdin.write(ESCAPE);
	await delay(35);
	stdin.write('\r');
	await delay(100);
	stdin.write(ESCAPE + ESCAPE);
	await delay(100);
	t.deepEqual(events, ['escape', 'enter', 'escape', 'escape']);
});

testOnMac('a pasted text cut in two by the terminal ends too', async t => {
	const text = `${ESCAPE}[200~two words${ESCAPE}[201~`;
	for (const index of [1, 4, 10, text.length - 6, text.length - 5, 20]) {
		const {events, stdin} = open(t);
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(50);
		stdin.write(text.slice(0, index));
		// Longer than the wait for a key, but only inside the text
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(index > 6 ? 35 : 5);
		stdin.write(text.slice(index));
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(50);
		stdin.write('a');
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(50);
		stdin.write(ESCAPE);
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(80);
		t.deepEqual(events, ['text: two words', 'a', 'escape'], `cut at ${index}`);
	}
});

testOnMac('a report that never ends does not stop the keys', async t => {
	const {events, stdin} = open(t);
	await delay(50);
	stdin.write(paste.slice(0, 20));
	// Typing meanwhile does not make it last longer
	for (const key of 'abcdefgh') {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await delay(60);
		stdin.write(key);
	}

	await delay(100);
	t.is(events.at(-1), 'h');
	t.true(events.length >= 3);
});
