/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, {type ExecutionContext} from 'ava';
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
	makeGate,
	makeMessage,
	open,
	paste,
	viewOnce,
} from './_fake-chat.js';
import {makeVideo} from './_made-up-video.js';

const BACKSPACE = '\u007F';

const picture = async (width = 40): Promise<Uint8Array> =>
	new Jimp({width, height: 30, color: 0xff_00_00_ff}).getBuffer('image/png');

/** Files with these names, gone at the end of the test */
const makeFiles = async (
	t: ExecutionContext,
	files: Record<string, Uint8Array | string>,
) => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai1-media-'));
	t.teardown(async () => fs.rm(directory, {recursive: true}));
	return Promise.all(
		Object.entries(files).map(async ([name, content]) => {
			const file = path.join(directory, name);
			await fs.writeFile(file, content);
			return file;
		}),
	);
};

/** What was sent, in order */
const getSent = (connector: FakeConnector) =>
	connector.names().filter(name => /^(photo|video|send|reply)/.test(name));

/** The chat with alice, open, with this in the clipboard */
const openWith = async (
	t: ExecutionContext,
	clipboard: FakeConnector['clipboard'],
	changes: Partial<FakeConnector> = {},
) => {
	const connector = Object.assign(makeConnector(), {clipboard}, changes);
	const app = await open(t, connector);
	await app.waitFor('hello from alice');
	await app.press(ENTER);
	await app.waitFor('Today');
	return {connector, ...app};
};

test.serial('a photo is pasted, seen and sent only when asked', async t => {
	const {connector, waitFor, press, getFrame} = await openWith(t, {
		picture: await picture(),
	});
	await press(PASTE);
	await waitFor('Photo 40×30');
	t.true(getFrame().includes('● Keep in chat'));
	await waitFor('Enter send photo');
	t.deepEqual(getSent(connector), []);

	// Esc takes it away, without leaving the chat
	await press(ESCAPE);
	t.false(getFrame().includes('40×30'));
	await waitFor('^V photo');

	// Pressed twice by mistake, it goes only once
	await press(PASTE);
	await waitFor('40×30');
	await press(ENTER, ENTER);
	await delay(200);
	t.false(getFrame().includes('40×30'));
	t.deepEqual(getSent(connector), ['photo alice 40x30 keep']);
});

test.serial(
	'Ctrl+G switches both ways from the original in memory, keeping view once',
	async t => {
		const changeQuality = '\u0007';
		const {connector, waitFor, press} = await openWith(t, {
			picture: await picture(3000),
		});
		await press(PASTE);
		await waitFor('Photo 2048×');
		await press(TAB, changeQuality);
		await waitFor('Full resolution');
		await waitFor('3000×30');
		await waitFor('● View once');
		await press(changeQuality);
		await waitFor('Photo 2048×');
		await press(changeQuality);
		await waitFor('3000×30');
		connector.clipboard = {picture: await picture(2700)};
		await press(PASTE);
		await waitFor('2 photos 3000×30, 2700×30');
		await press(ENTER);
		await connector.waitForCall('photo alice 2700x30 once');
		t.deepEqual(getSent(connector), [
			'photo alice 3000x30 once',
			'photo alice 2700x30 once',
		]);
	},
);

test.serial(
	'full size can be selected for an upload and is local to that send',
	async t => {
		const [file] = await makeFiles(t, {'big photo.png': await picture(3000)});
		const {connector, press} = await openWith(t, {});
		await press(`:upload --full "${file!}"`, ENTER);
		await connector.waitForCall('photo alice 3000x30 keep');
		await press(`:upload "${file!}"`, ENTER);
		await connector.waitForCall('photo alice 2048x');
	},
);

test.serial('several photos and videos go with the same text', async t => {
	const [video] = await makeFiles(t, {'clip.mp4': makeVideo()});
	const {connector, waitFor, press} = await openWith(t, {
		picture: await picture(),
	});
	await press(PASTE);
	await waitFor('Photo 40×30');
	connector.clipboard = {picture: await picture(50)};
	await press(PASTE);
	await waitFor('2 photos 40×30, 50×30');
	await press(paste(video!));
	await waitFor('2 photos and 1 video 40×30, 50×30, 0:05');
	await waitFor('Enter send 2 photos and 1 video');

	// The last one was a mistake
	await press(BACKSPACE);
	await waitFor('2 photos 40×30, 50×30');
	await press(paste(video!));
	await waitFor('0:05');
	await press('look at these', ENTER);
	await connector.waitForCall('send');
	t.deepEqual(getSent(connector), [
		'photo alice 40x30 keep',
		'photo alice 50x30 keep',
		'video alice 640x360 keep',
		'send alice look at these',
	]);
});

test.serial(
	'files copied or dropped together are attached together',
	async t => {
		const [one, two, video, text] = await makeFiles(t, {
			'one.png': await picture(),
			'two of them.png': await picture(50),
			'clip.mov': makeVideo(),
			'notes.txt': 'private',
		});
		const {connector, waitFor, press} = await openWith(
			t,
			{files: [one!, video!]},
			{maxMediaTogether: 2},
		);
		await press(PASTE);
		await waitFor('1 photo and 1 video 40×30, 0:05');
		await press(paste(`'${two!}' ${one!}`));
		await waitFor('3 photos and 1 video 40×30, 0:05, 50×30, 40×30');

		// Nothing else is read, and what was there stays
		await press(paste(text!));
		await waitFor(
			'Not attached: Only photos and MP4 or MOV videos can be sent',
		);
		await press(ENTER);
		await connector.waitForCall('photo', 2);
		// As many together as the service takes
		t.deepEqual(getSent(connector), [
			'photo alice 40x30+640x360 keep',
			'photo alice 50x30+40x30 keep',
		]);
	},
);

test.serial(
	'holding Backspace erases the text, not what goes with it',
	async t => {
		const {waitFor, press, write, getFrame} = await openWith(t, {
			picture: await picture(),
		});
		await press(PASTE);
		await waitFor('40×30');
		await press('abc');
		for (let count = 0; count < 6; count++) {
			write(BACKSPACE);
			// eslint-disable-next-line no-await-in-loop -- as fast as a held key
			await delay(30);
		}

		await waitFor(/> Message/);
		t.true(getFrame().includes('40×30'));
		await delay(450);
		await press(BACKSPACE);
		await waitFor('^V photo');
		t.false(getFrame().includes('40×30'));
	},
);

test.serial('Tab chooses for how long they can be seen', async t => {
	const {connector, waitFor, press} = await openWith(t, {
		picture: await picture(),
	});
	await press(PASTE);
	await waitFor('● Keep in chat');
	await press(TAB);
	await waitFor('● View once');

	// The next one disappears too
	connector.clipboard = {picture: await picture(50)};
	await press(PASTE);
	await waitFor('2 photos 40×30, 50×30');
	await waitFor('● View once');
	await press(TAB);
	await waitFor('● Allow replay');
	await press(TAB);
	await waitFor('● Keep in chat');
	await press(TAB, ENTER);
	await waitFor('2 photos sent: view once');
	t.deepEqual(getSent(connector), [
		'photo alice 40x30 once',
		'photo alice 50x30 once',
	]);
});

test.serial('what cannot disappear does not go with what does', async t => {
	const [video] = await makeFiles(t, {'clip.mp4': makeVideo()});
	const {connector, waitFor, press, getFrame} = await openWith(
		t,
		{picture: await picture()},
		{
			getMediaViews: (_threadId, kind) =>
				kind === 'video' ? ['keep'] : ['keep', 'once'],
		},
	);
	await press(PASTE);
	await waitFor('40×30');
	await press(TAB, paste(video!));
	await waitFor('Not attached: Videos cannot disappear here');
	t.regex(getFrame(), /Photo 40×30/);
	await press(TAB);
	await waitFor('● Keep in chat');
	await press(paste(video!));
	await waitFor('1 photo and 1 video');
	// There is nothing left to choose
	t.false(getFrame().includes('View once'));

	// Nor if its path is in the text
	await press(ESCAPE, PASTE);
	await waitFor('Photo 40×30');
	await press(TAB, `#${video!} look`, ENTER);
	await waitFor('Videos cannot disappear here');
	await waitFor('● View once');
	t.deepEqual(getSent(connector), []);
});

test.serial(
	'the text goes after its photo, and both come back if refused',
	async t => {
		const {connector, waitFor, press, getFrame} = await openWith(
			t,
			{picture: await picture()},
			{sendProblem: new Error('No network')},
		);
		await press(PASTE);
		await waitFor('40×30');
		await press('look', ENTER);
		await waitFor('Photo not sent to alice: No network');
		t.regex(getFrame(), /40×30[^]*> look/);
		t.false(getFrame().includes('Sending'));

		// It may be there already: the user is told to look, not that it failed
		connector.sendProblem = new UncertainSendError('The photo');
		await press(ENTER);
		await waitFor('The photo may have been sent');
		t.false(getFrame().includes('not sent to'));
		// It stays written next to the photo, also after another problem
		connector.sendProblem = new Error('No network');
		await press(ENTER);
		await waitFor('No network');
		await waitFor('40×30 · may have been sent: check the chat');
		t.false(getFrame().includes('not sent to'));

		connector.sendProblem = undefined;
		await press(ENTER);
		await connector.waitForCall('send');
		t.deepEqual(getSent(connector), [
			...Array.from({length: 4}, () => 'photo alice 40x30 keep'),
			'send alice look',
		]);
	},
);

test.serial('only what was not sent comes back', async t => {
	const {connector, waitFor, press, getFrame} = await openWith(t, {
		picture: await picture(),
	});
	for (const width of [50, 60]) {
		// eslint-disable-next-line no-await-in-loop
		await press(PASTE);
		// eslint-disable-next-line no-await-in-loop
		connector.clipboard = {picture: await picture(width)};
		// eslint-disable-next-line no-await-in-loop
		await waitFor(`${width - 10}×30`);
	}

	const {gate, open: refuse} = makeGate();
	const {sendMedia} = connector;
	connector.sendMedia = async (threadId, media, view) => {
		if (media[0]!.width === 40)
			return sendMedia.call(connector, threadId, media, view);
		await gate;
		throw new Error('Refused');
	};

	await press('look', ENTER);
	await connector.waitForCall('photo');
	// Meanwhile something else is written, and another photo is attached
	await press(PASTE);
	await waitFor('60×30');
	await press(TAB, 'and this');
	refuse();
	await waitFor('Only 1 of 2 were sent to alice: Refused');
	t.is(getFrame().split('Sending').length, 1);

	// The two are not the same message, nor for the same time: one at a time
	await waitFor('1 message waiting');
	t.regex(getFrame(), /Photo 60×30[^]*● View once[^]*> and this/);
	connector.sendMedia = sendMedia;
	await press(ENTER);
	await connector.waitForCall('send');
	await press(ENTER);
	await waitFor('Photo 50×30');
	t.regex(getFrame(), /● Keep in chat[^]*> look/);
	t.false(getFrame().includes('message waiting'));
	await press(ENTER);
	await connector.waitForCall('send', 2);
	t.deepEqual(getSent(connector), [
		'photo alice 40x30 keep',
		'photo alice 60x30 once',
		'send alice and this',
		'photo alice 50x30 keep',
		'send alice look',
	]);
});

test.serial(
	'one that may be there already is sent again only as it was',
	async t => {
		const [photo] = await makeFiles(t, {'other.png': await picture(50)});
		const ids: string[][] = [];
		const {connector, waitFor, press, getFrame} = await openWith(
			t,
			{picture: await picture()},
			{sendProblem: new UncertainSendError('The photo'), maxMediaTogether: 10},
		);
		const {sendMedia} = connector;
		connector.sendMedia = async (threadId, media, view) => {
			ids.push(media.map(({sendingId}) => sendingId));
			return sendMedia.call(connector, threadId, media, view);
		};

		await press(PASTE);
		await waitFor('40×30');
		await press(ENTER);
		await waitFor('may have been sent: check the chat');
		// Neither for how long it is seen, nor what goes with it
		const refusal = 'First send again what may be there already';
		await press(TAB);
		await waitFor(refusal);
		t.regex(getFrame(), /● Keep in chat/);
		t.false(getFrame().includes('View once'));
		await press(PASTE);
		await waitFor(`Not attached: ${refusal}`);
		await press(`#${photo!} too`, ENTER);
		await waitFor(`Retry failed in alice: ${refusal}`);
		await waitFor(/Photo 40×30[^]*> #/);
		t.is(ids.length, 1);

		// Refused now, it can still be there from the first time
		connector.sendProblem = new Error('Refused');
		await press('\u0015', ENTER);
		await waitFor('Retry failed in alice: Refused');
		await waitFor('may have been sent: check the chat');
		t.deepEqual(ids[1], ids[0]);

		// Taken away and attached again it is another one
		await press(ESCAPE, PASTE);
		await waitFor('40×30');
		t.false(getFrame().includes('may have been sent'));
		await press(ENTER);
		await waitFor('Photo not sent to alice: Refused');
		t.notDeepEqual(ids[2], ids[0]);
		// This one is not there: it can change, and then it is not the same
		connector.sendProblem = undefined;
		await press(ENTER);
		await connector.waitForCall('photo', 4);
		t.deepEqual(ids[3], ids[2]);
	},
);

test.serial(
	'a photo that was refused is another one once it changes',
	async t => {
		const [other] = await makeFiles(t, {'other.png': await picture(50)});
		const ids: string[] = [];
		const {connector, waitFor, press} = await openWith(
			t,
			{picture: await picture()},
			{sendProblem: new Error('Refused')},
		);
		const {sendMedia} = connector;
		connector.sendMedia = async (threadId, media, view) => {
			ids.push(media[0]!.sendingId);
			return sendMedia.call(connector, threadId, media, view);
		};

		await press(PASTE);
		await waitFor('40×30');
		await press(ENTER);
		await connector.waitForCall('photo');
		await waitFor('not sent to alice');
		const changes: string[][] = [[TAB], [PASTE, BACKSPACE], [`#${other!} too`]];
		for (const [index, keys] of changes.entries()) {
			for (const key of keys) {
				// eslint-disable-next-line no-await-in-loop -- one after the other
				await press(key);
				// eslint-disable-next-line no-await-in-loop -- the photo gets ready
				await delay(300);
			}

			// eslint-disable-next-line no-await-in-loop
			await press(ENTER);
			// eslint-disable-next-line no-await-in-loop
			await connector.waitForCall('photo', index + 2);
			// eslint-disable-next-line no-await-in-loop
			await waitFor('40×30');
		}

		t.is(new Set(ids).size, 4);
	},
);

test.serial('writing goes on while something is being sent', async t => {
	const {gate, open: arrive} = makeGate();
	const {connector, waitFor, press, getFrame} = await openWith(
		t,
		{picture: await picture()},
		{mediaDelay: gate},
	);
	await press(PASTE);
	await waitFor('40×30');
	await press('first', ENTER);
	// All of it is in the chat at once
	await waitFor(/first +Sending/);
	await press('second', ENTER, 'third');
	await waitFor(/second +Sending/);
	await waitFor('> third');
	t.deepEqual(getSent(connector), ['photo alice 40x30 keep']);

	arrive();
	await connector.waitForCall('send', 2);
	t.deepEqual(getSent(connector), [
		'photo alice 40x30 keep',
		'send alice first',
		'send alice second',
	]);
	await waitFor(/^(?![^]*Sending)/);
	t.regex(getFrame(), /first[^]*second[^]*> third/);
});

test.serial('a photo stays in its chat', async t => {
	const {connector, waitFor, press, getFrame} = await openWith(t, {
		picture: await picture(),
	});
	await press(PASTE);
	await waitFor('40×30');
	await press(TAB);
	await waitFor('● View once');
	// Two are sent to someone while another chat is open
	const {gate, open: arrive} = makeGate();
	connector.mediaDelay = gate;
	await press(ENTER);
	await connector.waitForCall('photo');
	await press(PASTE);
	await waitFor('40×30');
	await press(ESCAPE, ESCAPE);
	await waitFor('hello from bob');
	await press('j', ENTER);
	await waitFor(/^bob /);
	t.notRegex(getFrame(), /40×30|View once|Sending/);
	await press('hello', ENTER);
	await connector.waitForCall('send');
	t.deepEqual(getSent(connector), ['photo alice 40x30 once', 'send bob hello']);
	arrive();
});

test.serial(
	'text in the clipboard is written, without its control characters',
	async t => {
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
		await waitFor('Not attached: This picture cannot be read');
	},
);

test.serial('no photo to who has not been accepted yet', async t => {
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

test.serial('a photo that should disappear but stays is reported', async t => {
	const connector = makeConnector();
	connector.clipboard = {picture: await picture()};
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	const receive = (id: string, rest: Record<string, unknown>) => {
		connector.receive({
			...viewOnce,
			...makeMessage('alice', '', true),
			id,
			...rest,
		} as unknown as typeof viewOnce);
	};

	await press(ENTER, PASTE);
	await waitFor('40×30');
	await press(TAB, ENTER);
	await waitFor('Photo sent: view once');
	receive('sent:40x30', {itemType: 'view_once'});
	await delay(100);
	t.false(getFrame().includes('Careful'));

	connector.clipboard = {picture: await picture(50)};
	await press(PASTE);
	await waitFor('50×30');
	await press(TAB, ENTER);
	await waitFor('Photo sent: view once');
	receive('sent:50x30', {itemType: 'media'});
	await waitFor('Careful: Service did not make that photo disappear');
});

test.serial(
	'that it stays can come out later, once the service tells all of it',
	async t => {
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
		await waitFor('Careful: Service did not make that photo disappear');
	},
);

test.serial(
	'a photo that arrives late leaves the chat that is open where it is',
	async t => {
		const connector = makeConnector();
		connector.clipboard = {picture: await picture()};
		const {gate, open: arrive} = makeGate();
		connector.mediaDelay = gate;
		for (let index = 0; index < 60; index++) {
			connector.messages['bob']!.push(makeMessage('bob', `number ${index}`));
		}

		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER, PASTE);
		await waitFor('40×30');
		await press(TAB, ENTER);
		await waitFor(/You +View once photo/);
		await press(ESCAPE);
		await waitFor('hello from bob');
		await press('j', ENTER);
		await waitFor('number 59');
		await connector.waitForCall('seen bob');
		await press(TAB, 'g');
		await waitFor(/number 0 /);
		connector.calls = [];
		connector.receive(makeMessage('bob', 'the last one'));
		arrive();
		await waitFor('Photo sent');
		t.regex(getFrame(), /number 0 /);
		t.deepEqual(connector.names(), []);
	},
);

test.serial(
	'a photo that disappears is in the chat as soon as it is sent',
	async t => {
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
	},
);

test.serial('the reports of a paste never become text', t => {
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

test.serial('a paste taken back, or left behind, never comes back', async t => {
	const {connector, waitFor, press, getFrame} = await openWith(t, {
		picture: await picture(),
	});
	await press(PASTE);
	await waitFor('40×30');

	// Taken back while the next one is being read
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
	t.deepEqual(getSent(connector), []);
});

test.serial('Enter counts only for what is there', async t => {
	const {connector, waitFor, press, getFrame} = await openWith(t, {
		picture: await picture(),
	});
	await press(PASTE);
	await waitFor('40×30');
	// Escape and Enter so close that they come together
	await press(`${ESCAPE}${ENTER}`);
	await delay(200);
	t.true(getFrame().includes('40×30'));

	// The next one is not ready yet: nothing leaves without it
	let give = () => {};
	const content = {picture: await picture(50)};
	connector.clipboard = new Promise(resolve => {
		give = () => {
			resolve(content);
		};
	});
	await press(PASTE, 'look', ENTER);
	await delay(200);
	t.deepEqual(getSent(connector), []);
	give();
	await waitFor('2 photos 40×30, 50×30');
	await waitFor('> look');

	// One that cannot be read leaves the others where they are
	connector.clipboard = {picture: Buffer.from('broken')};
	await press(PASTE);
	await waitFor('Not attached: This picture cannot be read');
	await waitFor('2 photos 40×30, 50×30');
	await press(ENTER);
	await connector.waitForCall('send');
	t.deepEqual(getSent(connector), [
		'photo alice 40x30 keep',
		'photo alice 50x30 keep',
		'send alice look',
	]);
});

test.serial(
	'a photo in the text goes with those attached, as they do',
	async t => {
		const [photo, secret] = await makeFiles(t, {
			'a.png': await picture(50),
			'private.txt': 'private',
		});
		const {connector, waitFor, press} = await openWith(t, {
			picture: await picture(),
		});
		await press(PASTE);
		await waitFor('40×30');
		await press(TAB);
		// Never the path of something else, as if it were a word
		await press(`look #${secret!} ok`, ENTER);
		await waitFor('Only photos and MP4 or MOV videos can be sent');
		await waitFor('● View once');
		t.deepEqual(getSent(connector), []);

		await press('\u0015', `#${photo!} look`, ENTER);
		await connector.waitForCall('send');
		t.deepEqual(getSent(connector), [
			'photo alice 40x30 once',
			'photo alice 50x30 once',
			'send alice look',
		]);
	},
);

test.serial(
	'what is left of a text cannot send another photo by itself',
	async t => {
		const [first, second] = await makeFiles(t, {
			'a.png': await picture(),
			'b.png': await picture(50),
		});
		const {connector, waitFor, press} = await openWith(t, {});
		connector.sendText = async () => {
			throw new Error('Refused');
		};

		await press(`#${first!} ${second!}`, ENTER);
		await waitFor('Only the photo was sent to alice');

		// Alone, the path of a photo is that photo, dropped there: not this one
		Object.assign(connector, {sendText: FakeConnector.prototype.sendText});
		await press(ENTER);
		await connector.waitForCall('send');
		t.deepEqual(getSent(connector), [
			'photo alice 40x30 keep',
			`send alice ${second!}`,
		]);
	},
);

test.serial('photos go before the answer they are attached to', async t => {
	const {connector, waitFor, press} = await openWith(t, {
		picture: await picture(),
	});
	await press(TAB, 'r');
	await waitFor('↪ alice: hello from alice');
	await press(PASTE);
	await waitFor('40×30');
	await press('nice', ENTER);
	await connector.waitForCall('reply');
	t.deepEqual(getSent(connector), [
		'photo alice 40x30 keep',
		'reply alice nice alice:hello from alice',
	]);
});

test.serial('what is typed while pasting stays after it', async t => {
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

test.serial(
	'what stays never goes with something chosen to disappear',
	async t => {
		const [video] = await makeFiles(t, {'clip.mp4': makeVideo()});
		const {connector, waitFor, press, getFrame} = await openWith(
			t,
			{picture: await picture()},
			{
				getMediaViews: (_threadId, kind) =>
					kind === 'video' ? ['keep'] : ['keep', 'once'],
			},
		);
		const {gate, open: refuse} = makeGate();
		connector.sendMedia = async () => {
			await gate;
			throw new Error('Refused');
		};

		await press(PASTE);
		await waitFor('40×30');
		await press(TAB, ENTER);
		await waitFor(/View once photo +Sending/);
		// Meanwhile a video that cannot disappear is attached
		await press(paste(video!));
		await waitFor('● Keep in chat');
		refuse();
		await waitFor('Photo not sent to alice: Refused');
		t.regex(getFrame(), /Video[^]*● Keep in chat/);
		t.false(getFrame().includes('Photo 40×30'));

		Object.assign(connector, {sendMedia: FakeConnector.prototype.sendMedia});
		await press(ENTER);
		await connector.waitForCall('video');
		// Then the photo comes back, as it was
		await press(ENTER);
		await waitFor('Photo 40×30');
		await waitFor('● View once');
		await press(ENTER);
		await connector.waitForCall('photo');
		t.regex(
			getSent(connector).join(','),
			/^video alice \S+ keep,photo alice \S+ once$/,
		);
	},
);

test.serial(
	'the text of a photo that comes back does not go with the next one',
	async t => {
		const {connector, waitFor, press, getFrame} = await openWith(t, {
			picture: await picture(),
		});
		const {gate, open: refuse} = makeGate();
		connector.sendMedia = async () => {
			await gate;
			throw new Error('Refused');
		};

		await press(PASTE);
		await waitFor('40×30');
		await press(TAB, 'secret', ENTER);
		await waitFor(/secret +Sending/);
		// It fails while another one gets ready, with nothing else written
		let give = () => {};
		const content = {picture: await picture(50)};
		connector.clipboard = new Promise(resolve => {
			give = () => {
				resolve(content);
			};
		});
		await press(PASTE);
		refuse();
		await waitFor('Photo not sent to alice: Refused');
		await waitFor('1 message waiting');
		t.false(getFrame().includes('> secret'));
		give();
		await waitFor('Photo 50×30');

		Object.assign(connector, {sendMedia: FakeConnector.prototype.sendMedia});
		await press(ENTER);
		await connector.waitForCall('photo');
		await press(ENTER);
		await waitFor(/Photo 40×30[^]*● View once[^]*> secret/);
		await press(ENTER);
		await connector.waitForCall('send');
		t.deepEqual(getSent(connector), [
			'photo alice 50x30 keep',
			'photo alice 40x30 once',
			'send alice secret',
		]);
	},
);

test.serial(
	'a dropped file stays apart from a text that fails during the path check',
	async t => {
		const [photo] = await makeFiles(t, {'dropped.png': await picture()});
		const {connector, waitFor, press, getFrame} = await openWith(t, {});
		const {gate, open: refuse} = makeGate();
		connector.sendText = async () => {
			await gate;
			throw new Error('Refused');
		};

		const checking = makeGate();
		const ready = makeGate();
		const {stat} = fs;
		t.teardown(() => {
			fs.stat = stat;
		});
		Object.assign(fs, {
			async stat(file: string, ...options: unknown[]) {
				if (file === photo) {
					checking.open();
					await ready.gate;
				}

				return Reflect.apply(stat, fs, [file, ...options]);
			},
		});

		await press('earlier', ENTER);
		await waitFor(/earlier +Sending/);
		await press(paste(photo!));
		await checking.gate;
		refuse();
		await waitFor('Not sent to alice: Refused');
		t.false(getFrame().includes('> earlier'));
		Object.assign(connector, {sendText: FakeConnector.prototype.sendText});
		// An answer must wait for the file too
		await press(TAB, ':');
		await waitFor('> :');
		await press('reply later', ENTER);
		t.deepEqual(getSent(connector), []);
		ready.open();
		await waitFor('Photo 40×30');
		await waitFor('> :reply later');
		await press(ENTER);
		await connector.waitForCall('reply');
		await press(ENTER);
		await waitFor('> earlier');
		t.deepEqual(getSent(connector), [
			'photo alice 40x30 keep',
			'reply alice later alice:hello from alice',
		]);
	},
);

test.serial('a text tried again never becomes a photo', async t => {
	const [photo] = await makeFiles(t, {'a.png': await picture()});
	const later = photo!.replace('a.png', 'later.png');
	const {connector, waitFor, press} = await openWith(
		t,
		{},
		{sendProblem: new UncertainSendError('The message')},
	);
	await press(`see #${later} there`, ENTER);
	await waitFor('The message may have been sent');
	// Now there is a photo with that name
	await fs.copyFile(photo!, later);
	connector.sendProblem = undefined;
	await press(ENTER);
	await connector.waitForCall('send', 2);
	const text = `send alice see #${later} there`;
	t.deepEqual(getSent(connector), [text, text]);
	t.is(connector.sendingIds[0], connector.sendingIds[1]);
});

test.serial(
	'one that fails while it gets ready does not let the next go first',
	async t => {
		const [broken] = await makeFiles(t, {'broken.png': 'only words'});
		const {connector, waitFor, press, getFrame} = await openWith(t, {});
		const {gate, open: answer} = makeGate();
		const {sendText} = connector;
		connector.sendText = async (...message) => {
			if (message[1] === 'first') await gate;
			return sendText.apply(connector, message);
		};

		await press('first', ENTER);
		await waitFor(/first +Sending/);
		await press(`#${broken!} look`, ENTER);
		await waitFor('Not sent to alice');
		await press('\u0015', 'third', ENTER);
		await waitFor(/third +Sending/);
		await delay(200);
		t.deepEqual(getSent(connector), []);

		// Quitting now would still lose them
		await press(ESCAPE);
		await waitFor('hello from bob');
		await press('q');
		await waitFor('Still sending');
		answer();
		await connector.waitForCall('send', 2);
		t.deepEqual(getSent(connector), ['send alice first', 'send alice third']);
		t.false(getFrame().includes('Sending'));
	},
);

test.serial('a photo can be opened as soon as it is sent', async t => {
	const {connector, waitFor, press} = await openWith(t, {
		picture: await picture(),
	});
	await press(PASTE);
	await waitFor('40×30');
	await press(ENTER);
	await connector.waitForCall('photo');
	await waitFor(/\[\d] Photo/);
	await press(TAB, 'd');
	await waitFor('Just sent: it can be saved in a moment');
	await press(ENTER);
	await waitFor('Sent by you');
	await waitFor(/^(?![^]*open in browser)[^]*Esc close/);
	await press(ESCAPE);
	await waitFor(/^alice /);
});

test.serial('what is uploaded keeps its place while it gets ready', async t => {
	const [photo] = await makeFiles(t, {'big.png': await picture(3000)});
	const {connector, press} = await openWith(t, {});
	await press(`:upload ${photo!}`, ENTER, 'after', ENTER);
	await connector.waitForCall('send');
	t.deepEqual(
		getSent(connector).map(name => name.split(' ')[0]),
		['photo', 'send'],
	);
});
