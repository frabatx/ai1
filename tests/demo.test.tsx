/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {ENTER, ESCAPE, TAB, makeHub, openApp} from './_fake-chat.js';

const {readAll} = await import('../source/media/media-download.js');
const {DemoConnector} = await import('../source/demo/demo-connector.js');
const {instagramChats, telegramChats, whatsappChats} =
	await import('../source/demo/made-up-chats.js');

test('the demo shows and answers without any service', async t => {
	const connector = new DemoConnector('Instagram', instagramChats);
	const {waitFor, press} = await openApp(t, makeHub(connector));
	await waitFor(/>\* +Ada/);
	await press(ENTER);
	await waitFor('Wonderful! Where is it?');
	await waitFor(/\[2] Voice .* 0:08/);
	await press('hello', ENTER);
	await waitFor('You wrote "hello"');
	await press(TAB, 'g', 'j', ENTER);
	await waitFor('Sent by Ada');
	await press(ESCAPE, ESCAPE, ESCAPE);

	await press('2', ENTER);
	await waitFor('Can I write to you?');
	await press(':accept', ENTER);
	await waitFor(/accepted/i);
	await press('sure', ENTER);
	await waitFor('You wrote "sure"');
});

test('everything in the demo can be opened', async t => {
	const every = [instagramChats, telegramChats, whatsappChats];
	for (const chats of every) {
		const connector = new DemoConnector('Demo', chats);
		for (const {name} of chats) {
			// eslint-disable-next-line no-await-in-loop -- a few of them
			const {messages} = await connector.getMessages(name);
			for (const message of messages) {
				if (!('file' in message)) continue;
				// eslint-disable-next-line no-await-in-loop
				const data = await readAll(connector.download(message.file));
				t.true(data.length > 1000);
			}
		}
	}
});
