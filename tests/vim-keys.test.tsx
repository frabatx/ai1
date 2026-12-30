/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	ENTER,
	ESCAPE,
	TAB,
	delay,
	openAlice,
	setVimKeys,
} from './_fake-chat.js';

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
