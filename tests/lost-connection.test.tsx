/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {getErrorText, isConnectionProblem} from '../source/utils/error-text.js';
import {DeadConnectionError} from '../source/connectors/instagram/connection-watchdog.js';
import {describeDrop} from '../source/connectors/instagram/live-connection.js';
import {explainLostAnswer} from '../source/connectors/instagram/photo-sender.js';
import {isUncertain} from '../source/chat/send-problem.js';
import {
	ENTER,
	ESCAPE,
	delay,
	makeConnector,
	makeGate,
	makeHub,
	makeInfo,
	makeMessage,
	makeNetworkError,
	makeThread,
	open,
	openApp,
} from './_fake-chat.js';

test('a problem of the network is told as such', t => {
	const offline = /^No connection: is the network/;
	t.regex(getErrorText(makeNetworkError()), offline);
	t.true(isConnectionProblem(makeNetworkError()));

	const reset = Object.assign(new Error('read ECONNRESET'), {
		code: 'ECONNRESET',
	});
	const failed = new TypeError('fetch failed', {cause: reset});
	t.is(getErrorText(failed), 'The connection was interrupted');

	// What is already explained stays as it is
	for (const cause of [
		reset,
		Object.assign(new Error('write'), {code: 'EPIPE'}),
	]) {
		const lost = explainLostAnswer('The photo', cause);
		t.true(isUncertain(lost));
		t.false(isConnectionProblem(lost));
		t.regex(getErrorText(lost), /may have been sent/);
	}

	const blocked = new Error('Blocked: not Instagram', {cause: reset});
	t.is(getErrorText(blocked), 'Blocked: not Instagram');
	t.is(getErrorText(new Error('404 Not Found')), '404 Not Found');
	t.is(getErrorText('nothing'), 'nothing');
});

test('a chat opened without a connection loads when it is back', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	connector.problem = makeNetworkError();
	await press(ENTER);
	await waitFor('No connection: this chat will load on its own');
	await press('wait for me');

	connector.problem = undefined;
	// The live connection notices before the next attempt would come
	connector.emit('status', 'disconnected');
	await delay(100);
	connector.emit('status', 'connected');
	await delay(5000);
	await waitFor('hello from alice');
	t.true(getFrame().includes('> wait for me'));
	await press(ENTER);
	await waitFor(/You +wait for me/);
	t.true(connector.names().includes('send alice wait for me'));
});

test('the list loads when the connection is back', async t => {
	const connector = makeConnector();
	connector.problem = makeNetworkError();
	const {waitFor, getFrame} = await open(t, connector);
	await waitFor('No connection: the chats will load on their own');

	connector.problem = undefined;
	await delay(5000);
	await waitFor('hello from alice');
	t.false(getFrame().includes('No connection'));
	t.deepEqual(connector.names(), []);
});

test('a list that could not be refreshed tries again', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	connector.problem = makeNetworkError();
	await press('r');
	await waitFor('No connection: is the network');
	connector.problem = undefined;
	connector.threads['primary']!.push(makeThread('dave'));
	await delay(5000);
	await waitFor('hello from dave');
});

test('other problems are not tried again on their own', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	connector.problem = new Error('login_required');
	await press(ENTER);
	await waitFor('This chat could not be loaded: login_required');
	connector.problem = undefined;
	await delay(5500);
	t.true(getFrame().includes('This chat could not be loaded'));
});

test('the live connection is tried again even if the list is there', async t => {
	const connector = makeConnector();
	connector.isConnectionLost = true;
	connector.status = 'error';
	const {waitFor} = await open(t, connector);
	await waitFor('hello from alice');
	await delay(5300);
	t.deepEqual(connector.names(), ['reconnect']);

	// From here on it tries again on its own
	connector.isConnectionLost = false;
	connector.setStatus('connecting');
	await delay(5300);
	t.deepEqual(connector.names(), ['reconnect']);
});

test('an attempt stops when the reason is another, and says so', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	connector.problem = makeNetworkError();
	await press(ENTER);
	await waitFor('No connection: this chat will load on its own');
	connector.problem = new Error('login_required');
	await delay(5000);
	await waitFor('This chat could not be loaded: login_required');
	await waitFor('Press Esc and open it again');

	// The others have nothing to do with it
	connector.problem = undefined;
	await press(ESCAPE);
	t.false(getFrame().includes('login_required'));
	await press('j', ENTER);
	await waitFor('hello from bob');
	t.false(getFrame().includes('login_required'));
});

test('two attempts never wait for an answer together', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	connector.problem = makeNetworkError();
	await press(ENTER);
	await waitFor('No connection: this chat will load on its own');

	connector.problem = undefined;
	const {gate, open: answer} = makeGate();
	connector.delays['alice'] = gate;
	const before = connector.messageRequests;
	await delay(5200);
	t.is(connector.messageRequests, before + 1);
	connector.setStatus('connecting');
	await delay(5300);
	t.is(connector.messageRequests, before + 1);
	answer();
	await waitFor('hello from alice');
});

test('why the live connection dropped is told once', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	connector.setStatus('disconnected', 'The computer was asleep');
	await waitFor('The computer was asleep');
	connector.setStatus('disconnected', 'No connection: no VPN');
	await waitFor('No connection: no VPN');
	await press('u');
	await waitFor('Marked as read');
	for (const reason of ['No connection: no VPN', 'The computer was asleep']) {
		connector.setStatus('connecting');
		connector.setStatus('disconnected', reason);
	}

	await delay(100);
	t.true(getFrame().includes('Marked as read'));
	connector.setStatus('connected');
	await waitFor('Connected again');
});

test('the reasons are in words, whatever the library gives', t => {
	const reset = Object.assign(new Error('x'), {code: 'ECONNRESET'});
	t.is(describeDrop(reset), 'The connection was interrupted');
	t.regex(describeDrop(makeNetworkError()), /^No connection/);
	t.is(
		describeDrop(new DeadConnectionError('The computer was asleep')),
		'The computer was asleep',
	);
	t.is(
		describeDrop({status: 'NotAuthorized'}),
		'Instagram refused the live connection',
	);
	t.regex(
		describeDrop(
			Object.assign(new Error('x'), {code: 'SELF_SIGNED_CERT_IN_CHAIN'}),
		),
		/^Blocked/,
	);
	for (const reason of ['Pipeline finished', undefined, new Error('bob')]) {
		t.is(describeDrop(reason), 'The connection was interrupted');
	}
});

test('a chat that did not load says so also if something arrives', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	const {gate, open: answer} = makeGate();
	connector.delays['alice'] = gate;
	await press(ENTER);
	await waitFor('Loading messages');
	connector.emit('message', makeMessage('alice', 'news'));
	await waitFor('news');
	connector.problem = new Error('login_required');
	answer();
	await waitFor('This chat could not be loaded: login_required');
	await waitFor('news');
	t.deepEqual(connector.names(), []);
});

test('an attempt for another chat has nothing to do with this one', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	connector.problem = makeNetworkError();
	await press(ENTER);
	await waitFor('No connection: this chat will load on its own');
	const {gate, open: answer} = makeGate();
	connector.delays['alice'] = gate;
	const before = connector.messageRequests;
	await delay(5200);
	t.is(connector.messageRequests, before + 1);

	await press(ESCAPE, 'j', ENTER);
	await waitFor(/^bob [^]*No connection: this chat will load on its own/);
	connector.problem = new Error('login_required');
	answer();
	await delay(100);
	connector.problem = undefined;
	t.false(getFrame().includes('login_required'));
	await delay(5000);
	await waitFor('hello from bob');
});

test('a connection that is made again without saying so counts as dropped', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor(/^alice /);
	await connector.waitForCall('seen');
	const {messageRequests, listRequests} = connector;

	connector.setStatus('connecting');
	connector.messages['alice']!.push(makeMessage('alice', 'missed'));
	connector.setStatus('connected');
	await waitFor('missed');
	t.is(connector.messageRequests, messageRequests + 1);
	t.is(connector.listRequests, listRequests + 1);
	// Nobody was told of a problem, so nobody is told that it is over
	t.false(getFrame().includes('Connected again'));
});

test('a live connection with a failed inbox says what is delayed and retries', async t => {
	const connector = makeConnector();
	connector.problem = Object.assign(new Error('Timeout'), {
		code: 'ECONNABORTED',
	});
	const {waitFor, getFrame, press} = await open(t, connector);
	await waitFor('Chat list delayed');
	t.false(getFrame().includes('Live'));
	t.false(getFrame().includes('No connection'));
	connector.problem = undefined;
	await press('r');
	await waitFor('hello from alice');
	await waitFor('Live');
	t.false(getFrame().includes('delayed'));
});

test('a partial list keeps earlier chats, warns, then recovers on refresh', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	const normal = connector.getThreads.bind(connector);
	connector.getThreads = async () => ({
		threads: [makeThread('dave')],
		hasMore: false,
		isIncomplete: true,
	});
	await press('r');
	await waitFor('hello from dave');
	await waitFor('Some chats or previews could not be loaded');
	t.true(getFrame().includes('hello from alice'));
	t.false(getFrame().includes('Live'));
	connector.getThreads = normal;
	await press('r');
	await waitFor('Up to date');
	t.true(getFrame().includes('Live'));
	t.false(getFrame().includes('hello from dave'));
});

test('a live chat checks the phone in the background without any sign of a gap', async t => {
	const connector = makeConnector();
	const info = {...makeInfo('Phone'), historyCheckMs: 300};
	const before = makeMessage('alice', 'Before');
	const middle = makeMessage('alice', 'Silent gap');
	const after = makeMessage('alice', 'After');
	let checks = 0;
	const {gate, open: release} = makeGate();
	connector.getMessages = async (_thread, options) => {
		if (!options.recheck) return {messages: [before, after], cursor: undefined};
		checks++;
		await gate;
		return {
			messages: [before, middle, after],
			cursor: undefined,
			wasChecked: true,
		};
	};

	const {waitFor, press, getFrame} = await openApp(t, makeHub(connector, info));
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('After');
	await waitFor('Sync delayed');
	await waitFor('Enter send');
	t.false(getFrame().includes('Checked '));
	await press('unfinished draft');
	t.is(checks, 1);
	release();
	await waitFor('Silent gap');
	await waitFor(/Checked \d\d:\d\d/);
	t.true(getFrame().includes('unfinished draft'));
	t.false(connector.names().some(name => name.startsWith('send ')));
});

test('a check in a recently closed chat recovers the gap without a read receipt', async t => {
	const connector = makeConnector();
	const info = {...makeInfo('Phone'), historyCheckMs: 500};
	const before = makeMessage('alice', 'Before');
	const middle = makeMessage('alice', 'Found in background');
	const after = makeMessage('alice', 'After');
	const {gate, open: answer} = makeGate();
	const {gate: checked, open: notify} = makeGate();
	connector.getMessages = async (_thread, options) => {
		if (!options.recheck) return {messages: [before, after], cursor: undefined};
		notify();
		await gate;
		return {
			messages: [before, middle, after],
			cursor: undefined,
			wasChecked: true,
		};
	};

	const hub = makeHub(connector, info);
	const {gate: finished, open: finish} = makeGate();
	hub.runInBackground = async work => {
		const result = await work();
		finish();
		return result;
	};

	const {press, waitFor} = await openApp(t, hub);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('After');
	await press(ESCAPE);
	await waitFor('hello from bob');
	await checked;
	connector.calls = [];
	answer();
	await finished;
	t.false(connector.names().some(name => name.startsWith('seen ')));
	await press(ENTER);
	await waitFor('Found in background');
});

test('checking an open chat refreshes its recent messages without sending text', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	let checked = false;
	connector.getMessages = async (_thread, options) => {
		checked = options.recheck === true;
		return {
			messages: [makeMessage('alice', 'Recovered line')],
			cursor: undefined,
		};
	};

	await press(':check', ENTER);
	await waitFor('Recovered line');
	t.true(checked);
	t.false(connector.names().some(name => name.startsWith('send ')));
});

test('reconnecting checks the open chat even when its list cannot load', async t => {
	const connector = makeConnector();
	const {waitFor, press, getFrame} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	connector.getThreads = async () => {
		throw makeNetworkError();
	};

	const before = makeMessage('alice', 'Before');
	const middle = makeMessage('alice', 'Missing middle');
	const after = makeMessage('alice', 'After');
	connector.getMessages = async (_id, options) => ({
		messages: options.recheck ? [before, middle, after] : [before, after],
		cursor: undefined,
	});

	connector.setStatus('disconnected');
	connector.setStatus('connected');
	await waitFor('Missing middle');
	t.true(getFrame().includes('After'));
});

test('automatic read receipts wait while a requested check is in progress', async t => {
	const connector = makeConnector();
	const {waitFor, press} = await open(t, connector);
	await waitFor('hello from alice');
	await press(ENTER);
	await waitFor('Today');
	const {gate, open: answer} = makeGate();
	connector.delays['alice'] = gate;
	await press(':check', ENTER);
	await waitFor('Sync delayed');
	await waitFor('Enter send');
	const arrived = makeMessage('alice', 'New during check');
	connector.receive(arrived);
	await waitFor('New during check');
	await delay(700);
	t.false(connector.names().includes('seen alice alice:New during check'));
	answer();
	await connector.waitForCall('seen alice alice:New during check');
});
