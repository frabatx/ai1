/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	ENTER,
	ESCAPE,
	TAB,
	delay,
	setCompact,
	setVimKeys,
} from './_fake-chat.js';
import {openChat, testKeys} from './_vim-keys.js';

test.before(async () => {
	await setCompact(true);
});

test.serial(
	'Tab, j, k and i always move between text and messages',
	async t => {
		const {waitFor, press} = await openChat(t);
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
		const {client, waitFor, press, getFrame} = await openChat(t);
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
		t.deepEqual(client.names(), []);

		await press(ESCAPE, ESCAPE);
		await waitFor(/alice +Draft {2}to finish!/);

		// Nothing to choose from: straight to the list
		client.messages['bob'] = [];
		await press('j', ENTER);
		await waitFor('No messages here yet');
		await press(ESCAPE);
		await waitFor(/>\* +bob/);
	},
);

testKeys(test, true);
