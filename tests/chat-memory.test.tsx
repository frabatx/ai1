/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	ENTER,
	ESCAPE,
	delay,
	makeConnector,
	makeGate,
	makeMessage,
	open,
} from './_fake-chat.js';

const isGone = (text: string) => new RegExp(`^(?![^]*${text})`);

test('the first screen lasts until all the chats are there', async t => {
	const connector = makeConnector();
	const {gate, open: answer} = makeGate();
	connector.listDelay = gate;
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('Loading your chats...');
	t.true(getFrame().includes('AI1'));
	// There is nothing to open, nor to search
	await press(ENTER, '/', 's');
	t.notRegex(getFrame(), /alice|Enter|Settings/);

	answer();
	await waitFor('carol');
	t.regex(getFrame(), /alice[^]*bob[^]*carol/);
	t.false(getFrame().includes('Loading'));
	t.is(connector.listRequests, 1);

	// A folder seen before is there at once
	connector.threads['general'] = [];
	await press('2');
	await waitFor('No chats here');
	await press('1');
	t.true(getFrame().includes('carol'));
});

test('who does not want to wait can leave', async t => {
	const connector = makeConnector();
	connector.listDelay = makeGate().gate;
	const {waitFor, press} = await open(t, connector);
	await waitFor('Loading your chats...');
	await press('q');
	await connector.waitForCall('close');
	t.deepEqual(connector.names(), ['close']);
});

test('a chat opened again asks for nothing', async t => {
	const connector = makeConnector();
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await connector.waitForCall('seen alice');
	t.is(connector.messageRequests, 1);

	// What comes while another one is open is there too
	await press(ESCAPE, 'j', ENTER);
	await waitFor(/^bob [^]*Today/);
	connector.receive(makeMessage('alice', 'are you there?'));
	await waitFor(/alice/);
	await press(ESCAPE);
	await waitFor(/alice +are you there\?/);
	await press('k', ENTER);
	await waitFor(/^alice [^]*hello from alice[^]*are you there\?/);
	t.is(connector.messageRequests, 2);
	t.false(getFrame().includes('Loading'));
});

test('quitting while something is leaving takes a second yes', async t => {
	const connector = makeConnector();
	const {gate, open: answer} = makeGate();
	const {sendText} = connector;
	connector.sendText = async (...message) => {
		await gate;
		return sendText.apply(connector, message);
	};

	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await press('important', ENTER);
	await waitFor(/important +Sending/);
	await press(ESCAPE);
	await waitFor('hello from bob');
	await press('q');
	await waitFor('Still sending');
	t.false(connector.names().includes('close'));

	answer();
	await connector.waitForCall('send');
	await delay(150);
	await press('q');
	await connector.waitForCall('close');
	t.deepEqual(connector.names().slice(-2), ['send alice important', 'close']);
});

test('sure to quit, the same key does it', async t => {
	const connector = makeConnector();
	connector.sendText = async () => makeGate().gate as never;
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await press('important', ENTER);
	await waitFor(/important +Sending/);
	// Ctrl+C, when there is nothing written
	await press('\u0003');
	await waitFor('Still sending');
	await press('\u0003');
	await connector.waitForCall('close');
	t.true(connector.names().includes('close'));
});

test('a chat that is loading says so in its own place', async t => {
	const connector = makeConnector();
	const {gate, open: answer} = makeGate();
	connector.delays['alice'] = gate;
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/^alice [^]*Loading messages\.\.\.[^]*> Message/);
	answer();
	await waitFor(isGone('Loading'));
	await waitFor('hello from alice');
});
