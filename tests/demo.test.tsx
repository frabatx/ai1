/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {ENTER, ESCAPE, TAB, makeHub, openApp} from './_fake-chat.js';

const {DemoConnector} = await import('../source/demo/demo-connector.js');

test('the demo shows and answers without any service', async t => {
	const connector = new DemoConnector();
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
