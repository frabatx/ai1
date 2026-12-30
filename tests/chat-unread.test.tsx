/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	DOWN,
	ENTER,
	ESCAPE,
	FOCUS_IN,
	FOCUS_OUT,
	TAB,
	delay,
	makeClient,
	makeGate,
	makeLike,
	makeMessage,
	makeNetworkError,
	makeThread,
	open,
	paste,
	setCompact,
} from './_fake-chat.js';

// Which chats are among those to read, and how they stop being there
test.before(async () => {
	await setCompact(true);
});

test('a chat left to read by a like is read once it is opened', async t => {
	const client = makeClient();
	const messages = [
		makeMessage('alice', 'see you'),
		makeMessage('alice', 'great', true),
	];
	const like = makeLike('alice');
	client.messages['alice'] = messages;
	client.activities['alice'] = like;
	client.folders['primary'] = [makeThread('alice', {lastMessage: like})];
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor(/>\* +alice +Liked a message/);

	await press(ENTER);
	await waitFor('great');
	await client.waitForCall('seen alice alice:like');
	t.false(getFrame().includes('Liked a message'));
	t.deepEqual(client.names(), ['seen alice alice:like']);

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
	t.is(client.names().filter(name => name.startsWith('seen')).length, 1);
});

test('the list knows of a like that does not come with the messages', async t => {
	const client = makeClient();
	client.messages['alice'] = [makeMessage('alice', 'great', true)];
	client.folders['primary'] = [
		makeThread('alice', {lastMessage: makeLike('alice')}),
	];
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor('great');
	await client.waitForCall('seen alice alice:like');
	t.deepEqual(client.names(), ['seen alice alice:like']);
});

test('likes that arrive now are read with their chat, without noise', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('hello from alice');
	await client.waitForCall('seen');
	client.calls = [];

	client.emit('activity', makeLike('alice'));
	await client.waitForCall('seen alice alice:like');
	t.deepEqual(client.names(), ['seen alice alice:like']);

	client.emit('activity', makeLike('bob'));
	await delay(100);
	t.false(getFrame().includes('bob'));
	await press(ESCAPE);
	await waitFor(/\* +bob +Liked a message/);
	await waitFor(/> {3}alice +Liked a message/);
	t.is(client.calls.length, 1);
});

test('a chat still to read without anything new is marked with its last message', async t => {
	const client = makeClient();
	const received = makeMessage('alice', 'see you');
	const written = makeMessage('alice', 'great', true);
	client.messages['alice'] = [received, written];
	client.folders['primary'] = [makeThread('alice', {lastMessage: written})];
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor('great');
	await client.waitForCall('seen');
	await press(ESCAPE, 'r');
	await waitFor('Up to date');
	await waitFor(/> {3}alice/);
	await press(ENTER);
	await waitFor('great');
	await delay(700);
	t.deepEqual(
		client.names().filter(name => name.startsWith('seen')),
		['seen alice alice:great'],
	);
});

test('u marks a chat as read, and back', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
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
	t.deepEqual(client.names(), [
		'seen alice alice:hello from alice',
		'unread alice',
		'seen bob bob:hello from bob',
	]);

	// It stays to read until it is opened again
	await press('r');
	await waitFor('Up to date');
	await press('k');
	t.regex(getFrame(), />\* +alice/);
	client.calls = [];
	await press(ENTER);
	await waitFor(/^alice /);
	await client.waitForCall('seen alice alice:hello from alice');
	t.deepEqual(client.names(), ['seen alice alice:hello from alice']);

	client.problem = makeNetworkError();
	await press(ESCAPE, 'u');
	await waitFor('Not marked: No connection');
	t.regex(getFrame(), /> {3}alice/);
});

test('u tells nothing to who sent a request', async t => {
	const client = makeClient();
	client.folders['requests'] = [makeThread('stranger', {isRequest: true})];
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	await press('3');
	await waitFor('stranger');
	await press('u');
	await waitFor('Accept the request first');
	t.deepEqual(client.names(), []);
});

test('what the chat does not show stays to read', async t => {
	const client = makeClient();
	client.messages['alice'] = [makeMessage('alice', 'see you')];
	// The answer to a story, for example, that only the list knows
	const answer = {...makeLike('alice', 'answer'), isHidden: false};
	client.folders['primary'] = [makeThread('alice', {lastMessage: answer})];
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor('see you');
	// Not even through a like that comes after it
	client.emit('activity', makeLike('alice'));
	await delay(700);
	t.deepEqual(client.names(), []);
	await press(ESCAPE);
	await waitFor(/>\* +alice/);
});

test('a chat with nothing but a like is read too', async t => {
	const client = makeClient();
	client.messages['alice'] = [];
	client.activities['alice'] = makeLike('alice');
	client.folders['primary'] = [
		makeThread('alice', {lastMessage: makeLike('alice', 'older')}),
	];
	client.activities['alice'] = makeLike('alice');
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor('No messages here yet');
	await client.waitForCall('seen alice alice:like');
	t.deepEqual(client.names(), ['seen alice alice:like']);
	await press(ESCAPE);
	await waitFor(/> {3}alice/);
});

test('a receipt that comes late leaves what arrived meanwhile to read', async t => {
	const client = makeClient();
	client.folders['general'] = [makeThread('dave')];
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');

	const {gate, open: answer} = makeGate();
	client.seenDelay = gate;
	await press(ENTER);
	await waitFor(/^alice /);
	await client.waitForCall('seen alice alice:hello from alice');
	t.deepEqual(client.names(), ['seen alice alice:hello from alice']);

	// The chat is left, and so is its folder
	await press(ESCAPE);
	client.receive(makeMessage('alice', 'one more thing'));
	await waitFor(/\* +alice +one more thing/);
	await press(TAB);
	await waitFor('dave');
	answer();
	await delay(100);
	await press('1');
	await waitFor(/\* +alice +one more thing/);

	// Without anything new, the asterisk goes away also from there
	const second = makeGate();
	client.seenDelay = second.gate;
	await press('u', TAB);
	await waitFor('dave');
	second.open();
	await delay(100);
	await press('1');
	await waitFor(/ {3}alice +one more thing/);
	t.regex(getFrame(), /\* +bob/);
});

test('a list asked before something changed does not undo it', async t => {
	const client = makeClient();
	const [alice, bob, carol] = client.folders['primary']!;
	client.folders['primary'] = [
		{...alice!, unread: false},
		{...bob!, unread: false},
		carol!,
	];
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor(/> {3}alice/);

	const {gate, open: answer} = makeGate();
	client.listDelay = gate;
	await press('r', 'u');
	await waitFor('Marked as unread: alice');
	const news = makeMessage('bob', 'just now');
	client.receive(news);
	await waitFor(/\* +bob +just now/);
	answer();
	await waitFor('Up to date');
	t.regex(getFrame(), /\* +bob +just now/);
	t.regex(getFrame(), />\* +alice/);

	// The next one knows
	client.listDelay = undefined;
	client.folders['primary'] = [
		alice!,
		{...bob!, lastMessage: news, lastActivity: news.timestamp},
		carol!,
	].map(thread => ({...thread, unread: false}));
	await delay(50);
	await press('r');
	await waitFor(/ {3}bob +just now/);
	// About what was marked here a moment ago it could still be behind
	t.regex(getFrame(), />\* +alice/);
});

test('a like that comes twice, or is taken back, is no news', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');
	const like = makeLike('alice');
	await press(ENTER);
	await waitFor(/^alice /);
	client.emit('activity', like);
	await client.waitForCall('seen');
	client.calls = [];

	await press(ESCAPE);
	client.emit('activity', like);
	client.emit('message', makeMessage('bob', 'hi', true));
	await waitFor(/bob +You {2}hi/);
	await waitFor(/> {3}alice +Liked a message/);

	// It is gone, and nobody is told anything
	await press(ENTER);
	await waitFor('hello from alice');
	client.setRealtimeStatus('error');
	await delay(100);
	client.setRealtimeStatus('connected');
	await delay(800);
	t.deepEqual(client.names(), []);
	t.true(getFrame().includes('hello from alice'));
});

test('a like that came while the connection was down is read as well', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/^alice /);
	await client.waitForCall('seen');
	client.calls = [];

	client.setRealtimeStatus('error');
	const like = makeLike('alice');
	client.activities['alice'] = like;
	client.folders['primary'] = [
		makeThread('alice', {lastMessage: like}),
		...client.folders['primary']!.slice(1),
	];
	await delay(100);
	client.setRealtimeStatus('connected');
	await client.waitForCall('seen');
	t.deepEqual(client.names(), ['seen alice alice:like']);
	await press(ESCAPE);
	await waitFor(/> {3}alice +Liked a message/);
});

test('u and opening the chat tell the sender once', async t => {
	const client = makeClient();
	const {gate, open: answer} = makeGate();
	client.seenDelay = gate;
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press('u', ENTER);
	await waitFor(/^alice /);
	await delay(700);
	answer();
	await client.waitForCall('seen alice alice:hello from alice');
	t.deepEqual(client.names(), ['seen alice alice:hello from alice']);
	await press(ESCAPE);
	await waitFor(/> {3}alice/);
});

test('a receipt that did not leave is sent when the connection is back', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press(FOCUS_OUT, ENTER);
	await waitFor(/^alice [^]*hello from alice/);
	client.problem = makeNetworkError();
	await press(FOCUS_IN);
	await client.waitForCall('seen');
	client.problem = undefined;
	await delay(4500);
	await client.waitForCall('seen', 2);
	t.is(client.names().filter(name => name.startsWith('seen')).length, 2);
	await press(ESCAPE);
	await waitFor(/> {3}alice/);
});

test('only u, and nothing like it, marks a chat', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await waitFor('u mark read');
	await press(`${ESCAPE}u`, '\u0015');
	await delay(100);
	t.deepEqual(client.names(), []);
	await press('u');
	await waitFor('u mark unread');
});

test('a chat put back among those to read while it opens is read', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press('u');
	await waitFor(/> {3}alice/);
	const {gate, open: answer} = makeGate();
	client.unreadDelay = gate;
	await press('u', ENTER);
	await waitFor(/^alice [^]*hello from alice/);
	answer();
	await client.waitForCall('seen', 2);
	t.deepEqual(client.names(), [
		'seen alice alice:hello from alice',
		'unread alice',
		'seen alice alice:hello from alice',
	]);
	await press(ESCAPE);
	await waitFor(/> {3}alice/);
});

test('a chat found by searching and already read is not marked', async t => {
	const client = makeClient();
	const found = makeThread('zoe', {unread: false});
	client.found = [found];
	client.messages['zoe'] = [found.lastMessage!];
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	await press('/', paste('zoe\n'));
	await waitFor('1 found');
	await press(ENTER);
	await waitFor(/^zoe [^]*hello from zoe/);
	await delay(700);
	t.deepEqual(client.names(), ['search zoe']);

	// Out of the list, it is kept up to date all the same
	client.receive(makeMessage('zoe', 'are you there?'));
	await client.waitForCall('seen');
	t.deepEqual(client.names().slice(1), ['seen zoe zoe:are you there?']);
});

test('a pasted text is not a command', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press(paste('u'), paste('q'), paste('\r'), `${ESCAPE}${ENTER}`);
	await press(`${ESCAPE}${paste('u')}`, `${ESCAPE}${paste('q')}`);
	await delay(700);
	t.deepEqual(client.names(), []);
	t.regex(getFrame(), />\* +alice/);
});

test('a folder opened together with what arrives knows of it', async t => {
	const client = makeClient();
	client.folders['general'] = [makeThread('dave')];
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press('u');
	await waitFor(/> {3}alice/);
	client.receive(makeMessage('alice', 'wait'));
	await press(TAB);
	await waitFor('dave');
	client.receive(makeMessage('alice', 'come back'));
	await press('1');
	await waitFor(/\* +alice +come back/);
});

test('a window that is left in two steps is left', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await waitFor(/^alice [^]*hello from alice/);
	await press(`${ESCAPE}[`, 'O');
	await delay(700);
	t.deepEqual(client.names(), []);
});

test('a receipt that fails late does not stop those of the next chat', async t => {
	const client = makeClient();
	const {gate, open: answer} = makeGate();
	client.seenDelays['alice'] = gate;
	const {waitFor, press} = await open(t, client);
	await waitFor(/>\* +alice/);
	await press(ENTER);
	await client.waitForCall('seen alice');
	await press(ESCAPE, DOWN);
	await waitFor(/>\* +bob/);
	await press(ENTER);
	await waitFor(/^bob [^]*hello from bob/);
	client.problem = makeNetworkError();
	await client.waitForCall('seen bob');
	answer();
	await delay(300);
	client.problem = undefined;
	await delay(4500);
	await client.waitForCall('seen bob', 2);
	t.is(client.names().filter(name => name.startsWith('seen bob')).length, 2);
});

test('news that only the list tells is looked for in the chat', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	const like = makeLike('alice');
	const {gate, open: answer} = makeGate();
	client.listDelay = gate;
	client.folders['primary'] = [makeThread('alice', {lastMessage: like})];
	await press('r', ENTER);
	await client.waitForCall('seen');
	client.calls = [];
	t.is(client.messageRequests, 1);
	answer();
	await delay(200);
	client.receive(makeMessage('alice', 'after the like'));
	await waitFor('after the like');
	await delay(4500);
	await client.waitForCall('seen');
	t.is(client.messageRequests, 2);
	t.is(client.names().at(-1), 'seen alice alice:after the like');
});

test('u does what the screen says, or nothing', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor(/>\* +alice/);
	// Pressed just when something else comes, before it is on screen
	client.receive(makeMessage('alice', 'not seen yet'));
	await press('u');
	await waitFor('Not marked: alice has just changed');
	await press('u');
	await waitFor(/> {3}alice +not seen yet/);

	client.calls = [];
	client.receive(makeMessage('alice', 'and one more'));
	await press('u');
	await waitFor('Not marked: alice has just changed');
	t.regex(getFrame(), />\* +alice +and one more/);
	t.deepEqual(client.names(), []);
});

test('what was missed is seen only once it is on screen', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/^alice /);
	await client.waitForCall('seen');
	client.calls = [];

	client.setRealtimeStatus('error');
	const missed = makeMessage('alice', 'missed');
	const like = makeLike('alice');
	client.messages['alice']!.push(missed);
	client.activities['alice'] = like;
	client.folders['primary'] = [makeThread('alice', {lastMessage: like})];
	const {gate, open: answer} = makeGate();
	client.delays['alice'] = gate;
	// At once: nothing was drawn meanwhile
	client.setRealtimeStatus('connected');
	// Live again, but something is missing before it
	client.emit('activity', makeLike('alice', 'again'));
	await delay(900);
	t.false(getFrame().includes('missed'));
	t.deepEqual(client.names(), []);
	answer();
	await waitFor('missed');
	await client.waitForCall('seen');
	t.deepEqual(client.names(), ['seen alice alice:again']);
});

test('a chat still loading when the connection is back is read as far as it goes', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	const {gate, open: answer} = makeGate();
	client.delays['alice'] = gate;
	await press(ENTER);
	await waitFor('Loading messages');
	client.setRealtimeStatus('error');
	client.setRealtimeStatus('connected');
	// It looks for what is missing, and there is nothing to add it to yet
	await delay(500);
	answer();
	// The next page, which has what is missing, does not come during the test
	client.delays['alice'] = new Promise(() => {});
	await waitFor('hello from alice');
	// As far as the page goes
	await client.waitForCall('seen alice alice:hello from alice');
	client.emit('message', makeMessage('alice', 'after a gap'));
	await waitFor('after a gap');
	await delay(700);
	t.is(client.names().length, 1);
});
