/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {whatsapp} from '../source/connectors/whatsapp/settings.js';
import {
	DOWN,
	ENTER,
	ESCAPE,
	FOCUS_IN,
	FOCUS_OUT,
	TAB,
	delay,
	makeConnector,
	makeGate,
	makeLike,
	makeMessage,
	makeNetworkError,
	makeThread,
	open,
	paste,
} from './_fake-chat.js';

// Which chats are among those to read, and how they stop being there
test.serial(
	'a chat left to read by a like is read once it is opened',
	async t => {
		const connector = makeConnector();
		const messages = [
			makeMessage('alice', 'see you'),
			makeMessage('alice', 'great', true),
		];
		const like = makeLike('alice');
		connector.messages['alice'] = messages;
		connector.activities['alice'] = like;
		connector.threads['primary'] = [makeThread('alice', {lastMessage: like})];
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor(/>\* +alice +Liked a message/);

		await press(ENTER);
		await waitFor('great');
		await connector.waitForCall('seen alice alice:like');
		t.false(getFrame().includes('Liked a message'));
		t.deepEqual(connector.names(), ['seen alice alice:like']);

		await press(ESCAPE);
		await waitFor(/> {3}alice/);
		// Instagram may take a while to know
		await press('r');
		await waitFor('Up to date');
		t.regex(getFrame(), /> {3}alice/);

		// Nor is it told twice
		await press(ENTER);
		await waitFor('great');
		await delay(700);
		t.is(connector.names().filter(name => name.startsWith('seen')).length, 1);
	},
);

test.serial(
	'the list knows of a like that does not come with the messages',
	async t => {
		const connector = makeConnector();
		connector.messages['alice'] = [makeMessage('alice', 'great', true)];
		connector.threads['primary'] = [
			makeThread('alice', {lastMessage: makeLike('alice')}),
		];
		const {waitFor, press} = await open(t, connector);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('great');
		await connector.waitForCall('seen alice alice:like');
		t.deepEqual(connector.names(), ['seen alice alice:like']);
	},
);

test.serial(
	'likes that arrive now are read with their chat, without noise',
	async t => {
		const connector = makeConnector();
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor('hello from alice');
		await connector.waitForCall('seen');
		connector.calls = [];

		connector.emit('activity', makeLike('alice'));
		await connector.waitForCall('seen alice alice:like');
		t.deepEqual(connector.names(), ['seen alice alice:like']);

		connector.emit('activity', makeLike('bob'));
		await delay(100);
		t.false(getFrame().includes('bob'));
		await press(ESCAPE);
		await waitFor(/\* +bob +Liked a message/);
		await waitFor(/> {3}alice +Liked a message/);
		t.is(connector.calls.length, 1);
	},
);

test.serial(
	'a chat still to read without anything new is marked with its last message',
	async t => {
		const connector = makeConnector();
		const received = makeMessage('alice', 'see you');
		const written = makeMessage('alice', 'great', true);
		connector.messages['alice'] = [received, written];
		connector.threads['primary'] = [
			makeThread('alice', {lastMessage: written}),
		];
		const {waitFor, press} = await open(t, connector);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('great');
		await connector.waitForCall('seen');
		await press(ESCAPE, 'r');
		await waitFor('Up to date');
		await waitFor(/> {3}alice/);
		await press(ENTER);
		await waitFor('great');
		await delay(700);
		t.deepEqual(
			connector.names().filter(name => name.startsWith('seen')),
			['seen alice alice:great'],
		);
	},
);

test.serial('u marks a chat as read, and back', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor(/>\* +alice/);
	await press('u');
	await waitFor('Marked as read: alice can see it');
	t.regex(getFrame(), /> {3}alice/);
	await press('u');
	await waitFor('Marked as unread: alice');
	t.regex(getFrame(), />\* +alice/);

	// Together with the arrow
	await press(`${DOWN}`, 'u');
	await waitFor('Marked as read: bob can see it');
	t.deepEqual(connector.names(), [
		'seen alice alice:hello from alice',
		'unread alice',
		'seen bob bob:hello from bob',
	]);

	// It stays to read until it is opened again
	await press('r');
	await waitFor('Up to date');
	await press('k');
	t.regex(getFrame(), />\* +alice/);
	connector.calls = [];
	await press(ENTER);
	await waitFor(/^alice /);
	await connector.waitForCall('seen alice alice:hello from alice');
	t.deepEqual(connector.names(), ['seen alice alice:hello from alice']);

	connector.problem = makeNetworkError();
	await press(ESCAPE, 'u');
	await waitFor('Not marked: No connection');
	t.regex(getFrame(), /> {3}alice/);
});

test.serial('u tells nothing to who sent a request', async t => {
	const connector = makeConnector();
	connector.threads['requests'] = [makeThread('stranger', {isRequest: true})];
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press('3');
	await waitFor('stranger');
	await press('u');
	await waitFor('Accept the request first');
	t.deepEqual(connector.names(), []);
});

test.serial('what the chat does not show stays to read', async t => {
	const connector = makeConnector();
	connector.messages['alice'] = [makeMessage('alice', 'see you')];
	// The answer to a story, for example, that only the list knows
	const answer = {...makeLike('alice', 'answer'), isHidden: false};
	connector.threads['primary'] = [makeThread('alice', {lastMessage: answer})];
	const {waitFor, press} = await open(t, connector);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor('see you');
	// Not even through a like that comes after it
	connector.emit('activity', makeLike('alice'));
	await delay(700);
	t.deepEqual(connector.names(), []);
	await press(ESCAPE);
	await waitFor(/>\* +alice/);
});

test.serial('a chat with nothing but a like is read too', async t => {
	const connector = makeConnector();
	connector.messages['alice'] = [];
	connector.activities['alice'] = makeLike('alice');
	connector.threads['primary'] = [
		makeThread('alice', {lastMessage: makeLike('alice', 'older')}),
	];
	connector.activities['alice'] = makeLike('alice');
	const {waitFor, press} = await open(t, connector);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor('No messages here yet');
	await connector.waitForCall('seen alice alice:like');
	t.deepEqual(connector.names(), ['seen alice alice:like']);
	await press(ESCAPE);
	await waitFor(/> {3}alice/);
});

test.serial(
	'a receipt that comes late leaves what arrived meanwhile to read',
	async t => {
		const connector = makeConnector();
		connector.threads['general'] = [makeThread('dave')];
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');

		const {gate, open: answer} = makeGate();
		connector.seenDelay = gate;
		await press(ENTER);
		await waitFor(/^alice /);
		await connector.waitForCall('seen alice alice:hello from alice');
		t.deepEqual(connector.names(), ['seen alice alice:hello from alice']);

		// The chat is left, and so is its folder
		await press(ESCAPE);
		connector.receive(makeMessage('alice', 'one more thing'));
		await waitFor(/\* +alice +one more thing/);
		await press(TAB);
		await waitFor('dave');
		answer();
		await delay(100);
		await press('1');
		await waitFor(/\* +alice +one more thing/);

		// Without anything new, the asterisk goes away also from there
		const second = makeGate();
		connector.seenDelay = second.gate;
		await press('u', TAB);
		await waitFor('dave');
		second.open();
		await delay(100);
		await press('1');
		await waitFor(/ {3}alice +one more thing/);
		t.regex(getFrame(), /\* +bob/);
	},
);

test.serial(
	'a list asked before something changed does not undo it',
	async t => {
		const connector = makeConnector();
		const [alice, bob, carol] = connector.threads['primary']!;
		connector.threads['primary'] = [
			{...alice!, unread: false},
			{...bob!, unread: false},
			carol!,
		];
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor(/> {3}alice/);

		const {gate, open: answer} = makeGate();
		connector.listDelay = gate;
		await press('r', 'u');
		await waitFor('Marked as unread: alice');
		const news = makeMessage('bob', 'just now');
		connector.receive(news);
		await waitFor(/\* +bob +just now/);
		answer();
		await waitFor('Up to date');
		t.regex(getFrame(), /\* +bob +just now/);
		t.regex(getFrame(), />\* +alice/);

		// The next one knows
		connector.listDelay = undefined;
		connector.threads['primary'] = [
			alice!,
			{...bob!, lastMessage: news, lastActivity: news.timestamp},
			carol!,
		].map(thread => ({...thread, unread: false}));
		await delay(50);
		await press('r');
		await waitFor(/ {3}bob +just now/);
		// About what was marked here a moment ago it could still be behind
		t.regex(getFrame(), />\* +alice/);
	},
);

test.serial(
	'a like that comes twice, or is taken back, is no news',
	async t => {
		const connector = makeConnector();
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor('hello from alice');
		const like = makeLike('alice');
		await press(ENTER);
		await waitFor(/^alice /);
		connector.emit('activity', like);
		await connector.waitForCall('seen');
		connector.calls = [];

		await press(ESCAPE);
		connector.emit('activity', like);
		connector.emit('message', makeMessage('bob', 'hi', true));
		await waitFor(/bob +You {2}hi/);
		await waitFor(/> {3}alice +Liked a message/);

		// It is gone, and nobody is told anything
		await press(ENTER);
		await waitFor('hello from alice');
		connector.setStatus('error');
		await delay(100);
		connector.setStatus('connected');
		await delay(800);
		t.deepEqual(connector.names(), []);
		t.true(getFrame().includes('hello from alice'));
	},
);

test.serial(
	'a like that came while the connection was down is read as well',
	async t => {
		const connector = makeConnector();
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor(/^alice /);
		await connector.waitForCall('seen');
		connector.calls = [];

		connector.setStatus('error');
		const like = makeLike('alice');
		connector.activities['alice'] = like;
		connector.threads['primary'] = [
			makeThread('alice', {lastMessage: like}),
			...connector.threads['primary']!.slice(1),
		];
		await delay(100);
		connector.setStatus('connected');
		await connector.waitForCall('seen');
		t.deepEqual(connector.names(), ['seen alice alice:like']);
		await press(ESCAPE);
		await waitFor(/> {3}alice +Liked a message/);
	},
);

test.serial('u and opening the chat tell the sender once', async t => {
	const connector = makeConnector();
	const {gate, open: answer} = makeGate();
	connector.seenDelay = gate;
	const {waitFor, press} = await open(t, connector);
	await waitFor(/>\* +alice/);
	await press('u', ENTER);
	await waitFor(/^alice /);
	await delay(700);
	answer();
	await connector.waitForCall('seen alice alice:hello from alice');
	t.deepEqual(connector.names(), ['seen alice alice:hello from alice']);
	await press(ESCAPE);
	await waitFor(/> {3}alice/);
});

test.serial(
	'a receipt that did not leave is sent when the connection is back',
	async t => {
		const connector = makeConnector();
		const {waitFor, press} = await open(t, connector);
		await waitFor(/>\* +alice/);
		await press(FOCUS_OUT, ENTER);
		await waitFor(/^alice [^]*hello from alice/);
		connector.problem = makeNetworkError();
		await press(FOCUS_IN);
		await connector.waitForCall('seen');
		connector.problem = undefined;
		await delay(4500);
		await connector.waitForCall('seen', 2);
		t.is(connector.names().filter(name => name.startsWith('seen')).length, 2);
		await press(ESCAPE);
		await waitFor(/> {3}alice/);
	},
);

test.serial('only u, and nothing like it, marks a chat', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor(/>\* +alice/);
	await waitFor('u mark read');
	await press(`${ESCAPE}u`, '\u0015');
	await delay(100);
	t.deepEqual(connector.names(), []);
	await press('u');
	await waitFor('u mark unread');
});

test.serial(
	'a chat put back among those to read while it opens is read',
	async t => {
		const connector = makeConnector();
		const {waitFor, press} = await open(t, connector);
		await waitFor(/>\* +alice/);
		await press('u');
		await waitFor(/> {3}alice/);
		const {gate, open: answer} = makeGate();
		connector.unreadDelay = gate;
		await press('u', ENTER);
		await waitFor(/^alice [^]*hello from alice/);
		answer();
		await connector.waitForCall('seen', 2);
		t.deepEqual(connector.names(), [
			'seen alice alice:hello from alice',
			'unread alice',
			'seen alice alice:hello from alice',
		]);
		await press(ESCAPE);
		await waitFor(/> {3}alice/);
	},
);

test.serial(
	'a chat found by searching and already read is not marked',
	async t => {
		const connector = makeConnector();
		const found = makeThread('zoe', {unread: false});
		connector.found = [found];
		connector.messages['zoe'] = [found.lastMessage!];
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		await press('/', paste('zoe\n'));
		await waitFor('1 found');
		await press(ENTER);
		await waitFor(/^zoe [^]*hello from zoe/);
		await delay(700);
		t.deepEqual(connector.names(), ['search zoe']);

		// Out of the list, it is kept up to date all the same
		connector.receive(makeMessage('zoe', 'are you there?'));
		await connector.waitForCall('seen');
		t.deepEqual(connector.names().slice(1), ['seen zoe zoe:are you there?']);
	},
);

test.serial('a pasted text is not a command', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor(/>\* +alice/);
	await press(paste('u'), paste('q'), paste('\r'), `${ESCAPE}${ENTER}`);
	await press(`${ESCAPE}${paste('u')}`, `${ESCAPE}${paste('q')}`);
	await delay(700);
	t.deepEqual(connector.names(), []);
	t.regex(getFrame(), />\* +alice/);
});

test.serial(
	'a folder opened together with what arrives knows of it',
	async t => {
		const connector = makeConnector();
		connector.threads['general'] = [makeThread('dave')];
		const {waitFor, press} = await open(t, connector);
		await waitFor(/>\* +alice/);
		await press('u');
		await waitFor(/> {3}alice/);
		connector.receive(makeMessage('alice', 'wait'));
		await press(TAB);
		await waitFor('dave');
		connector.receive(makeMessage('alice', 'come back'));
		await press('1');
		await waitFor(/\* +alice +come back/);
	},
);

test.serial('a window that is left in two steps is left', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor(/^alice [^]*hello from alice/);
	await press(`${ESCAPE}[`, 'O');
	await delay(700);
	t.deepEqual(connector.names(), []);
});

test.serial(
	'a receipt that fails late does not stop those of the next chat',
	async t => {
		const connector = makeConnector();
		const {gate, open: answer} = makeGate();
		const next = makeGate();
		connector.seenDelays['alice'] = gate;
		connector.seenDelays['bob'] = next.gate;
		const {waitFor, press} = await open(t, connector);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await connector.waitForCall('seen alice');
		await press(ESCAPE, DOWN);
		await waitFor(/>\* +bob/);
		await press(ENTER);
		await waitFor(/^bob [^]*hello from bob/);
		await connector.waitForCall('seen bob');
		connector.problem = makeNetworkError();
		next.open();
		await delay(50);
		answer();
		await delay(300);
		connector.problem = undefined;
		await delay(4500);
		await connector.waitForCall('seen bob', 2);
		t.is(
			connector.names().filter(name => name.startsWith('seen bob')).length,
			2,
		);
	},
);

test.serial(
	'news that only the list tells is looked for in the chat',
	async t => {
		const connector = makeConnector();
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		const like = makeLike('alice');
		const {gate, open: answer} = makeGate();
		connector.listDelay = gate;
		connector.threads['primary'] = [makeThread('alice', {lastMessage: like})];
		await press('r', ENTER);
		await connector.waitForCall('seen');
		connector.calls = [];
		t.is(connector.messageRequests, 1);
		answer();
		await delay(200);
		connector.receive(makeMessage('alice', 'after the like'));
		await waitFor('after the like');
		await delay(4500);
		await connector.waitForCall('seen');
		t.is(connector.messageRequests, 2);
		t.is(connector.names().at(-1), 'seen alice alice:after the like');
	},
);

test.serial('u does what the screen says, or nothing', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor(/>\* +alice/);
	// Pressed just when something else comes, before it is on screen
	connector.receive(makeMessage('alice', 'not seen yet'));
	await press('u');
	await waitFor('Not marked: alice has just changed');
	await press('u');
	await waitFor(/> {3}alice +not seen yet/);

	connector.calls = [];
	connector.receive(makeMessage('alice', 'and one more'));
	await press('u');
	await waitFor('Not marked: alice has just changed');
	t.regex(getFrame(), />\* +alice +and one more/);
	t.deepEqual(connector.names(), []);
});

test.serial('what was missed is seen only once it is on screen', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/^alice /);
	await connector.waitForCall('seen');
	connector.calls = [];

	connector.setStatus('error');
	const missed = makeMessage('alice', 'missed');
	const like = makeLike('alice');
	connector.messages['alice']!.push(missed);
	connector.activities['alice'] = like;
	connector.threads['primary'] = [makeThread('alice', {lastMessage: like})];
	const {gate, open: answer} = makeGate();
	connector.delays['alice'] = gate;
	// At once: nothing was drawn meanwhile
	connector.setStatus('connected');
	// Live again, but something is missing before it
	connector.emit('activity', makeLike('alice', 'again'));
	await delay(900);
	t.false(getFrame().includes('missed'));
	t.deepEqual(connector.names(), []);
	answer();
	await waitFor('missed');
	await connector.waitForCall('seen');
	t.deepEqual(connector.names(), ['seen alice alice:again']);
});

test.serial(
	'a chat still loading when the connection is back is read as far as it goes',
	async t => {
		const connector = makeConnector();
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		const {gate, open: answer} = makeGate();
		connector.delays['alice'] = gate;
		await press(ENTER);
		await waitFor('Loading messages');
		connector.setStatus('error');
		connector.setStatus('connected');
		// It looks for what is missing, and there is nothing to add it to yet
		await delay(500);
		answer();
		// The next page, which has what is missing, does not come during the test
		connector.delays['alice'] = new Promise(() => {});
		await waitFor('hello from alice');
		// As far as the page goes
		await connector.waitForCall('seen alice alice:hello from alice');
		connector.emit('message', makeMessage('alice', 'after a gap'));
		await waitFor('after a gap');
		await delay(700);
		t.is(connector.names().length, 1);
	},
);

test.serial('what changes on another device changes here too', async t => {
	const connector = makeConnector();
	connector.messages['alice'] = [
		makeMessage('alice', 'at ate'),
		makeMessage('alice', 'oops'),
	];
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	const [alice, bob] = connector.threads['primary']!;

	// Read there, and muted
	connector.emit('thread', {...bob!, unread: false, muted: true});
	await waitFor(/ {2}m +bob/);
	// Taken back: there is nothing left to read
	connector.emit('removal', {
		threadId: 'alice',
		messageIds: [alice!.lastMessage!.id],
	});
	await waitFor(/> {3}alice +\d/);

	await press(ENTER);
	await waitFor('oops');
	connector.emit('removal', {threadId: 'alice', messageIds: ['alice:oops']});
	const [first] = connector.messages['alice'];
	connector.emit('change', {
		...first!,
		itemType: 'text',
		text: 'at eight',
		isEdited: true,
	});
	await waitFor(/at eight +edited +\d/);
	t.false(getFrame().includes('oops'));
	t.false(getFrame().includes('at ate'));
});

test.serial('where one can only read nothing is sent', async t => {
	const connector = makeConnector();
	connector.threads['primary'] = [makeThread('news', {isReadOnly: true})];
	connector.messages['news'] = [makeMessage('news', 'it is out')];
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from news');
	await press(ENTER);
	await waitFor('You can only read here');
	await press('hi', ENTER);
	await waitFor('Here you can only read');
	await press('\u0015', TAB, 'r');
	await waitFor('Here you can only read');
	t.false(connector.names().some(name => /^(send|reply)/.test(name)));
});

test.serial(
	'what comes after something missing is not told as read',
	async t => {
		const connector = makeConnector();
		const {waitFor, press} = await open(t, connector);
		await waitFor('hello from alice');
		await press(ENTER);
		await waitFor(/^alice /);
		await connector.waitForCall('seen');
		connector.calls = [];

		const {gate, open: answer} = makeGate();
		connector.delays['alice'] = gate;
		connector.messages['alice']!.push(makeMessage('alice', 'missing'));
		const later = makeMessage('alice', 'later');
		connector.emit('incomplete', 'alice');
		connector.receive(later);
		await waitFor('later');
		await delay(1500);
		t.deepEqual(connector.names(), []);

		// Also if what tells that something is missing comes a moment after
		answer();
		await waitFor('missing');
		await connector.waitForCall('seen');
		t.deepEqual(connector.names(), ['seen alice alice:later']);
		connector.receive(makeMessage('alice', 'last'));
		await waitFor('last');
		const {gate: next, open: answerNext} = makeGate();
		connector.delays['alice'] = next;
		connector.emit('incomplete', 'alice');
		await delay(900);
		t.is(connector.names().length, 1);
		answerNext();
	},
);

test.serial(
	'an incomplete page keeps shortcuts visible and waits to mark the chat read',
	async t => {
		const connector = makeConnector();
		const first = makeMessage('alice', 'First line');
		const middle = makeMessage('alice', 'Middle line');
		const last = makeMessage('alice', 'Last line');
		connector.threads['primary'] = [makeThread('alice', {lastMessage: last})];
		let incomplete = true;
		connector.getMessages = async () => ({
			messages: incomplete ? [first, last] : [first, middle, last],
			cursor: undefined,
			isIncomplete: incomplete,
		});
		const {waitFor, press, getFrame} = await open(t, connector);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('First line');
		await waitFor('Sync delayed');
		t.false(getFrame().includes('Some messages may be missing'));
		t.true(getFrame().includes('Enter send'));
		await press(TAB);
		await waitFor('j/k move');
		await press('i');
		t.true(getFrame().includes('Last line'));
		await delay(700);
		t.deepEqual(connector.names(), []);
		await press(ESCAPE);
		await waitFor(/>\* +alice/);
		incomplete = false;
		await press(ENTER);
		await waitFor('Middle line');
		t.false(getFrame().includes('Some messages may be missing'));
		await connector.waitForCall('seen alice alice:Last line');
	},
);

test.serial(
	'a quick reply followed by Escape still marks the question on screen',
	async t => {
		const connector = makeConnector();
		const {waitFor, press, getFrame} = await open(t, connector, whatsapp);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('Enter send');
		await press('ok', ENTER, ESCAPE);
		await waitFor(/alice +You +ok/);
		t.regex(getFrame(), /> {3}alice/);
		t.deepEqual(
			connector.names().filter(call => call.startsWith('seen')),
			['seen alice alice:hello from alice'],
		);
	},
);

test.serial(
	'a confirmed WhatsApp reply retries an incomplete page and waits for the missing message',
	async t => {
		const connector = makeConnector();
		const {gate, open: resume} = makeGate();
		const first = makeMessage('alice', 'First line');
		const middle = makeMessage('alice', 'Missed line');
		const last = makeMessage('alice', 'Last line');
		connector.threads['primary'] = [makeThread('alice', {lastMessage: last})];
		connector.getMessages = async () => {
			connector.messageRequests++;
			if (connector.messageRequests === 1)
				return {messages: [first, last], isIncomplete: true, cursor: undefined};
			await gate;
			return {messages: [first, middle, last], cursor: undefined};
		};

		const {waitFor, press, getFrame} = await open(t, connector, whatsapp);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('Sync delayed');
		await press('Answer', ENTER);
		await waitFor(/You +Answer +\d\d:\d\d/);
		t.is(connector.messageRequests, 2);
		t.true(getFrame().includes('Sync delayed'));
		t.deepEqual(connector.names(), ['send alice Answer']);
		resume();
		await waitFor('Missed line');
		await connector.waitForCall('seen alice alice:Last line');
		t.false(getFrame().includes('Sync delayed'));
		await press(ESCAPE);
		await waitFor(/> {3}alice/);
	},
);

test.serial(
	'a WhatsApp reply does not clear a newer message while the send is waiting',
	async t => {
		const connector = makeConnector();
		const {gate, open: confirm} = makeGate();
		connector.sendText = async () => {
			await gate;
			return 'sent';
		};

		const {waitFor, press} = await open(t, connector, whatsapp);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('Enter send');
		await press('ok', ENTER, ESCAPE);
		await waitFor('u mark read');
		connector.receive(makeMessage('alice', 'New question'));
		confirm();
		await waitFor(/alice +You +ok/);
		t.deepEqual(connector.names(), ['seen alice alice:hello from alice']);
		await waitFor(/>\* +alice/);
	},
);

test.serial(
	'two replies during a persistent WhatsApp gap only retry once and never send a receipt',
	async t => {
		const connector = makeConnector();
		connector.getMessages = async () => {
			connector.messageRequests++;
			return {
				messages: connector.messages['alice']!,
				isIncomplete: true,
				cursor: undefined,
			};
		};

		const {waitFor, press} = await open(t, connector, whatsapp);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('Sync delayed');
		await press('one', ENTER);
		await waitFor(/You +one +\d\d:\d\d/);
		await press('two', ENTER);
		await waitFor(/two +\d\d:\d\d/);
		await press(ESCAPE);
		await waitFor(/>\* +alice +You +two/);
		t.is(connector.messageRequests, 2);
		t.deepEqual(connector.names(), ['send alice one', 'send alice two']);
	},
);

test.serial(
	'a confirmed WhatsApp reply keeps a manual unread mark made after leaving',
	async t => {
		const connector = makeConnector();
		const {gate, open: confirm} = makeGate();
		connector.sendText = async () => {
			await gate;
			return 'sent';
		};

		const {waitFor, press} = await open(t, connector, whatsapp);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('Enter send');
		await press('ok', ENTER, ESCAPE);
		await waitFor('u mark read');
		await press('u');
		await waitFor('Marked as read');
		await press('u');
		await waitFor('Marked as unread');
		confirm();
		await waitFor(/>\* +alice +You +ok/);
		t.deepEqual(connector.names(), [
			'seen alice alice:hello from alice',
			'unread alice',
		]);
	},
);

test.serial(
	'a failed quick reply does not mark the chat after Escape',
	async t => {
		const connector = makeConnector();
		connector.sendProblem = new Error('Refused');
		const {waitFor, press} = await open(t, connector, whatsapp);
		await waitFor(/>\* +alice/);
		await press(ENTER);
		await waitFor('Enter send');
		await press('ok', ENTER, ESCAPE);
		await waitFor('Not sent to alice');
		await waitFor(/>\* +alice/);
		t.deepEqual(connector.names(), ['send alice ok']);
	},
);

test.serial(
	'a reply from an unfocused WhatsApp chat sends no receipt',
	async t => {
		const connector = makeConnector();
		const {waitFor, press} = await open(t, connector, whatsapp);
		await waitFor(/>\* +alice/);
		await press(FOCUS_OUT, ENTER);
		await waitFor('Enter send');
		await press('ok', ENTER);
		await waitFor(/You +ok +\d\d:\d\d/);
		await press(ESCAPE);
		await waitFor(/>\* +alice +You +ok/);
		t.deepEqual(connector.names(), ['send alice ok']);
	},
);
