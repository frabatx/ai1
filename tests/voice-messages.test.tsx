/* eslint-disable @typescript-eslint/no-unsafe-call */

import test, {type ExecutionContext} from 'ava';
import type {Message} from '../source/chat/types.js';
import {
	DOWN,
	ENTER,
	ESCAPE,
	FOCUS_IN,
	FOCUS_OUT,
	TAB,
	delay,
	makeConnector,
	makeMessage,
	makeThread,
	makeVoice,
	open,
	paste,
	setVimKeys,
	viewOnce,
	type FakeConnector,
} from './_fake-chat.js';

const {ConfigManager} = await import('../source/config.js');

const PAUSE = '\u0010';
const SPEED = '\u0013';
const BACK = '\u0002';
const FORWARD = '\u0006';
const CLOSE = '\u0018';

const WAVE = '[▁▂▃▄▅▆▇█]{20}';

const makeVoiceConnector = (
	messages = [
		makeMessage('alice', 'listen'),
		makeVoice('alice'),
		makeMessage('alice', 'heard it?'),
	],
) => {
	const connector = makeConnector();
	connector.messages['alice'] = messages;
	// The list knows the same message as the chat, or nothing is marked as seen
	connector.threads['primary']![0] = makeThread('alice', {
		lastMessage: messages.at(-1),
	});
	return connector;
};

test.serial('a voice message plays while writing to someone else', async t => {
	const connector = makeVoiceConnector();
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('carol');
	await press(ENTER);
	await waitFor(new RegExp(String.raw`\[1\] Voice ${WAVE} 0:08`));
	t.false(getFrame().includes('^P'));

	// Chosen among the messages, it plays where it is
	await press(TAB, 'k');
	await waitFor('Enter play');
	await press(ENTER);
	await waitFor(
		new RegExp(String.raw`▶ alice +${WAVE} +0:00 / 0:08 +1x +\^P pause`),
	);
	await waitFor('Enter pause');
	t.is(connector.sounds.length, 1);
	connector.sounds[0]!.onProgress!(4.2);
	await waitFor(new RegExp(String.raw`\[1\] Voice ${WAVE} 0:04 / 0:08`));
	t.true(getFrame().includes('heard it?'));

	// The keys with Ctrl write nothing
	await press('i', 'note', SPEED, BACK, ' this');
	await waitFor('> note this');
	await waitFor(/0:00 \/ 0:08 +1.5x/);
	await delay(200);
	t.like(connector.sounds.at(-1), {startAt: 0, speed: 1.5});

	// The list, another chat, a message to someone else: it goes on
	await press(ESCAPE);
	await waitFor('[1 Primary');
	t.regex(getFrame(), /▶ alice .*1.5x/);
	t.true(getFrame().includes('Draft'));
	await press(DOWN, ENTER);
	await waitFor('hello from bob');
	await press('on my way', ENTER);
	await connector.waitForCall('send bob on my way');
	t.true(connector.names().includes('send bob on my way'));
	const latest = connector.sounds.at(-1)!;
	t.false(latest.isStopped);
	latest.onProgress!(6);
	await waitFor(/▶ alice .*0:06 \/ 0:08/);

	await press(PAUSE);
	await waitFor(/⏸ alice .*\^P play/);
	t.true(latest.isStopped);
	await press(PAUSE);
	await waitFor('▶ alice');
	t.like(connector.sounds.at(-1), {startAt: 6, speed: 1.5});

	// Once heard, its row goes away
	connector.sounds.at(-1)!.onEnd();
	await delay(100);
	t.false(getFrame().includes('alice'));
	t.is(ConfigManager.getInstance().get('chat.voiceSpeed'), 1.5);
	await ConfigManager.getInstance().set('chat.voiceSpeed', 1);
});

test.serial('in the list its keys do nothing else', async t => {
	const connector = makeVoiceConnector();
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('carol');
	await press(ENTER);
	await waitFor('[1] Voice');
	await press(':view 1', ENTER);
	await waitFor('▶ alice');
	await press(ESCAPE);
	await waitFor('[1 Primary');

	await press(SPEED);
	await waitFor(/▶ alice .*1.5x/);
	await press(SPEED, SPEED);
	await waitFor(/▶ alice .* 1x/);
	t.false(getFrame().includes('Settings'));
	await press(FORWARD);
	await waitFor('0:05 / 0:08');
	await press(CLOSE);
	await delay(100);
	t.false(getFrame().includes('0:05'));
	t.true(connector.sounds.at(-1)!.isStopped);
	// With nothing playing they do nothing at all
	await press(SPEED, PAUSE, BACK, FORWARD, CLOSE);
	t.true(getFrame().includes('[1 Primary'));
	t.false(getFrame().includes('Settings'));
});

test.serial('a click on the row moves along the voice message', async t => {
	const connector = makeVoiceConnector();
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('carol');
	await press(ENTER);
	await waitFor('[1] Voice');
	await press(':view 1', ENTER);
	await waitFor('▶ alice');

	const rows = getFrame().split('\n');
	const row = rows.findIndex(text => text.includes('▶ alice'));
	const wave = rows[row]!.search(/[▁▂▃▄▅▆▇█]/);
	const click = (column: number) => `\u001B[<0;${column + 1};${row + 1}M`;
	await press(click(wave + 10));
	await waitFor('0:04 / 0:08');
	await delay(200);
	t.like(connector.sounds.at(-1), {startAt: 4});
	await press(click(rows[row]!.indexOf('1x')));
	await waitFor('1.5x');
	await press(click(0));
	await waitFor('⏸ alice');
	await press(SPEED, SPEED);
	await waitFor(/⏸ alice .* 1x/);
});

test.serial('what cannot be heard says why', async t => {
	const connector = makeVoiceConnector();
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('carol');
	await press(ENTER);
	await waitFor('[1] Voice');
	await press(':view 1', ENTER);
	await waitFor('▶ alice');
	connector.sounds[0]!.onError('Playing this needs ffmpeg');
	await waitFor('Playing this needs ffmpeg');
	t.false(getFrame().includes('▶'));
});

test.serial('settings and photos do not stop it, leaving does', async t => {
	const connector = makeVoiceConnector();
	connector.messages['alice']!.push(viewOnce);
	const {getFrame, waitFor, press, leave} = await open(t, connector);
	await waitFor('carol');
	await press(ENTER);
	await waitFor('[2] Voice');
	await press(':view 2', ENTER);
	await waitFor('▶ alice');
	await press(':settings', ENTER);
	await waitFor(/Voice speed +1x/);
	t.false(getFrame().includes('▶'));
	connector.sounds[0]!.onProgress!(3);
	await press(ESCAPE);
	await waitFor(/▶ alice .*0:03/);
	await press(':view 1', ENTER);
	await waitFor('Open this photo?');
	await press('o');
	await waitFor('View-once from alice');
	t.false(connector.sounds[0]!.isStopped);
	await press(ESCAPE);
	await waitFor('▶ alice');
	leave();
	t.true(connector.sounds[0]!.isStopped);
});

test.serial('what is being read stays in place when it starts', async t => {
	const connector = makeVoiceConnector(
		Array.from({length: 60}, (_, index) =>
			index === 20
				? makeVoice('alice')
				: makeMessage('alice', `message ${index}.`),
		),
	);
	await setVimKeys(true);
	t.teardown(async () => setVimKeys(false));
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('carol');
	await press(ENTER);
	await waitFor('message 59.');
	await press(ESCAPE);
	await press(...Array.from({length: 39}, () => 'k'));
	await waitFor(/> +.*\[1] Voice/);
	// The lowest row on screen, the one that would be covered
	await press(...Array.from({length: 18}, () => 'k'));
	await press(...Array.from({length: 18}, () => 'j'));
	const getRow = (text: string) =>
		getFrame()
			.split('\n')
			.findIndex(row => row.includes(text));
	const before = getRow('[1] Voice');
	await press(ENTER);
	await waitFor('▶ alice');
	await delay(100);
	t.is(getRow('[1] Voice'), before);
	connector.sounds[0]!.onEnd();
	await delay(150);
	t.is(getRow('[1] Voice'), before);
	t.is(getRow('▶'), -1);
});

const listenToAlice = async (t: ExecutionContext, connector: FakeConnector) => {
	const app = await open(t, connector);
	await app.waitFor('carol');
	await app.press(ENTER);
	await app.waitFor('[1] Voice');
	await app.press(':view 1', ENTER);
	await app.waitFor('▶ alice');
	return app;
};

test.serial('keys that come together with a text are still keys', async t => {
	const connector = makeVoiceConnector();
	const {getFrame, waitFor, write} = await listenToAlice(t, connector);
	connector.sounds[0]!.onProgress!(7);
	// A busy app reads them all at once
	write(`a${SPEED}b${BACK}${BACK}c`);
	await waitFor('> abc');
	await waitFor(/0:00 \/ 0:08 +1.5x/);
	write(`${SPEED}${SPEED}`);
	await waitFor(/0:00 \/ 0:08 +1x/);
	t.true(getFrame().includes('> abc'));
});

test.serial('a video takes the place of the voice message', async t => {
	const connector = makeVoiceConnector();
	connector.messages['alice']!.push({
		...makeMessage('alice', 'video'),
		itemType: 'media',
		media: {
			id: 'video',
			kind: 'video',
			photos: [],
			videos: [{ref: 'a.mp4', width: 10, height: 10}],
		},
	});
	const {waitFor, press} = await listenToAlice(t, connector);
	await press(':view 2', ENTER);
	await waitFor('Sent by alice');
	t.true(connector.sounds[0]!.isStopped);
	await press(ESCAPE);
	await waitFor('⏸ alice');
});

test.serial('starting it never marks what is further down', async t => {
	const connector = makeVoiceConnector(
		Array.from({length: 60}, (_, index) =>
			index > 30 && index < 50
				? makeVoice('alice', `voice ${index}`)
				: makeMessage('alice', `message ${index}.`),
		),
	);
	const {getFrame, waitFor, press} = await open(t, connector);
	await waitFor('carol');
	await press(ENTER);
	await waitFor('message 59.');
	await connector.waitForCall('seen alice');
	t.deepEqual(connector.names(), ['seen alice alice:message 59.']);

	// Something comes while the window is not looked at
	await press(FOCUS_OUT);
	connector.receive(makeMessage('alice', 'news'));
	await waitFor('news');
	// Up by as many rows as needed to leave out only that one
	await press(TAB);
	for (let count = 0; count < 30 && getFrame().includes('news'); count++) {
		// eslint-disable-next-line no-await-in-loop -- one key at a time
		await press('k');
	}

	t.true(getFrame().includes('message 59.'));
	await press(FOCUS_IN, ENTER);
	await waitFor('▶ alice');
	await delay(1000);
	t.false(getFrame().includes('news'));
	t.false(connector.names().includes('seen alice alice:news'));
});

test.serial('without space for the messages nothing is seen', async t => {
	const connector = makeVoiceConnector();
	const {getFrame, waitFor, press, write} = await listenToAlice(t, connector);
	// The composer takes all the rows but those of the header and of the voice
	write(paste(Array.from({length: 20}, (_, row) => `row ${row}`).join('\n')));
	await waitFor('row 19');
	t.false(getFrame().includes('heard it?'));
	connector.receive(makeMessage('alice', 'news'));
	await delay(1000);
	t.false(getFrame().includes('news'));
	t.false(connector.names().includes('seen alice alice:news'));

	await press('\u0003');
	await waitFor('news');
	await connector.waitForCall('seen alice alice:news');
	t.true(connector.names().includes('seen alice alice:news'));
});

test.serial('the next one starts on its own, also from elsewhere', async t => {
	const connector = makeVoiceConnector([
		makeVoice('alice', 'first'),
		makeVoice('alice', 'second'),
	]);
	const {waitFor, press} = await listenToAlice(t, connector);
	// It arrives while the chat is open
	connector.receive(makeVoice('alice', 'third'));
	await waitFor('[3] Voice');
	connector.sounds[0]!.onEnd();
	await delay(250);
	t.is(connector.sounds.length, 2);

	// In another chat it still knows what comes next
	await press(ESCAPE, DOWN, ENTER);
	await waitFor('hello from bob');
	connector.sounds[1]!.onEnd();
	await waitFor(/▶ alice .*0:00/);
	await delay(250);
	t.is(connector.sounds.length, 3);
	connector.sounds[2]!.onEnd();
	await delay(250);
	t.is(connector.sounds.length, 3);

	await ConfigManager.getInstance().set('chat.voiceAutoplay', false);
	t.teardown(async () =>
		ConfigManager.getInstance().set('chat.voiceAutoplay', true),
	);
	await press(ESCAPE, 'k', ENTER);
	await waitFor('[1] Voice');
	await press(':view 1', ENTER);
	await waitFor('▶ alice');
	connector.sounds[3]!.onEnd();
	await delay(250);
	t.is(connector.sounds.length, 4);
});

test.serial('one that was taken back does not start', async t => {
	const connector = makeVoiceConnector([
		makeVoice('alice', 'first'),
		makeVoice('alice', 'second'),
		makeMessage('alice', 'never mind'),
	]);
	const {waitFor, getFrame} = await listenToAlice(t, connector);
	const [first, , last] = connector.messages['alice']!;
	connector.messages['alice'] = [first!, last!];
	connector.setStatus('disconnected');
	await delay(100);
	connector.setStatus('connected');
	await waitFor(/^(?![^]*\[2] Voice)[^]*never mind/);
	t.true(getFrame().includes('[1] Voice'));
	connector.sounds[0]!.onEnd();
	await delay(250);
	t.is(connector.sounds.length, 1);
});

test.serial('who sent it is told once that it was heard', async t => {
	const connector = makeVoiceConnector([
		makeVoice('alice', 'old'),
		makeVoice('alice', 'new', true),
	]);
	const tell = connector.markAsOpened.bind(connector);
	connector.markAsOpened = async () => {
		throw new Error('It did not work');
	};

	const {waitFor, press} = await listenToAlice(t, connector);
	connector.sounds[0]!.onProgress!(1);
	connector.sounds[0]!.onEnd();
	await delay(250);
	// Nobody is told before there is something to hear
	t.is(connector.sounds.length, 2);
	connector.sounds[1]!.onProgress!(1);
	await waitFor('alice was not told that you listened: It did not work');

	connector.markAsOpened = tell;
	await press(PAUSE, PAUSE);
	for (const _turn of [1, 2]) {
		connector.sounds.at(-1)!.onProgress!(2);
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await press(PAUSE, PAUSE);
	}

	t.deepEqual(
		connector.names().filter(name => name.startsWith('opened')),
		['opened alice alice:new'],
	);
});
