/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {IncomingCall} from '../source/chat/video-call.js';
import {
	ENTER,
	ESCAPE,
	delay,
	makeConnector,
	makeGate,
	makeMessage,
	open,
	openAlice,
} from './_fake-chat.js';

const isGone = (text: string) => new RegExp(`^(?![^]*${text})`);

test('the first screen lasts until all the chats are there', async t => {
	const connector = makeConnector();
	const {gate, open: answer} = makeGate();
	connector.listDelay = gate;
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('Loading your chats...');
	await waitFor('AI1');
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

test.serial(
	'only explicit confirmation starts a video call and leaving releases it',
	async t => {
		const {connector, press, waitFor} = await openAlice(t);
		const events: string[] = [];
		connector.videoCall = id => ({
			kind: 'native',
			async start(context) {
				events.push(id);
				context.signal.addEventListener('abort', () => {
					events.push('stop');
				});
				context.controls(async muted => {
					events.push(muted ? 'mute' : 'unmute');
				});
				context.status('Connected');
			},
		});
		await press(':videocall', ENTER);
		await waitFor('c call');
		await press(ENTER, 'o', ESCAPE);
		await waitFor('hello from alice');
		t.deepEqual(events, []);
		await press(':videocall', ENTER);
		await waitFor('c call');
		await press('c');
		await waitFor('Connected');
		await press('c', 'm');
		await waitFor('Muted');
		await press('m');
		await waitFor('Unmuted');
		await press(ESCAPE);
		await waitFor('hello from alice');
		t.deepEqual(events, ['alice', 'mute', 'unmute', 'stop']);
	},
);

test.serial(
	'opening an external conversation requires its own key',
	async t => {
		const {connector, press, waitFor} = await openAlice(t);
		let count = 0;
		connector.videoCall = () => ({
			kind: 'external',
			async open() {
				count++;
			},
		});
		await press(':videocall', ENTER);
		await waitFor('o open chat');
		await press('c', ENTER);
		t.is(count, 0);
		await press('o');
		await waitFor('hello from alice');
		t.is(count, 1);
	},
);

test.serial(
	'an incoming call leaves the draft alone and requires a separate answer',
	async t => {
		const {connector, press, waitFor, getFrame} = await openAlice(t);
		const events: string[] = [];
		const ring = (video: boolean) => {
			const call = new IncomingCall({
				title: 'Alice',
				video,
				async answer(context, camera) {
					events.push(camera ? 'video' : 'audio');
					context.status('Connected');
					context.signal.addEventListener('abort', () => {
						events.push('stop');
					});
				},
				async decline() {
					events.push('decline');
				},
			});
			connector.emit('incoming', call);
			return call;
		};

		await press('draft ');
		ring(true);
		await waitFor('Ctrl+Y');
		await press('a', 'v', 'd');
		await waitFor('draft avd');
		t.deepEqual(events, []);
		await press('\u0019');
		await waitFor('v video');
		await press('a');
		await waitFor('Mic only');
		await press(ESCAPE);
		await waitFor('draft avd');
		t.false(getFrame().includes('Ctrl+Y'));
		t.deepEqual(events, ['audio', 'stop']);
		ring(false);
		await waitFor('Ctrl+Y');
		await press('\u0019');
		await waitFor('a audio');
		await press('v');
		t.false(getFrame().includes('v video'));
		await press('d');
		await waitFor('draft avd');
		t.deepEqual(events, ['audio', 'stop', 'decline']);
		const missed = ring(true);
		await waitFor('Ctrl+Y');
		await press('\u0019');
		await waitFor('v video');
		missed.cancel();
		await waitFor('draft avd');
		ring(true);
		await waitFor('Ctrl+Y');
		await press('\u0019');
		await waitFor('v video');
		await press(ESCAPE);
		await waitFor('draft avd');
		t.deepEqual(events, ['audio', 'stop', 'decline']);
		ring(true);
		await waitFor('Ctrl+Y');
		await press('\u0019');
		await waitFor('v video');
		await press('v');
		await waitFor('Camera + mic');
		await press(ESCAPE);
		await waitFor('draft avd');
		t.deepEqual(events, ['audio', 'stop', 'decline', 'video', 'stop']);
	},
);

test.serial(
	'a browser preview can be stopped without opening another conversation',
	async t => {
		const {connector, press, waitFor} = await openAlice(t);
		const events: string[] = [];
		connector.videoCall = () => ({
			kind: 'external',
			async open() {
				events.push('open');
			},
			async mirror(context) {
				events.push('preview');
				context.signal.addEventListener('abort', () => {
					events.push('stop');
				});
				context.status('Connected');
			},
		});
		await press(':videocall', ENTER);
		await waitFor('b show here');
		await press('b');
		await waitFor('Audio in browser');
		await press(ESCAPE);
		await waitFor('hello from alice');
		t.deepEqual(events, ['preview', 'stop']);
	},
);
