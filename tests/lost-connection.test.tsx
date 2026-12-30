/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {getErrorText, isConnectionProblem} from '../source/utils/error-text.js';
import {DeadConnectionError} from '../source/utils/connection-watchdog.js';
import {describeDrop} from '../source/utils/live-connection.js';
import {explainLostAnswer, isUncertain} from '../source/utils/photo-sender.js';
import {
	ENTER,
	ESCAPE,
	delay,
	makeClient,
	makeGate,
	makeMessage,
	makeNetworkError,
	open,
	setCompact,
} from './_fake-chat.js';

test.before(async () => {
	await setCompact(true);
});

test('a problem of the network is told as such', t => {
	const offline = /^No connection: this computer cannot find Instagram/;
	t.regex(getErrorText(makeNetworkError()), offline);
	t.true(isConnectionProblem(makeNetworkError()));

	const reset = Object.assign(new Error('read ECONNRESET'), {
		code: 'ECONNRESET',
	});
	const failed = new TypeError('fetch failed', {cause: reset});
	t.is(getErrorText(failed), 'The connection to Instagram was interrupted');

	// What is already explained stays as it is
	for (const cause of [
		reset,
		Object.assign(new Error('write'), {code: 'EPIPE'}),
	]) {
		const lost = explainLostAnswer(cause);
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
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');
	client.problem = makeNetworkError();
	await press(ENTER);
	await waitFor('No connection: this chat will load on its own');
	await press('wait for me');

	client.problem = undefined;
	// The live connection notices before the next attempt would come
	client.emit('realtimeStatus', 'disconnected');
	await delay(100);
	client.emit('realtimeStatus', 'connected');
	await delay(5000);
	await waitFor('hello from alice');
	t.true(getFrame().includes('> wait for me'));
	await press(ENTER);
	await waitFor(/You +wait for me/);
	t.true(client.names().includes('send alice wait for me'));
});

test('the list loads when the connection is back', async t => {
	const client = makeClient();
	client.problem = makeNetworkError();
	const {waitFor, getFrame} = await open(t, client);
	await waitFor('No connection: the chats will load on their own');

	client.problem = undefined;
	await delay(5000);
	await waitFor('hello from alice');
	t.false(getFrame().includes('No connection'));
	t.deepEqual(client.names(), []);
});

test('other problems are not tried again on their own', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');
	client.problem = new Error('login_required');
	await press(ENTER);
	await waitFor('This chat could not be loaded: login_required');
	client.problem = undefined;
	await delay(5500);
	t.true(getFrame().includes('This chat could not be loaded'));
});

test('the live connection is tried again even if the list is there', async t => {
	const client = makeClient();
	client.isRealtimeLost = true;
	client.realtimeStatus = 'error';
	const {waitFor} = await open(t, client);
	await waitFor('hello from alice');
	await delay(5300);
	t.deepEqual(client.names(), ['retry']);

	// From here on it tries again on its own
	client.isRealtimeLost = false;
	client.setRealtimeStatus('connecting');
	await delay(5300);
	t.deepEqual(client.names(), ['retry']);
});

test('an attempt stops when the reason is another, and says so', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');
	client.problem = makeNetworkError();
	await press(ENTER);
	await waitFor('No connection: this chat will load on its own');
	client.problem = new Error('login_required');
	await delay(5000);
	await waitFor('This chat could not be loaded: login_required');
	await waitFor('Press Esc and open it again');

	// The others have nothing to do with it
	client.problem = undefined;
	await press(ESCAPE);
	t.false(getFrame().includes('login_required'));
	await press('j', ENTER);
	await waitFor('hello from bob');
	t.false(getFrame().includes('login_required'));
});

test('two attempts never wait for an answer together', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	client.problem = makeNetworkError();
	await press(ENTER);
	await waitFor('No connection: this chat will load on its own');

	client.problem = undefined;
	const {gate, open: answer} = makeGate();
	client.delays['alice'] = gate;
	const before = client.messageRequests;
	await delay(5200);
	t.is(client.messageRequests, before + 1);
	client.setRealtimeStatus('connecting');
	await delay(5300);
	t.is(client.messageRequests, before + 1);
	answer();
	await waitFor('hello from alice');
});

test('why the live connection dropped is told once', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');
	client.setRealtimeStatus('disconnected', 'The computer was asleep');
	await waitFor('The computer was asleep');
	client.setRealtimeStatus('disconnected', 'No connection: no VPN');
	await waitFor('No connection: no VPN');
	await press('u');
	await waitFor('Marked as read');
	for (const reason of ['No connection: no VPN', 'The computer was asleep']) {
		client.setRealtimeStatus('connecting');
		client.setRealtimeStatus('disconnected', reason);
	}

	await delay(100);
	t.true(getFrame().includes('Marked as read'));
	client.setRealtimeStatus('connected');
	await waitFor('Connected again');
});

test('the reasons are in words, whatever the library gives', t => {
	const reset = Object.assign(new Error('x'), {code: 'ECONNRESET'});
	t.is(describeDrop(reset), 'The connection to Instagram was interrupted');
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
		t.is(describeDrop(reason), 'The connection to Instagram was interrupted');
	}
});

test('a chat that did not load says so also if something arrives', async t => {
	const client = makeClient();
	const {waitFor, press} = await open(t, client);
	await waitFor('hello from alice');
	const {gate, open: answer} = makeGate();
	client.delays['alice'] = gate;
	await press(ENTER);
	await waitFor('Loading messages');
	client.emit('message', makeMessage('alice', 'news'));
	await waitFor('news');
	client.problem = new Error('login_required');
	answer();
	await waitFor('This chat could not be loaded: login_required');
	await waitFor('news');
	t.deepEqual(client.names(), []);
});

test('an attempt for another chat has nothing to do with this one', async t => {
	const client = makeClient();
	const {waitFor, press, getFrame} = await open(t, client);
	await waitFor('hello from alice');
	client.problem = makeNetworkError();
	await press(ENTER);
	await waitFor('No connection: this chat will load on its own');
	const {gate, open: answer} = makeGate();
	client.delays['alice'] = gate;
	const before = client.messageRequests;
	await delay(5200);
	t.is(client.messageRequests, before + 1);

	await press(ESCAPE, 'j', ENTER);
	await waitFor(/^bob [^]*No connection: this chat will load on its own/);
	client.problem = new Error('login_required');
	answer();
	await delay(100);
	client.problem = undefined;
	t.false(getFrame().includes('login_required'));
	await delay(5000);
	await waitFor('hello from bob');
});
