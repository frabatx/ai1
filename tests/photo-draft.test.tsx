/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'ava';
import {Jimp} from 'jimp';
import {takePasteReports} from '../source/ui/hooks/use-paste-events.js';
import {UncertainSendError} from '../source/chat/send-problem.js';
import {
	ENTER,
	ESCAPE,
	FakeConnector,
	PASTE,
	TAB,
	delay,
	makeConnector,
	makeMessage,
	open,
	viewOnce,
} from './_fake-chat.js';

const picture = async (width = 40): Promise<Uint8Array> =>
	new Jimp({width, height: 30, color: 0xff_00_00_ff}).getBuffer('image/png');

test('a photo is pasted, seen and sent only when asked', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('^V photo');

	await press(PASTE);
	await waitFor('40×30');
	t.true(getFrame().includes('● Keep in chat'));
	await waitFor('Enter send photo');
	t.false(connector.names().some(name => name.startsWith('photo')));

	// Esc takes it away, without leaving the chat
	await press(ESCAPE);
	t.false(getFrame().includes('40×30'));
	await waitFor('^V photo');

	await press(PASTE);
	await waitFor('40×30');
	await press(ENTER);
	await waitFor('Sending the photo...');
	// Pressed twice by mistake, it goes only once
	await press(ENTER);
	await waitFor(/^(?![^]*40×30)/);
	t.deepEqual(
		connector.names().filter(name => name.startsWith('photo')),
		['photo alice 40x30 keep'],
	);
});

test('Tab chooses for how long it can be seen', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('● Keep in chat');
	await press(TAB);
	await waitFor('● View once');

	// Another photo in its place disappears too
	connector.clipboard = {picture: await picture(50)};
	await press(PASTE);
	await waitFor('50×30');
	await waitFor('● View once');
	await press(TAB);
	await waitFor('● Allow replay');
	await press(TAB);
	await waitFor('● Keep in chat');
	await press(TAB, ENTER);
	await waitFor('Photo sent: view once');
	t.true(connector.names().includes('photo alice 50x30 once'));
});

test('the text goes after its photo, and both come back if refused', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	connector.sendProblem = new Error('No network');
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press('look', ENTER);
	await waitFor('Photo not sent to alice: No network');
	t.regex(getFrame(), /40×30[^]*> look/);
	t.false(connector.names().some(name => name.startsWith('send')));

	// It may be there already: the user is told to look, not that it failed
	connector.sendProblem = new UncertainSendError('The photo');
	await press(ENTER);
	await waitFor('The photo may have been sent');
	t.false(getFrame().includes('not sent to'));
	// It stays written next to the photo, also after another problem
	connector.sendProblem = new Error('No network');
	await press(ENTER);
	await waitFor('Photo not sent to alice: No network');
	await waitFor('40×30 · may have been sent: check the chat');

	connector.sendProblem = undefined;
	await press(ENTER);
	await delay(400);
	t.deepEqual(
		connector.names().filter(name => !name.startsWith('seen')),
		[
			'photo alice 40x30 keep',
			'photo alice 40x30 keep',
			'photo alice 40x30 keep',
			'photo alice 40x30 keep',
			'send alice look',
		],
	);
});

test('a photo stays in its chat', async t => {
	const connector = makeConnector();
	connector.photoTime = 1000;
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(ENTER);
	await waitFor('Sending the photo');
	await press(ESCAPE);
	await waitFor('hello from bob');
	await press('j', ENTER);
	await waitFor(/^bob /);
	t.false(getFrame().includes('Sending the photo'));
	await delay(200);
	t.true(connector.names().includes('photo alice 40x30 keep'));
	t.false(connector.names().some(name => name.startsWith('photo bob')));
});

test('text in the clipboard is written, without its control characters', async t => {
	const connector = makeConnector();
	connector.clipboard = {text: 'two\u001B[31m words'};
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, 'say ', PASTE);
	await waitFor('> say two words');

	connector.clipboard = {};
	await press(PASTE);
	await waitFor('Nothing to paste');
	connector.clipboard = {picture: Buffer.from('broken')};
	await press(PASTE);
	await waitFor('Not pasted: This picture cannot be read');
});

test('no photo to who has not been accepted yet', async t => {
	const connector = makeConnector();
	connector.threads.primary![0]!.isRequest = true;
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(':accept to reply');
	await press(PASTE);
	await delay(200);
	t.false(getFrame().includes('40×30'));
});

test('a photo that should disappear but stays is reported', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	const receive = (rest: Record<string, unknown>) => {
		connector.receive({
			...viewOnce,
			...makeMessage('alice', '', true),
			id: 'sent:40x30',
			...rest,
		} as unknown as typeof viewOnce);
	};

	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB, ENTER);
	await waitFor('Photo sent: view once');
	receive({itemType: 'view_once'});
	await delay(100);
	t.false(getFrame().includes('Careful'));
	connector.messages.alice = [];
	await press(ESCAPE);
	await waitFor('hello from bob');

	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB, ENTER);
	await waitFor('Photo sent: view once');
	receive({itemType: 'media'});
	await waitFor('Careful: the service did not make that photo disappear');
});

test('that it stays can come out later, once the service tells all of it', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB, ENTER);
	await waitFor('Photo sent: view once');
	const sent = {...makeMessage('alice', '', true), id: 'sent:40x30'};
	connector.receive({
		...viewOnce,
		...sent,
		itemType: 'view_once',
		media: undefined,
	});
	await delay(100);
	t.false(getFrame().includes('Careful'));
	connector.receive({...viewOnce, ...sent, itemType: 'media'});
	await waitFor('Careful: the service did not make that photo disappear');
});

test('a photo that arrives late leaves the chat that is open where it is', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	connector.photoTime = 3000;
	connector.messages['bob'] = Array.from({length: 60}, (_, index) =>
		makeMessage('bob', `number ${index}`),
	);
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB, ENTER);
	await connector.waitForCall('photo');
	await press(ESCAPE);
	await waitFor('hello from bob');
	await press('j', ENTER);
	await waitFor('number 59');
	await connector.waitForCall('seen bob');
	await press(TAB, 'g');
	await waitFor(/number 0 /);
	connector.calls = [];
	connector.receive(makeMessage('bob', 'the last one'));
	await delay(3000);
	t.regex(getFrame(), /number 0 /);
	t.deepEqual(connector.names(), []);
});

test('a photo that disappears is in the chat as soon as it is sent', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB, ENTER);
	await waitFor('Photo sent: view once');
	await waitFor('View once photo');

	// Then the one of the service takes its place
	connector.receive({
		...viewOnce,
		...makeMessage('alice', '', true),
		id: 'sent:40x30',
		itemType: 'view_once',
	} as unknown as typeof viewOnce);
	await delay(100);
	t.is(getFrame().split('View once photo').length, 2);
	await press(ESCAPE);
	await waitFor('hello from bob');
	t.regex(getFrame(), /alice.*View once photo/);
});

test('the reports of a paste never become text', t => {
	const report = (body: string, end = '\u001B\\') =>
		`\u001B]5522;${body}${end}`;
	const whole =
		report('type=read:status=OK:pw=eA==') +
		report('type=read:status=DATA:mime=Lg==:pw=eA==;aW1hZ2UvcG5n') +
		report('type=read:status=DONE:pw=eA==', '\u0007');
	t.deepEqual(takePasteReports(`a${whole}b`), {
		rest: 'ab',
		pending: '',
		hasPasted: true,
	});

	// Cut anywhere, what is missing comes later
	for (let index = 1; index < whole.length; index++) {
		const first = takePasteReports(whole.slice(0, index));
		const second = takePasteReports(first.pending + whole.slice(index));
		t.is(first.rest + second.rest, '');
		t.true(first.hasPasted || second.hasPasted);
	}

	// The key, and other sequences, go on as they are
	for (const text of ['\u001B[A', 'plain', '\u001B]0;title\u0007']) {
		t.deepEqual(takePasteReports(text), {
			rest: text,
			pending: '',
			hasPasted: false,
		});
	}

	// The key alone may be the beginning of one: who reads it waits a little
	t.is(takePasteReports('a\u001B').pending, '\u001B');
});

test('a paste taken back, or left behind, never comes back', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB);
	await waitFor('● View once');

	// Taken back while the one that replaces it is being read
	let give = () => {};
	const content = {picture: await picture(50)};
	connector.clipboard = new Promise(resolve => {
		give = () => {
			resolve(content);
		};
	});
	await press(PASTE, ESCAPE);
	await waitFor(/^(?![^]*40×30)/);
	give();
	await delay(400);
	t.false(getFrame().includes('50×30'));

	// Left with it on the way, it does not appear in the next chat either
	connector.clipboard = new Promise(resolve => {
		give = () => {
			resolve(content);
		};
	});
	await press(PASTE);
	await press(ESCAPE, ESCAPE);
	await waitFor('hello from bob');
	await press('j', ENTER);
	await waitFor(/^bob /);
	give();
	await delay(400);
	t.false(getFrame().includes('50×30'));
	t.false(connector.names().some(name => name.startsWith('photo')));
});

test('an old Enter never sends the photo that came after it', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	// Escape and Enter so close that they come together
	await press(`${ESCAPE}${ENTER}`);
	await delay(200);
	t.false(connector.names().some(name => name.startsWith('photo')));
	t.true(getFrame().includes('40×30'));

	// Taken back during a slow sending, the next paste is not mixed with it
	connector.sendProblem = new Error('No network');
	connector.photoTime = 700;
	let give = () => {};
	connector.clipboard = new Promise(resolve => {
		give = () => {
			resolve({});
		};
	});
	await press(TAB, ENTER, PASTE);
	await press(ESCAPE);
	give();
	await waitFor('Photo not sent to alice');
	await waitFor('40×30');
	await waitFor('● View once');

	// The one that could not be read leaves nothing to send by mistake
	connector.clipboard = Promise.reject(new Error('Not a photo'));
	await press(PASTE);
	await waitFor('Not pasted: Not a photo');
	t.false(getFrame().includes('40×30'));
	await press(ENTER);
	t.deepEqual(
		connector.names().filter(name => name.startsWith('photo')),
		['photo alice 40x30 once'],
	);
});

test('a photo that cannot replace another does not leave the old one', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB);
	connector.clipboard = {picture: Buffer.from('broken')};
	await press(PASTE);
	await waitFor('Not pasted: This picture cannot be read');
	t.false(getFrame().includes('40×30'));

	// What was chosen counts for the next one
	connector.clipboard = {picture: await picture(50)};
	await press(PASTE);
	await waitFor('50×30');
	await waitFor('● View once');
});

test('a photo in the text does not go with the one attached', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai1-photo-'));
	t.teardown(async () => fs.rm(directory, {recursive: true}));
	const file = path.join(directory, 'a.png');
	await fs.writeFile(file, await picture());

	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB, `#${file} look`, ENTER);
	await waitFor('One photo at a time');
	await waitFor('● View once');
	await waitFor('look');

	// Nor does the path of something else, as if it were a word
	const secret = path.join(directory, 'private.txt');
	await fs.writeFile(secret, 'private');
	await press('\u0015', `look #${secret} ok`, ENTER);
	await waitFor('With # only photos can be sent');
	await waitFor('● View once');
	t.false(connector.names().some(name => /^(photo|send)/.test(String(name))));
});

test('what is left of a text cannot send another photo by itself', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai1-photo-'));
	t.teardown(async () => fs.rm(directory, {recursive: true}));
	const [first, second] = ['a.png', 'b.png'].map(name =>
		path.join(directory, name),
	);
	await fs.writeFile(first!, await picture());
	await fs.writeFile(second!, await picture(50));

	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	connector.sendText = async () => {
		throw new Error('Refused');
	};

	await press(ENTER, `#${first} ${second}`, ENTER);
	await waitFor('Only the photo was sent to alice');

	// Alone, the path of a photo is that photo, dropped there: not this one
	Object.assign(connector, {sendText: FakeConnector.prototype.sendText});
	await press(ENTER);
	await connector.waitForCall('send');
	t.deepEqual(
		connector.names().filter(name => /^(photo|send)/.test(String(name))),
		['photo alice 40x30 keep', `send alice ${second}`],
	);
});

test('no other photo goes with an answer while one is attached', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai1-photo-'));
	t.teardown(async () => fs.rm(directory, {recursive: true}));
	const file = path.join(directory, 'a.png');
	await fs.writeFile(file, await picture());

	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await press(TAB);
	await press(':');
	connector.clipboard = {picture: await picture(50)};
	await press('reply ', PASTE);
	await waitFor('50×30');
	await press(`#${file} look`, ENTER);
	await waitFor('One photo at a time');
	await waitFor('50×30');
	t.false(
		connector.names().some(name => /^(photo|send|reply)/.test(String(name))),
	);
});

test('Enter counts only for the photo that was there', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai1-photo-'));
	t.teardown(async () => fs.rm(directory, {recursive: true}));
	const file = path.join(directory, 'missing.png');
	// Its disk answers only when told
	let answer = () => {};
	const isAnswering = new Promise<void>(resolve => {
		answer = resolve;
	});
	const {stat} = fs;
	t.teardown(() => Object.assign(fs, {stat}));
	Object.assign(fs, {
		async stat(name: string) {
			if (name === file) await isAnswering;
			return stat(name);
		},
	});

	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB, file, ENTER, ESCAPE);
	connector.clipboard = {picture: await picture(50)};
	await press(PASTE);
	await waitFor('50×30');
	answer();
	await waitFor('Not sent: the photo has changed');
	await waitFor('● Keep in chat');
	await waitFor('missing.png');
	t.false(connector.names().some(name => /^(photo|send)/.test(String(name))));
});

test('what is typed while pasting stays after it', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	let give = () => {};
	connector.clipboard = new Promise(resolve => {
		give = () => {
			resolve({text: 'two words'});
		};
	});
	await press(ENTER, 'say ', PASTE, ' now');
	give();
	await waitFor('> say two words now');
});
