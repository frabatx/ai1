/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs/promises';
import path from 'node:path';
import test, {type ExecutionContext} from 'ava';
import type {TextOptions} from '../source/chat/connector.js';
import {UncertainSendError} from '../source/chat/send-problem.js';
import type {Message} from '../source/chat/types.js';
import {
	DOWN,
	ENTER,
	ESCAPE,
	FOCUS_IN,
	FOCUS_OUT,
	LEFT,
	RIGHT,
	TAB,
	UP,
	delay,
	expiredViewOnce,
	makeConnector,
	makeGate,
	makeHub,
	makeMessage,
	makeThread,
	open,
	openAlice,
	openApp,
	paste,
	viewOnce,
} from './_fake-chat.js';
import {dataDir} from './_temporary-home.js';

const {ConfigManager} = await import('../source/config.js');

// What the chat screen does with each key, and with what arrives
test.serial(
	'a slow chat never shows up in the one opened after it',
	async t => {
		const connector = makeConnector();
		let answer: (() => void) | undefined;
		connector.delays['alice'] = new Promise(resolve => {
			answer = resolve;
		});
		const {waitFor, press, getFrame} = await open(t, connector);

		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('Loading messages');
		// On a busy computer an Enter that comes together with Esc does nothing
		await press(ESCAPE);
		await waitFor('hello from alice');
		await press(DOWN);
		await waitFor(/> *\* +bob/);
		await press(ENTER);
		await waitFor(/^bob .*\n[^]*hello from bob/);

		answer!();
		await delay(200);
		t.regex(getFrame(), /^bob /);
		t.false(getFrame().includes('hello from alice'));

		// Nor is it marked as read
		await delay(600);
		t.deepEqual(connector.names(), ['seen bob bob:hello from bob']);
	},
);

test.serial('messages are seen only while they are being read', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');

	await press(FOCUS_OUT, ENTER);
	await waitFor('hello from alice');
	await delay(700);
	t.deepEqual(connector.names(), []);

	await press(FOCUS_IN);
	await connector.waitForCall('seen alice alice:hello from alice');
	t.deepEqual(connector.names(), ['seen alice alice:hello from alice']);

	// While the window is behind others
	await press(FOCUS_OUT);
	connector.receive(makeMessage('alice', 'are you there?'));
	await waitFor('are you there?');
	await delay(700);
	t.is(connector.calls.length, 1);

	// Reaching until what was written meanwhile from another device
	connector.receive(makeMessage('alice', 'from my phone', true));
	await press(FOCUS_IN);
	await connector.waitForCall('seen alice alice:from my phone');
	t.deepEqual(connector.names().slice(1), ['seen alice alice:from my phone']);

	// The reports of the terminal are not typed in the message
	t.regex(getFrame(), /> Message/);
});

test.serial('reading a muted chat clears only its unread star', async t => {
	const connector = makeConnector({alice: {muted: true, unread: true}});
	const {waitFor, press} = await open(t, connector);
	await waitFor(/>\*m alice/);
	await press(ENTER);
	await waitFor('(muted)');
	await connector.waitForCall('seen alice');
	await press(ESCAPE);
	await waitFor(/> m alice/);
});

test.serial(
	'new messages elsewhere stay on screen until that chat is opened',
	async t => {
		const connector = makeConnector({carol: {muted: true}});
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor(/^alice /);

		connector.receive(makeMessage('bob', 'one'));
		connector.receive(makeMessage('bob', 'two'));
		connector.receive(makeMessage('bob', 'mine', true));
		connector.receive(makeMessage('carol', 'muted'));
		await waitFor('bob +2');
		await delay(3500);
		t.regex(getFrame(), /^alice .*bob \+2 {3}Live/);

		// Bob is now above Alice, but the selection is still on her
		await press(ESCAPE);
		await waitFor(/>.. alice/);
		await press(UP, ENTER);
		await waitFor(/^bob .*\n[^]*two/);
		t.false(getFrame().includes('+2'));
	},
);

test.serial(
	'a text that cannot be sent goes back to where it was written',
	async t => {
		const connector = makeConnector();
		connector.sendProblem = new Error('no network');
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('hello from alice');

		await press('important', ENTER);
		await waitFor('Not sent to alice: no network');
		t.regex(getFrame(), /> important/);
		t.false(getFrame().includes('Sending'));

		// Also when the chat was left in the meantime
		await press(ENTER, ESCAPE);
		await waitFor(/alice +Draft {2}important/);

		connector.sendProblem = undefined;
		await press(ENTER);
		await waitFor(/hello from alice[^]*> important/);
		await press(ENTER);
		await waitFor(/You +important +\d\d:\d\d/);
		t.regex(getFrame(), /> Message/);

		// Instagram also sends it back
		connector.emit('message', {
			...makeMessage('alice', 'important', true),
			id: 'sent:important',
		});
		await delay(100);
		t.is(getFrame().split('important').length, 2);
	},
);

test.serial('a draft waits in its own chat', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/^alice /);
	await press('to alice', ESCAPE);
	await waitFor(/alice +Draft {2}to alice/);
	await press(DOWN, ENTER);
	await waitFor(/^bob [^]*> Message/);
	await press(ESCAPE);
	await waitFor('hello from carol');
	await press(UP, ENTER);
	await waitFor(/^alice [^]*> to alice/);
});

test.serial(
	'nothing reaches who sent a request before it is accepted',
	async t => {
		const connector = makeConnector();
		const stranger = makeThread('stranger', {isRequest: true});
		connector.threads['requests'] = [stranger];
		connector.messages['stranger'] = [stranger.lastMessage!];
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		await press('3');
		await waitFor('stranger');
		await press(ENTER);
		await waitFor(/^stranger \(request\)/);
		await delay(700);

		await press('hi', ENTER);
		await waitFor('Accept the request first');
		await waitFor('> hi');
		await press('\u007F', '\u007F', ':upload /tmp/a.png', ENTER);
		// Refused, it goes back to where it was written
		await delay(300);
		await waitFor('> :upload /tmp/a.png');
		await waitFor('Accept the request first');
		t.deepEqual(connector.names(), []);

		await press('\u0015', ':accept', ENTER);
		await waitFor(/^stranger {2}/);
		await connector.waitForCall('seen');
		await press('hi', ENTER);
		await delay(100);
		t.deepEqual(connector.names(), [
			'accept stranger',
			'seen stranger stranger:hello from stranger',
			'send stranger hi',
		]);
	},
);

test.serial(
	'view-once media opens only after a yes, if it can be shown',
	async t => {
		const connector = makeConnector();
		connector.threads['primary'] = [
			makeThread('alice', {lastMessage: expiredViewOnce}),
		];
		connector.messages['alice'] = [expiredViewOnce];
		const {waitFor, press} = await open(t, connector);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('[1] View once photo, opening tells alice');
		await connector.waitForCall('seen');
		connector.calls = [];

		// Pressing Enter twice does not open it
		await press(TAB, ENTER);
		await waitFor('alice will be told, and you cannot open it again');
		await press(ENTER);
		await waitFor('Press o to open it');
		t.deepEqual(connector.names(), []);

		// Nor does anything that only looks like a yes
		await press('\u000F', `${ESCAPE}o`, paste('o'));
		await waitFor('alice will be told, and you cannot open it again');
		t.deepEqual(connector.names(), []);
		await press(ESCAPE);
		await waitFor('Esc write');

		await press(ENTER, 'o');
		await waitFor(/This photo cannot be opened: .*alice was not told/s);
		t.deepEqual(connector.names(), ['again alice secret']);

		connector.messages['alice'] = [viewOnce];
		connector.calls = [];
		await press(ENTER, 'o');
		await waitFor('View-once from alice');
		t.deepEqual(connector.names(), [
			'again alice secret',
			'opened alice secret',
		]);
		await press(ESCAPE);
		await waitFor('View once photo, opened');
	},
);

test.serial(
	'view-once media left while it downloads stays to open',
	async t => {
		for (const leaves of ['the question', 'the chat', 'the app']) {
			const connector = makeConnector();
			connector.messages['alice'] = [expiredViewOnce];
			const {gate, open: answer} = makeGate();
			connector.messageDelay = gate;
			// eslint-disable-next-line no-await-in-loop -- one after the other
			const app = await open(t, connector);
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await app.waitFor('hello from alice');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await app.press(ENTER);
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await app.waitFor('View once photo, opening tells alice');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await app.press(TAB, ENTER, 'o');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await app.waitFor('Opening... Esc to leave it.');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await connector.waitForCall('again');

			if (leaves === 'the app') {
				app.leave();
			} else {
				const keys =
					leaves === 'the chat' ? [ESCAPE, ESCAPE, ESCAPE] : [ESCAPE];
				// eslint-disable-next-line no-await-in-loop -- one after the other
				await app.press(...keys);
				// eslint-disable-next-line no-await-in-loop -- one after the other
				await app.waitFor(/^(?![^]*Opening\.{3})/);
			}

			connector.messages['alice'] = [viewOnce];
			answer();
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await delay(300);
			t.false(
				connector.names().some(name => name.startsWith('opened')),
				`leaving ${leaves}`,
			);
			t.false(app.getFrame().includes('View-once from'));
		}
	},
);

test.serial(
	'what a live event does not say is asked for once the chat is there',
	async t => {
		const connector = makeConnector();
		const {gate, open: answer} = makeGate();
		connector.delays['alice'] = gate;
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		// The page on its way was asked for before it
		connector.emit('incomplete', 'alice');
		await delay(1300);
		t.is(connector.messageRequests, 1);
		connector.messages['alice'] = [...connector.messages['alice']!, viewOnce];
		answer();
		await waitFor('View once photo, opening tells alice');
		t.is(connector.messageRequests, 2);
	},
);

test.serial('what a live event does not say is asked for', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Enter send');
	const {messageRequests} = connector;
	connector.messages['alice'] = [...connector.messages['alice']!, viewOnce];
	connector.emit('incomplete', 'alice');
	connector.emit('incomplete', 'alice');
	await waitFor('View once photo, opening tells alice');
	t.is(connector.messageRequests, messageRequests + 1);
});

test.serial(
	'something shared of which only the preview came can be opened',
	async t => {
		const connector = makeConnector();
		const photos = [{ref: 'a.jpg', width: 1080, height: 1920}];
		const shared: Message = {
			...makeMessage('alice', ''),
			itemType: 'share',
			shareKind: 'post',
			post: {
				id: '',
				author: 'dave',
				likeCount: 0,
				commentCount: 0,
				items: [{id: '', kind: 'photo', photos, videos: []}],
			},
		};
		connector.messages['alice'] = [shared];
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('[1] Post');
		await press(TAB, ENTER);
		await waitFor('Shared post by @dave');
		t.false(getFrame().includes('dave ('));
		t.false(getFrame().includes('1970'));
		await press(ESCAPE);
		await waitFor('j/k move');
	},
);

test.serial('messages are answered from the keyboard', async t => {
	const {connector, waitFor, press} = await openAlice(t);

	await press(TAB, UP, 'a', `${ESCAPE}${ENTER}`);
	await waitFor('j/k move');
	t.deepEqual(connector.names(), []);
	await press('a', paste('\r'));
	await delay(100);
	t.deepEqual(connector.names(), []);
	await press(ENTER);
	await waitFor('sent');
	await press('r');
	await waitFor('↪ alice: two');
	await press('indeed', ENTER);
	await waitFor(/You +↪ alice: two/);
	t.deepEqual(connector.names(), [
		'react alice alice:two ❤️',
		'reply alice indeed alice:two',
	]);
});

test.serial(
	'keys that come together work on what they have just chosen',
	async t => {
		const connector = makeConnector();
		connector.messages['bob'] = ['one', 'two', 'three'].map(text =>
			makeMessage('bob', text),
		);
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(`${DOWN}${ENTER}`);
		await waitFor(/^bob [^]*three/);

		await press(TAB, `${UP}${UP}r`);
		await waitFor('↪ bob: one');

		// An Enter stuck to the text does not send it, nor does it end up inside
		await press('hi\r');
		await waitFor('> hi');
		t.false(connector.names().some(name => name.startsWith('reply')));
		await press(ENTER);
		await waitFor(/You +↪ bob: one/);
		t.true(connector.names().includes('reply bob hi bob:one'));

		// Closing the settings goes back to the chat at once
		await press(':settings', ENTER);
		await waitFor('All is well');
		await press(ESCAPE);
		t.regex(getFrame(), /^bob /);
	},
);

test.serial(
	'd saves the photo that is selected when it is pressed',
	async t => {
		const connector = makeConnector();
		connector.messages['alice'] = ['one', 'two', 'three'].map(ref => ({
			...makeMessage('alice', ref),
			itemType: 'media',
			media: {
				id: ref,
				kind: 'photo',
				photos: [{ref, width: 10, height: 10}],
				videos: [],
			},
		}));
		const download = connector.download.bind(connector);
		connector.download = () => download({ref: 'picture'});
		const {waitFor, press, write} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('[3]');
		await press(TAB);
		write(`${UP}d`);
		await waitFor('Saved in');
		const directory = path.join(dataDir, 'downloads');
		t.deepEqual(await fs.readdir(directory), ['media_service_alice_two.jpg']);
	},
);

test.serial('what others have read is told only of what is here', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/^alice [^]*hello from alice/);
	await press('hi', ENTER);
	await connector.waitForCall('send alice hi');
	await delay(100);
	connector.emit('seen', {threadId: 'alice', messageId: 'unknown'});
	await delay(100);
	t.false(getFrame().includes('Seen'));
	connector.emit('seen', {threadId: 'alice', messageId: 'sent:hi'});
	await waitFor(/hi +Seen/);
});

test.serial(
	'older messages come in without moving what is being read',
	async t => {
		const connector = makeConnector();
		const makePage = (name: string) =>
			Array.from({length: 40}, (_, index) =>
				makeMessage('alice', `${name}-${index}`),
			);
		connector.older = makePage('old');
		connector.messages['alice'] = makePage('new');
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('new-39');

		const pageUp = '\u001B[5~';
		await press(pageUp, pageUp);
		await waitFor(/ old-39 [^]* new-0 /);
		await delay(500);
		// Loaded once; the latest message was not on screen long enough to be read
		t.deepEqual(connector.names(), ['older alice']);
		// Same row as before, now with a message above it instead of the day
		const rows = getFrame().split('\n');
		t.regex(rows[1]!, / old-39 /);
		t.regex(rows[2]!, / new-0 /);
		await press(pageUp);
		await waitFor(/ old-30 [^]* old-39 /);

		// A message that arrives does not take away from here
		connector.receive(makeMessage('alice', 'latest'));
		await waitFor('New below');
		t.true(getFrame().includes('old-39'));
	},
);

test.serial(
	'Enter in a search opens only what was found for that text',
	async t => {
		const connector = makeConnector();
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');

		await press('/', 'zed', ENTER);
		t.true(getFrame().includes('Search chats'));
		await waitFor('Nobody found for "zed"');
		await press(ENTER);
		t.true(getFrame().includes('Search chats'));

		connector.found = [connector.threads['primary']![2]!];
		await press('\u0015', 'carol');
		await waitFor('1 found');
		await press(ENTER);
		await waitFor(/^carol [^]*hello from carol/);
	},
);

test.serial('only q leaves the list', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ESCAPE, ESCAPE);
	await waitFor('hello from alice');
	t.deepEqual(connector.names(), []);
	await press('q');
	await delay(200);
	t.deepEqual(connector.names(), ['close']);
});

test.serial(
	'accepting someone found by searching leaves the list there',
	async t => {
		const connector = makeConnector();
		connector.found = [makeThread('stranger', {isRequest: true})];
		connector.messages['stranger'] = [makeMessage('stranger', 'may I?')];
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press('@', 's', 't');
		await waitFor('1 found');
		await press(ENTER);
		await waitFor('may I?');
		const {gate, open: answer} = makeGate();
		connector.listDelay = gate;
		await press(':accept', ENTER);
		await waitFor(/accepted/i);
		connector.threads['primary']!.unshift(makeThread('stranger'));
		await press(ESCAPE);
		await waitFor('hello from alice');
		t.false(getFrame().includes('No chats here'));
		answer();
		await waitFor('hello from bob');
	},
);

test.serial(
	'a text tried again is still the same one, with what it answers',
	async t => {
		const connector = makeConnector();
		const {gate, open: refuse} = makeGate();
		const {sendText} = connector;
		connector.sendText = async (...message) => {
			connector.sendingIds.push(message[2].sendingId);
			await gate;
			throw new UncertainSendError('The message');
		};

		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('Today');
		await press(TAB, 'r');
		await waitFor('↪ alice: hello from alice');
		await press('indeed', ENTER);
		await waitFor(/Sending\n +indeed/);
		// It fails while another chat is open
		await press(ESCAPE, DOWN, ENTER);
		await waitFor(/^bob /);
		refuse();
		await waitFor('The message may have been sent');
		t.false(getFrame().includes('↪'));
		await press(ESCAPE, UP, ENTER);
		await waitFor(/↪ alice: hello from alice[^]*> indeed/);

		connector.sendText = sendText;
		await press(ENTER);
		await connector.waitForCall('reply alice indeed alice:hello from alice');
		const [first, second] = connector.sendingIds;
		t.is(first, second);

		// The same words written once more are another message
		await press('indeed', ENTER);
		await connector.waitForCall('send alice indeed');
		t.is(connector.sendingIds.length, 3);
		t.not(connector.sendingIds[2], second);
	},
);

test.serial(
	'finding someone with a draft keeps what was typed while waiting',
	async t => {
		const connector = makeConnector();
		connector.found = [makeThread('person_alice', {personId: 'alice'})];
		const {gate, open: answer} = makeGate();
		const {openPerson} = connector;
		connector.openPerson = async id => {
			await gate;
			return openPerson.call(connector, id);
		};

		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('Today');
		await press('earlier', ESCAPE, '@', 'a', 'l');
		await waitFor('1 found');
		await press(ENTER);
		await waitFor('Loading messages');
		await press('later');
		await waitFor('> later');
		answer();
		await waitFor('Today');
		t.regex(getFrame(), /> later/);
		await press(ENTER);
		await connector.waitForCall('send alice later');
		await press(ENTER);
		await waitFor('> earlier');
		await press(ENTER);
		await connector.waitForCall('send alice earlier');
	},
);

test.serial('two texts that come back are still two', async t => {
	const connector = makeConnector();
	const {gate, open: refuse} = makeGate();
	const {sendText} = connector;
	const sent: Array<[text: string, replyToId: string | undefined]> = [];
	const ids: string[] = [];
	const note = (text: string, {replyTo, sendingId}: TextOptions) => {
		sent.push([text, replyTo?.id]);
		ids.push(sendingId);
	};

	connector.sendText = async (_threadId, text, options) => {
		note(text, options);
		await gate;
		throw new UncertainSendError('The message');
	};

	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await press(TAB, 'r');
	await waitFor('↪ alice: hello from alice');
	await press('first', ENTER, 'second', ENTER, 'third');
	await waitFor(/second +Sending/);
	refuse();
	await waitFor('2 messages');
	t.false(getFrame().includes('were not sent'));
	t.regex(getFrame(), /> third/);

	connector.sendText = async (threadId, text, options) => {
		note(text, options);
		return sendText.call(connector, threadId, text, options);
	};

	await press(ENTER);
	await connector.waitForCall('send alice third');
	await press(ENTER);
	await waitFor(/1 message waiting[^]*↪ alice: hello[^]*> first/);
	t.regex(getFrame(), /Text may have been sent: check the chat/);
	await press(ENTER);
	await connector.waitForCall('reply alice first');
	await press(ENTER);
	// The only answer is the one in the chat
	await waitFor('> second');
	t.regex(getFrame(), /Text may have been sent: check the chat/);
	t.regex(getFrame(), /^(?![^]*not sent)(?![^]*↪ alice: hello[^]*↪)/);
	await press(ENTER);
	await connector.waitForCall('send alice second');
	t.deepEqual(sent, [
		['first', 'alice:hello from alice'],
		['second', undefined],
		['third', undefined],
		['first', 'alice:hello from alice'],
		['second', undefined],
	]);
	t.deepEqual(ids.slice(3), ids.slice(0, 2));
});

test.serial('the same words written again are another message', async t => {
	const connector = makeConnector();
	connector.sendProblem = new UncertainSendError('The message');
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await press('yes', ENTER);
	await waitFor('The message may have been sent');
	connector.sendProblem = undefined;
	// It is there: what was given back is not needed
	await press('\u0015', ESCAPE, ENTER);
	await waitFor(/^alice [^]*> Message/);
	await press('yes', ENTER);
	await connector.waitForCall('send alice yes', 2);
	t.not(connector.sendingIds[0], connector.sendingIds[1]);

	// Also when what it answers is another message
	connector.sendProblem = new UncertainSendError('The message');
	await press('no', ENTER);
	await waitFor(/> no$/m);
	connector.sendProblem = undefined;
	await press(TAB, 'k', 'r');
	await waitFor('↪');
	await press(ENTER);
	await connector.waitForCall('reply alice no');
	t.is(new Set(connector.sendingIds).size, 4);
});

test.serial(
	'a command that fails late leaves what is being written',
	async t => {
		const connector = makeConnector();
		const {gate, open: refuse} = makeGate();
		connector.sendReaction = async () => {
			await gate;
			throw new Error('Refused');
		};

		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('Today');
		await press(TAB, ':');
		await waitFor('> :');
		await press('react 👍', ENTER, 'meanwhile');
		refuse();
		await waitFor('Error in command :react: Refused');
		t.regex(getFrame(), /1 message waiting[^]*> meanwhile/);
		await press(ENTER, ENTER);
		await waitFor('> :react 👍');
	},
);

test.serial('an answer without a text is forgotten with its chat', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await press(TAB, 'r');
	await waitFor('↪ alice');
	await press(ESCAPE);
	await waitFor(/^(?![^]*↪)/);

	await press(TAB, 'r', 'not yet');
	await waitFor('> not yet');
	// Leaving for the list takes one Esc for the answer, one for the chat
	await press(ESCAPE, ESCAPE);
	await waitFor('hello from bob');
	await press(ENTER);
	await waitFor('> not yet');
	t.false(getFrame().includes('↪'));
});

test.serial('a question about something that is over goes away', async t => {
	const connector = makeConnector();
	connector.threads['primary'] = [makeThread('alice', {lastMessage: viewOnce})];
	connector.messages['alice'] = [viewOnce];
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor('View once photo, opening tells alice');
	await connector.waitForCall('seen');
	connector.calls = [];
	const opened: Message = {...viewOnce, openCount: 1, isOver: true};

	// Opened on the phone while the question is there
	await press(TAB, ENTER);
	await waitFor('alice will be told');
	connector.emit('change', opened);
	await waitFor('Already opened.');
	t.false(getFrame().includes('alice will be told'));
	// An old piece of news does not make it new again
	connector.emit('change', viewOnce);
	await delay(100);
	await press(ENTER);
	await delay(100);
	t.false(getFrame().includes('alice will be told'));
	t.deepEqual(connector.names(), []);
});

test.serial(
	'nobody is told of something opened elsewhere while it gets ready',
	async t => {
		for (const isTakenBack of [false, true]) {
			const connector = makeConnector();
			connector.messages['alice'] = [expiredViewOnce];
			const {gate, open: answer} = makeGate();
			connector.messageDelay = gate;
			// eslint-disable-next-line no-await-in-loop -- one after the other
			const {waitFor, press} = await open(t, connector);
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await waitFor('hello from alice');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await press(ENTER);
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await waitFor('View once photo, opening tells alice');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await press(TAB, ENTER, 'o');
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await waitFor('Opening... Esc to leave it.');
			if (isTakenBack) {
				const {id} = viewOnce;
				connector.emit('removal', {threadId: 'alice', messageIds: [id]});
			} else {
				connector.emit('change', {...viewOnce, openCount: 1, isOver: true});
			}

			connector.messages['alice'] = [viewOnce];
			answer();
			// eslint-disable-next-line no-await-in-loop -- one after the other
			await waitFor(isTakenBack ? 'It was taken back.' : 'Already opened.');
			t.false(connector.names().some(name => name.startsWith('opened')));
		}
	},
);

test.serial(
	'a message taken back while a reaction is chosen leaves the keys working',
	async t => {
		const connector = makeConnector();
		connector.messages['alice'] = ['one', 'two'].map(text =>
			makeMessage('alice', text),
		);
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('two');
		await press(TAB, 'a');
		await waitFor('❤️');
		connector.emit('removal', {threadId: 'alice', messageIds: ['alice:two']});
		await waitFor(/^(?![^]*two)/);
		// The picker does not come back for the next one
		await press('k');
		t.false(getFrame().includes('❤️'));
		await press('i', 'still here');
		await waitFor('> still here');
	},
);

test.serial(
	'of two messages of the same moment only the one that was read is seen',
	async t => {
		const connector = makeConnector();
		const timestamp = new Date();
		const [first, second] = ['ten', 'eleven'].map(text => ({
			...makeMessage('alice', text, true),
			timestamp,
		}));
		connector.messages['alice'] = [first!, second!];
		connector.threads['primary'] = [
			makeThread('alice', {
				seenAt: timestamp,
				seenId: first!.id,
				unread: false,
			}),
		];
		const {waitFor, press} = await open(t, connector);
		await waitFor('alice');
		await press(ENTER);
		await waitFor(/ten +Seen[^]*eleven/);
		connector.emit('seen', {threadId: 'alice', messageId: second!.id});
		await waitFor(/eleven +Seen/);

		// Of one that is not here nobody knows which of the two came after it
		const thread = {seenAt: timestamp, seenId: 'not here'};
		connector.emit('thread', makeThread('alice', {...thread, unread: false}));
		await waitFor(/^(?![^]*Seen)[^]*eleven/);
	},
);

test.serial('a view-once photo seen elsewhere is over for good', async t => {
	const connector = makeConnector();
	connector.messages['alice'] = [viewOnce];
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('View once photo, opening tells alice');
	const over = {...viewOnce, media: undefined, isOver: true} as const;
	connector.emit('change', {...over, openCount: 1});
	await waitFor('View once photo, opened');
	// It comes live a second time, as it was
	connector.emit('message', viewOnce);
	await delay(200);
	await press(':view ', ENTER);
	await waitFor('Nothing to open in this conversation');

	// The other way round: it is over while the question is there
	const other = {...viewOnce, id: 'other'};
	connector.receive(other);
	await waitFor('View once photo, opening tells alice');
	await press(TAB, ENTER);
	await waitFor('alice will be told');
	connector.emit('message', {...over, id: 'other', openCount: 1});
	await waitFor(/^(?![^]*opening tells)/);
	await press('o');
	await delay(200);
	t.false(connector.names().some(name => name.startsWith('opened')));
});

test.serial('a reaction takes one row, whatever is in it', async t => {
	const connector = makeConnector();
	const [message] = connector.messages['alice']!;
	const reactions = [{emoji: '🟢\nmore', senderId: 'alice'}];
	connector.messages['alice'] = [{...message!, reactions}];
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/hello from alice +🟢 more/);
});

test.serial('opening a chat already asks for what was missing', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await press(ESCAPE);
	await waitFor('hello from bob');

	const {gate, open: answer} = makeGate();
	connector.delays['alice'] = gate;
	connector.messageRequests = 0;
	connector.messages['alice']!.push(makeMessage('alice', 'later'));
	connector.emit('incomplete', 'alice');
	await press(ENTER);
	await waitFor('Today');
	await delay(6000);
	answer();
	await waitFor('later');
	t.is(connector.messageRequests, 1);
});

test.serial('what is missing is asked for once at a time', async t => {
	t.timeout(30_000);
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	const {gate, open: answer} = makeGate();
	connector.delays['alice'] = gate;
	connector.messageRequests = 0;
	connector.emit('incomplete', 'alice');
	await delay(6500);
	t.is(connector.messageRequests, 1);
	answer();
});

test.serial(
	'choose a person by full name, leave the draft and send after editing before the tag',
	async t => {
		const connector = makeConnector();
		const chats = connector.threads['primary']!;
		chats[0] = {
			...chats[0]!,
			isGroup: true,
			users: [
				{id: '1', username: 'sun', fullName: 'Alice Example'},
				{id: '2', username: 'moon', fullName: 'Alison Example'},
			],
		};
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('Today');
		await press('@ali');
		await waitFor('@moon · Alison Example');
		await waitFor('Tab/Enter mention');
		await press(DOWN, TAB, 'hello', ESCAPE);
		await waitFor('Draft');
		await press(ENTER);
		await waitFor('Today');
		await waitFor('@moon hello');
		await press('\u0001', '👋 ', ENTER);
		await connector.waitForCall('send alice 👋 @moon hello');
		t.deepEqual(connector.textOptions[0]?.mentions, [
			{userId: '2', offset: 3, length: 5},
		]);
	},
);

test.serial(
	'Enter completes a tag without sending, then a refusal keeps the same tag',
	async t => {
		const {connector, press, waitFor} = await openAlice(t);
		connector.sendProblem = new Error('Try later');
		await press('Hi @a');
		await waitFor('> @alice');
		await press(ENTER);
		t.is(connector.textOptions.length, 0);
		await press(ENTER);
		await waitFor('Try later');
		connector.sendProblem = undefined;
		await press(ENTER);
		await connector.waitForCall('send alice Hi @alice', 2);
		await waitFor('Hi @alice');
		t.deepEqual(
			connector.textOptions.map(({mentions}) => mentions),
			[
				[{userId: 'alice', offset: 3, length: 6}],
				[{userId: 'alice', offset: 3, length: 6}],
			],
		);
	},
);

test.serial(
	'pasting a handle or typing an email never tags a person',
	async t => {
		const {connector, press, waitFor} = await openAlice(t);
		await press('me@alice ', paste('@alice'));
		await waitFor('> me@alice @alice');
		await press(ENTER);
		await connector.waitForCall('send alice me@alice @alice');
		t.is(connector.textOptions[0]?.mentions, undefined);
	},
);

test.serial(
	'removing the space after a tag keeps one selection and Enter sends it',
	async t => {
		const {connector, press, waitFor} = await openAlice(t);
		await press('@al');
		await waitFor('> @alice');
		await press(TAB, '\u007F', ENTER);
		await connector.waitForCall('send alice @alice');
		t.deepEqual(connector.textOptions[0]?.mentions, [
			{userId: 'alice', offset: 0, length: 6},
		]);
	},
);

test.serial(
	'the reply command moves a selected tag into the answer',
	async t => {
		const {connector, press, waitFor} = await openAlice(t);
		await press(TAB, ':');
		await waitFor('> :');
		await press('reply hi @al');
		await waitFor('> @alice');
		await press(TAB, ENTER);
		await connector.waitForCall('reply alice hi @alice');
		t.deepEqual(connector.textOptions[0]?.mentions, [
			{userId: 'alice', offset: 3, length: 6},
		]);
	},
);

test.serial(
	'an outgoing message can start with an emoji and keeps it when reopened',
	async t => {
		const {press, waitFor, connector} = await openAlice(t);
		await press(':heart: hi :smile: 🚀', ENTER);
		await connector.waitForCall('send alice ❤️ hi 😄 🚀');
		await waitFor(/You +❤️ hi 😄 🚀 +\d\d:\d\d/);
		await press(ESCAPE);
		await waitFor(/alice +You +❤️ hi 😄 🚀/);
		await press(ENTER);
		await waitFor(/You +❤️ hi 😄 🚀 +\d\d:\d\d/);
		t.is(connector.textOptions.length, 1);
	},
);

test.serial(
	'emoji completion inserts without sending, preserves mentions and the text after the cursor',
	async t => {
		const {press, waitFor, connector} = await openAlice(t);
		await press(' @al', TAB, '\u0001', ':smi');
		await waitFor('Tab/Enter emoji');
		await press(ENTER);
		await waitFor('> 😄 @alice');
		t.is(connector.textOptions.length, 0);
		await press('!', ENTER);
		await connector.waitForCall('send alice 😄! @alice');
		t.deepEqual(connector.textOptions[0]?.mentions, [
			{userId: 'alice', offset: 4, length: 6},
		]);
	},
);

test.serial(
	'choose the next emoji, dismiss suggestions and leave pasted text intact',
	async t => {
		const {press, waitFor, connector} = await openAlice(t);
		await press('hi :roc');
		await waitFor(':rocket:');
		await press(DOWN, TAB, ' :sm', ESCAPE, paste(' :smi'), ENTER);
		await connector.waitForCall('send alice hi 🚀 :sm :smi');
		t.is(connector.textOptions.length, 1);
	},
);

test.serial('names on screen still send and copy real Unicode', async t => {
	const settings = ConfigManager.getInstance();
	await settings.set('chat.emoji', 'names');
	t.teardown(async () => settings.set('chat.emoji', undefined));
	const connector = makeConnector();
	let copied = '';
	const {press, waitFor, getFrame} = await openApp(t, makeHub(connector), {
		async writeClipboard(text) {
			copied = text;
		},
	});
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	await press(':hea');
	await waitFor('> :heart:');
	t.false(getFrame().includes('❤️'));
	await press(TAB, ENTER);
	await connector.waitForCall('send alice ❤️');
	await waitFor(/You +:heart: +\d\d:\d\d/);
	t.false(getFrame().includes('❤️'));
	await press(TAB, 'y');
	await waitFor('Copied 1 line');
	t.is(copied, '❤️');
});

test.serial(
	'h shows a scrollable shortcut table and restores the list, draft and selection',
	async t => {
		const connector = makeConnector();
		const {press, waitFor, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press('j', 'h');
		await waitFor('Keyboard shortcuts');
		await waitFor(/Key +Action/);
		await waitFor(/> selected +\* unread +m muted/);
		await press(TAB);
		await waitFor('Insert a suggestion');
		await press(TAB, TAB);
		await waitFor('Visual selection');
		await waitFor(':help');
		await press('G');
		await waitFor('saved immediately');
		await press('g');
		await waitFor('Chat list');
		await press(ESCAPE);
		await waitFor(/>\* +bob/);
		await press(ENTER);
		await waitFor('Today');
		await press('hello', TAB, 'v', 'h');
		await waitFor('Keyboard shortcuts');
		await press('q');
		await waitFor('VISUAL 1');
		await press(ESCAPE, 'i');
		await waitFor('> hello');
		t.false(getFrame().includes('Keyboard shortcuts'));
		t.is(connector.textOptions.length, 0);
	},
);

test.serial(
	':help opens quietly from a request, h remains ordinary text in the composer',
	async t => {
		const connector = makeConnector();
		const list = connector.threads['primary']!;
		list[0] = {...list[0]!, isRequest: true};
		const {press, waitFor} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor(':accept to reply');
		await press(':help', ENTER);
		await waitFor('Keyboard shortcuts');
		await press('h');
		await waitFor('Today');
		await press('hello');
		await waitFor('> hello');
		t.is(connector.textOptions.length, 0);
	},
);

test.serial(
	'typing is temporary, does not mark the chat read, and clears on a message or disconnect',
	async t => {
		const connector = makeConnector();
		const {press, waitFor, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		connector.setTyping('alice', true);
		await waitFor(/alice +typing\.{3}/);
		t.false(connector.names().some(name => name.startsWith('seen')));
		await press(ENTER);
		await waitFor('Today');
		await waitFor(/alice +typing\.{3}/);
		await press('draft');
		connector.receive(makeMessage('alice', 'delivered'));
		await waitFor('delivered');
		t.false(getFrame().includes('typing...'));
		connector.setTyping('alice', true);
		await waitFor(/alice +typing\.{3}/);
		connector.setStatus('disconnected');
		await waitFor(/^(?![^]*typing\.{3})/);
		t.true(getFrame().includes('> draft'));
	},
);

test.serial(
	'group typing tracks each person separately and expires without a stop',
	async t => {
		const connector = makeConnector();
		const list = connector.threads['primary']!;
		list[0] = {...list[0]!, isGroup: true};
		const {waitFor} = await open(t, connector);
		await waitFor('hello from alice');
		connector.setTyping('alice', true, 'one', 'First');
		await waitFor('First is typing...');
		connector.setTyping('alice', true, 'two', 'Second');
		await waitFor('2 people are typing...');
		connector.setTyping('alice', false, 'one');
		await waitFor('Second is typing...');
		await waitFor(/^(?![^]*typing\.{3})/);
		t.is(connector.messageRequests, 0);
	},
);

const CLEAR = '\u0003';

async function openForTyping(
	t: ExecutionContext,
	connector: ReturnType<typeof makeConnector>,
) {
	const app = await open(t, connector);
	await app.waitFor('hello from alice');
	await app.press(ENTER);
	await app.waitFor('Enter send');
	return app;
}

function withTyping() {
	const connector = makeConnector();
	const updates: string[] = [];
	connector.updateTyping = async (id, action) => {
		updates.push(`${action} ${id}`);
		return true;
	};

	return {connector, updates};
}

test.serial(
	'a long chat title leaves room for both typing indicators',
	async t => {
		const {connector} = withTyping();
		connector.threads['primary'] = [
			makeThread('alice', {title: 'A very long title '.repeat(10)}),
		];
		const {waitFor, press} = await openForTyping(t, connector);
		connector.setTyping('alice', true);
		await press('hi');
		await waitFor(/^A very.*typing\.{3}.*You are typing\.{3}.*Live/);
	},
);

test.serial(
	'a command, a restored draft and a focus change never start typing',
	async t => {
		const {connector, updates} = withTyping();
		const {waitFor, press} = await openForTyping(t, connector);
		await press(':', 'check', CLEAR, '/s', 'ettings', CLEAR, ' ');
		t.deepEqual(updates, ['subscribe alice']);
		await press('hi');
		await waitFor('You are typing...');
		await press(FOCUS_OUT);
		await waitFor(/^(?![^]*You are typing)/);
		await press(FOCUS_IN, ESCAPE);
		await waitFor('Draft');
		await press(ENTER);
		await waitFor('Enter send');
		t.deepEqual(updates, [
			'subscribe alice',
			'start alice',
			'stop alice',
			'subscribe alice',
		]);
		await press('!', TAB);
		await waitFor('reply');
		t.deepEqual(updates.slice(-2), ['start alice', 'stop alice']);
	},
);

test.serial(
	'a typing hint ends on idle, deletion and leaving the chat',
	async t => {
		const {connector, updates} = withTyping();
		const {waitFor, press} = await openForTyping(t, connector);
		await press('hello');
		await waitFor('You are typing...');
		await waitFor(/^(?![^]*You are typing)/);
		t.deepEqual(updates, ['subscribe alice', 'start alice', 'stop alice']);
		await press('!', CLEAR, ':reply hi', ESCAPE);
		t.deepEqual(updates.slice(3), [
			'start alice',
			'stop alice',
			'start alice',
			'stop alice',
		]);
	},
);

test.serial(
	'only the open chat resubscribes after a reconnect, without replaying a draft',
	async t => {
		const {connector, updates} = withTyping();
		const {waitFor, press} = await openForTyping(t, connector);
		await press('first');
		await waitFor('You are typing...');
		connector.setStatus('disconnected');
		await waitFor('Offline');
		await press(' offline');
		connector.setStatus('connected');
		await waitFor('Live');
		t.deepEqual(updates, ['subscribe alice', 'start alice', 'subscribe alice']);
		await press('!', ESCAPE, DOWN, ENTER);
		await waitFor('hello from bob');
		t.deepEqual(updates.slice(-3), [
			'start alice',
			'stop alice',
			'subscribe bob',
		]);
	},
);

test.serial(
	'a late start cannot light up another chat, even if its own typing fails',
	async t => {
		const {connector, updates} = withTyping();
		const {gate, open: release} = makeGate();
		connector.updateTyping = async (id, action) => {
			updates.push(`${action} ${id}`);
			if (id === 'bob') throw new Error('Offline');
			if (action === 'start') await gate;
			return true;
		};

		const {waitFor, press, getFrame} = await openForTyping(t, connector);
		await press('first', ESCAPE, DOWN, ENTER);
		await waitFor('hello from bob');
		release();
		await press('hello', ENTER);
		await connector.waitForCall('send bob hello');
		t.false(getFrame().includes('You are typing...'));
		t.false(getFrame().includes('Offline'));
		t.deepEqual(updates, [
			'subscribe alice',
			'start alice',
			'stop alice',
			'subscribe bob',
			'start bob',
			'stop bob',
		]);
	},
);

test.serial(
	'typing is never shared in an unaccepted request or a read-only chat',
	async t => {
		const {connector, updates} = withTyping();
		connector.threads['primary'] = [
			makeThread('alice', {isRequest: true}),
			makeThread('bob', {isReadOnly: true}),
		];
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor(/^alice /);
		await press('hello', ESCAPE, DOWN, ENTER);
		await waitFor(/^bob /);
		await press('hello', ESCAPE);
		t.deepEqual(updates, ['subscribe bob']);
	},
);

test.serial(
	'emoticons preview immediately and send the same symbols',
	async t => {
		const {press, waitFor, connector} = await openAlice(t);
		await press('hello ', '<', '3');
		await waitFor('> hello ❤️');
		await press('0');
		await waitFor('> hello <30');
		await press('\u007F', ' and :-)', ENTER);
		await connector.waitForCall('send alice hello ❤️ and 🙂');
		await waitFor(/You +hello ❤️ and 🙂 +\d\d:\d\d/);
		await press(':', ')', ' hi', ESCAPE);
		await waitFor('Draft  🙂 hi');
		await press(ENTER);
		await waitFor('> 🙂 hi');
		await press(ENTER);
		await connector.waitForCall('send alice 🙂 hi');
		t.is(connector.textOptions.length, 2);
	},
);

test.serial(
	'emoticons in older messages render in the list and chat but copy as originally written',
	async t => {
		const connector = makeConnector();
		const old = makeMessage('alice', 'hello <3 everyone');
		connector.messages['alice'] = [old];
		connector.threads['primary']![0] = makeThread('alice', {lastMessage: old});
		let copied = '';
		const {press, waitFor} = await openApp(t, makeHub(connector), {
			async writeClipboard(text) {
				copied = text;
			},
		});
		await waitFor('hello ❤️ everyone');
		await press(ENTER);
		await waitFor('Today');
		await waitFor('hello ❤️ everyone');
		await press(TAB, 'v');
		await waitFor('VISUAL 1');
		await waitFor('hello ❤️ everyone');
		await press('y');
		await waitFor('Copied 1 line');
		t.is(copied, 'hello <3 everyone');
		t.is(connector.textOptions.length, 0);
	},
);

test.serial(
	'emoticons edit as one symbol and keep the tag in a reply',
	async t => {
		const {press, waitFor, connector} = await openAlice(t);
		await press('hi </3', '\u007F', ':-) @al', TAB);
		await waitFor('> hi 🙂 @alice');
		await press(TAB, 'r');
		await waitFor('> hi 🙂 @alice');
		await press(ENTER);
		await connector.waitForCall('reply alice hi 🙂 @alice');
		t.deepEqual(connector.textOptions[0]?.mentions, [
			{userId: 'alice', offset: 6, length: 6},
		]);
	},
);

test.serial(
	'emoticons keep the cursor at the right position and never trigger emoji search',
	async t => {
		const {press, waitFor, connector} = await openAlice(t);
		await press(':-D');
		await waitFor('> 😄');
		await press(ENTER);
		await connector.waitForCall('send alice 😄');
		await press('hi </3', LEFT, 'there ', RIGHT, '!');
		await waitFor('> hi there 💔!');
		await press(ENTER);
		await connector.waitForCall('send alice hi there 💔!');
	},
);

test.serial(
	'chat alerts follow withdrawals, reads on the phone and mutes',
	async t => {
		const {connector, waitFor} = await openAlice(t);
		const first = makeMessage('bob', 'first');
		const second = makeMessage('bob', 'second');
		connector.receive(first);
		connector.receive(second);
		await waitFor('bob +2');
		connector.retract(first);
		await waitFor('bob +1');
		connector.emit(
			'thread',
			makeThread('bob', {lastMessage: second, unread: false}),
		);
		await waitFor(/^(?![^]*bob \+1)/);
		const third = makeMessage('bob', 'third');
		connector.receive(third);
		await waitFor('bob +1');
		connector.emit(
			'thread',
			makeThread('bob', {lastMessage: third, muted: true}),
		);
		await waitFor(/^(?![^]*bob \+1)/);
	},
);

test.serial(
	'chat alerts never present a group author as a private chat',
	async t => {
		const {connector, waitFor, getFrame} = await openAlice(t);
		connector.receive({
			...makeMessage('new', 'hello'),
			username: 'bob',
			threadInfo: {isGroup: true, title: 'Hiking', muted: false},
		});
		await waitFor('Group · Hiking +1');
		t.false(getFrame().includes('@bob'));
		connector.receive({...makeMessage('elsewhere', 'hello'), username: 'bob'});
		await waitFor('New chat +1');
		t.false(getFrame().includes('@bob'));
		connector.emit(
			'thread',
			makeThread('elsewhere', {isGroup: true, title: 'Walking'}),
		);
		await waitFor('Group · Walking +1');
	},
);

test.serial(
	'chat alerts skip service events without hiding real messages',
	async t => {
		const {connector, waitFor, getFrame} = await openAlice(t);
		connector.receive({...makeMessage('bob', 'joined'), isService: true});
		connector.receive({
			...makeMessage('new', 'muted'),
			threadInfo: {isGroup: true, title: 'Muted', muted: true},
		});
		connector.receive(makeMessage('bob', 'hello'));
		await waitFor('bob +1');
		t.false(getFrame().includes('more'));
	},
);
