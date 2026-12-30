/* eslint-disable @typescript-eslint/no-unsafe-call */

import test, {type ExecutionContext} from 'ava';
import {
	ENTER,
	ESCAPE,
	TAB,
	delay,
	makeConnector,
	makeGate,
	makeInfo,
	makeMessage,
	makeNetworkError,
	makeThread,
	openApp,
} from './_fake-chat.js';

const {Hub} = await import('../source/chat/hub.js');

// Two services in the same screen, with the same chats in both

const makeTwo = () => {
	const red = makeConnector();
	const blue = makeConnector();
	return {red, blue};
};

const openTwo = async (
	t: ExecutionContext,
	{red, blue}: ReturnType<typeof makeTwo>,
) => {
	t.timeout(60_000);
	return openApp(
		t,
		new Hub([
			{info: makeInfo('Red'), connector: red},
			{info: makeInfo('Blue'), connector: blue},
		]),
	);
};

test('the chats of every service are in one list, each with its own', async t => {
	const two = makeTwo();
	const {waitFor, press, getFrame} = await openTwo(t, two);
	await waitFor('hello from alice');
	t.regex(getFrame(), /^\[1 All 6] {3}2 Red 3 {4}3 Blue 3 .* 1-6 of 6 +Live/);
	t.regex(getFrame(), /> *\* +BL carol/);
	t.is(getFrame().match(/RE (alice|bob|carol)/g)?.length, 3);

	// The number of a service, and Tab for its folders
	await press('2');
	await waitFor(/2 Red \[Primary 3] General \? {2}Requests \?/);
	t.false(getFrame().includes('RE alice'));
	await press(TAB);
	await waitFor(/\[General]/);
	await press('3');
	await waitFor(/3 Blue \[Primary 3]/);

	// What was loaded with the others is not asked for again
	t.is(two.red.listRequests, 2);
	t.is(two.blue.listRequests, 1);
});

test('an answer goes where the chat is, and news say where they come from', async t => {
	const two = makeTwo();
	const {waitFor, press} = await openTwo(t, two);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/^BL carol/);
	await press('hi', ENTER);
	await two.blue.waitForCall('send carol hi');
	t.deepEqual(two.red.calls, []);

	two.red.receive(makeMessage('carol', 'from the other one'));
	await waitFor('RE carol +1');
	await press(ESCAPE);
	await waitFor(/\* +RE carol +from the other one/);
});

test('one that drops does not touch the other', async t => {
	const two = makeTwo();
	const {waitFor, press, getFrame} = await openTwo(t, two);
	await waitFor('hello from alice');
	two.blue.setStatus('disconnected', 'The connection was interrupted');
	await waitFor('BL Offline');
	await waitFor('Blue: The connection was interrupted');

	// In its own list there is only its state
	await press('2');
	await waitFor(/\[Primary 3].*Live/);
	await press('3');
	await waitFor(/\[Primary 3].*Offline/);
	t.false(getFrame().includes('BL Offline'));

	const {red, blue} = two;
	const before = red.listRequests;
	blue.setStatus('connected');
	await waitFor('Blue: Connected again');
	await delay(300);
	t.is(red.listRequests, before);
	t.is(blue.listRequests, 2);
});

test('the chats of one that does not load are not waited for', async t => {
	const two = makeTwo();
	const {gate, open} = makeGate();
	two.blue.listDelay = gate;
	const {waitFor, getFrame} = await openTwo(t, two);
	await waitFor('Loading your chats...');
	await delay(1000);
	t.false(getFrame().includes('RE alice'));
	await delay(4000);
	await waitFor('Still loading Blue...');
	t.regex(getFrame(), /RE alice/);
	open();
	await waitFor(/BL alice/);
	t.false(getFrame().includes('Still loading'));
});

test('a service without connection says so, and comes back on its own', async t => {
	const two = makeTwo();
	two.blue.problem = makeNetworkError();
	const {waitFor, getFrame} = await openTwo(t, two);
	await waitFor(/RE alice/);
	await waitFor('Blue: No connection');
	t.false(getFrame().includes('BL alice'));
	two.blue.problem = undefined;
	// Not at once: a change of the connection makes it try soon
	await delay(5500);
	await waitFor(/BL alice/);
	t.false(getFrame().includes('Blue: No connection'));
});

test('a search looks where the list is', async t => {
	const two = makeTwo();
	two.red.found = [makeThread('dora')];
	two.blue.found = [makeThread('dino')];
	const {waitFor, press, getFrame} = await openTwo(t, two);
	await waitFor('hello from alice');
	await press('/', 'd');
	await waitFor(/RE dora/);
	t.regex(getFrame(), /BL dino/);
	await press(ESCAPE, '3', '/', 'd');
	await waitFor('Search chats on Blue');
	await waitFor(/dino/);
	t.false(getFrame().includes('dora'));
	t.deepEqual(two.red.names(), ['search d']);
});

test('an accepted request only leaves the requests of its service', async t => {
	const two = makeTwo();
	const stranger = makeThread('stranger', {isRequest: true});
	for (const connector of [two.red, two.blue]) {
		connector.threads['requests'] = [stranger];
		connector.messages['stranger'] = [stranger.lastMessage!];
	}

	const {waitFor, press} = await openTwo(t, two);
	await waitFor('hello from alice');
	await press('2', TAB, TAB);
	await waitFor(/\[Requests 1]/);
	await press('3', TAB, TAB);
	await waitFor(/3 Blue .*\[Requests 1]/);
	await press(ENTER);
	await waitFor(/^BL stranger \(request\)/);
	await press(':accept', ENTER);
	await two.blue.waitForCall('accept stranger');
	await press(ESCAPE);
	await waitFor(/\[Requests]/);
	await press('2', TAB, TAB);
	await waitFor(/2 Red .*\[Requests 1]/);
	t.deepEqual(two.red.names(), []);
});

test('folders that come later take their place, wherever the user is', async t => {
	const two = makeTwo();
	const [primary, ...others] = two.red.folders;
	two.red.folders = [primary!];
	const {waitFor, press, getFrame} = await openTwo(t, two);
	await waitFor('hello from alice');
	await press('2');
	await waitFor(/\[2 Red 3]/);
	two.red.changeFolders([primary!, ...others]);
	await waitFor(/2 Red \[Primary 3] General \?/);
	t.is(two.red.listRequests, 1);

	// One that goes away while it is on screen
	await press(TAB);
	await waitFor(/\[General]/);
	two.red.changeFolders([primary!]);
	await waitFor(/^\[1 All 6]/);
	t.true(getFrame().includes('RE alice'));
	t.is(two.red.listRequests, 2);
	t.is(two.blue.listRequests, 1);
});
