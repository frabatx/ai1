/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	DOWN,
	ENTER,
	ESCAPE,
	TAB,
	UP,
	delay,
	makeClient,
	makeMessage,
	makeVoice,
	open,
	viewOnce,
} from './_fake-chat.js';

// Nothing is set here: this is what who updates the app finds

test('the list and the conversation look as they always did', async t => {
	const client = makeClient();
	const {getFrame, waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	t.regex(getFrame(), /📷 InstagramCLI \(● Live\) .*Threads/);
	// Four rows for each chat: a margin, the name, the message, a margin
	const rows = getFrame().split('\n');
	const getRow = (text: string) => rows.findIndex(row => row.includes(text));
	t.is(getRow('hello from alice'), getRow('alice') + 1);
	t.is(getRow('hello from bob') - getRow('hello from alice'), 4);

	await press(DOWN, ENTER);
	await waitFor('/ Chat with bob');
	await waitFor(/bob +\d\d\/\d\d\/\d{4}, \d\d:\d\d *\n *hello from bob/);
	t.regex(getFrame(), /│ ❯ Message, : for commands, # for files +│/);
});

test('a click opens the chat that is there', async t => {
	const {getFrame, waitFor, press} = await open(t, makeClient());
	await waitFor('hello from carol');
	const row = getFrame()
		.split('\n')
		.findIndex(text => text.includes('hello from carol'));
	await press(`\u001B[<0;5;${row + 1}M`);
	await waitFor('/ Chat with carol');
});

test('what arrives elsewhere and drafts are shown here too', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('/ Chat with alice');
	client.receive(makeMessage('bob', 'one'));
	await waitFor(/Chat with alice .*bob \+1/);
	await press('later', ESCAPE);
	await waitFor('Draft: later');
});

test('selecting with Enter and then using a command still works', async t => {
	const client = makeClient();
	client.messages['alice'] = ['one', 'two', 'three'].map(text =>
		makeMessage('alice', text),
	);
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('three');
	await delay(700);
	client.calls = [];

	await press(':select', ENTER);
	await waitFor('⊘ Selection mode');
	await press(UP, ENTER);
	await waitFor('❯ Message');
	await press(':react heart', ENTER);
	await delay(200);
	t.is(client.names().length, 1);
	t.regex(client.names()[0]!, /^react alice alice:two /);
});

test('view-once media asks for a yes here too', async t => {
	const client = makeClient();
	client.messages['alice'] = [viewOnce];
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('[View once photo, opening tells alice]');
	await waitFor('Use :view 1 to open it');
	await delay(700);
	client.calls = [];
	await press(TAB, ENTER);
	await waitFor('alice will be told, and you cannot open it again');
	t.deepEqual(client.names(), []);
	await press('o');
	await waitFor('View-once from alice');
	t.deepEqual(client.names(), ['opened alice secret']);
});

test('Esc leaves the list as it always did', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('/ Chat with alice');
	client.calls = [];
	await press(ESCAPE);
	await waitFor('Threads');
	t.deepEqual(client.names(), []);
	await press(ESCAPE);
	await delay(200);
	t.deepEqual(client.names(), ['shutdown']);
});

test('voice messages play in the conversation here too', async t => {
	const client = makeClient();
	client.messages['alice'] = [makeVoice('alice')];
	const {getFrame, waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/Voice [▁▂▃▄▅▆▇█]{20} 0:08 *\n *Use :view 1 to play it/);
	await press(':view 1', ENTER);
	await waitFor(/▶ alice .*\^P pause/);
	client.sounds[0]!.onProgress!(2);
	await waitFor(/Voice [▁▂▃▄▅▆▇█]{20} 0:02 \/ 0:08/);
	t.regex(getFrame(), /│ ❯ Message, : for commands, # for files +│/);
});
