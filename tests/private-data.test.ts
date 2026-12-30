/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import fs from 'node:fs/promises';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, {type ExecutionContext} from 'ava';
import debugModule from 'debug';
import {Jimp} from 'jimp';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {InstagramClient} = await import('../source/client.js');
const {getLogger, hideAnswers} = await import('../source/utils/logger.js');
const {downloadMedia} = await import('../source/utils/media-download.js');
const {resolveThread} = await import('../source/utils/one-turn.js');

/** Where private things must not go: to other servers, chats and files */
const listen = async (t: ExecutionContext, answer: http.RequestListener) => {
	const server = http.createServer(answer);
	await new Promise<void>(resolve => {
		server.listen(0, '127.0.0.1', resolve);
	});
	t.teardown(() => {
		server.closeAllConnections();
		server.close();
	});
	const {port} = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}/`;
};

test('the session key does not follow a redirect', async t => {
	const reached: unknown[] = [];
	const other = await listen(t, (request, response) => {
		reached.push(request.headers.authorization);
		response.end('{"status":"ok"}');
	});
	const first = await listen(t, (_request, response) => {
		response.writeHead(307, {location: other}).end();
	});

	const client = new InstagramClient('someone');
	const {ig} = client as unknown as {
		ig: {
			state: {generateDevice: (seed: string) => void; authorization: string};
			request: {send: (options: Record<string, unknown>) => Promise<unknown>};
		};
	};
	ig.state.generateDevice('someone');
	ig.state.authorization = 'Bearer IGT:2:e30=';
	for (const method of ['GET', 'POST']) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await t.throwsAsync(ig.request.send({baseUrl: first, url: '/x', method}));
	}

	t.deepEqual(reached, []);
});

test('a video is downloaded once, however many times it plays', async t => {
	let count = 0;
	const address = await listen(t, (request, response) => {
		count++;
		if (request.url === '/gone') {
			response.writeHead(403).end();
			return;
		}

		response.write('first ');
		setTimeout(() => {
			response.end('second');
		}, 50);
	});
	const play = async (media: ReturnType<typeof downloadMedia>) => {
		let text = '';
		for await (const chunk of media.read()) {
			text += new TextDecoder().decode(chunk);
		}

		return text;
	};

	const media = downloadMedia(address);
	t.deepEqual(await Promise.all([play(media), play(media)]), [
		'first second',
		'first second',
	]);
	t.is(await play(media), 'first second');
	t.is(count, 1);

	const gone = downloadMedia(`${address}gone`);
	await t.throwsAsync(play(gone), {message: /did not give the media \(403\)/});

	const silent = await listen(t, (_request, response) => {
		response.write('first');
	});
	await t.throwsAsync(play(downloadMedia(silent, {maxSilence: 100})), {
		message: /stopped sending/,
	});
});

test('what is sent goes only to who was named', async t => {
	const makeChat = (
		id: string,
		title: string,
		usernames = ['alice', 'bob'],
		isGroup = true,
	) => ({
		thread: {
			id,
			title,
			users: usernames.map(username => ({username})),
			isGroup,
		},
	});
	const client = {
		found: [makeChat('1', 'Alice and friends')],
		async searchThreadByUsername(): Promise<unknown[]> {
			return [];
		},
		async searchThreadsByTitle(): Promise<unknown[]> {
			return this.found;
		},
		async ensureThread() {
			throw new Error('Too slow');
		},
	};
	const resolve = async (query: string, isExact: boolean): Promise<string> => {
		const {threadId} = await resolveThread(client as never, query, {isExact});
		return threadId;
	};

	await t.throwsAsync(resolve('alice', true), {
		message:
			/No chat is called exactly "alice". Similar ones: Alice and friends/,
	});
	t.is(await resolve('alice and friends', true), '1');
	// Reading the wrong one does no harm
	t.is(await resolve('alice', false), '1');

	client.found.push(makeChat('2', 'Alice and friends'));
	await t.throwsAsync(resolve('Alice and friends', true), {
		message: /More than one chat/,
	});

	// Not found by the search does not mean that the person is not there
	client.found = [makeChat('5', 'alice')];
	await t.throwsAsync(resolve('alice', true), {message: /use its ID: 5$/});
	// A group left with one person is still a group
	client.found.push(makeChat('7', 'alice team', ['alice']));
	await t.throwsAsync(resolve('alice', true), {message: /use its ID: 5$/});
	client.found.push(makeChat('6', 'Alice Smith', ['alice'], false));
	t.is(await resolve('Alice', true), '6');

	// Not knowing who it is, a chat with that very title may be another one
	client.found = [makeChat('3', 'alice')];
	client.searchThreadByUsername = async () => {
		throw new Error('No connection');
	};

	await t.throwsAsync(resolve('alice', true), {message: 'No connection'});
	t.is(await resolve('alice', false), '3');
	client.searchThreadByUsername = async () => [
		{thread: {id: 'PENDING_42', users: [{pk: '42'}]}},
	];
	await t.throwsAsync(resolve('alice', true), {message: 'Too slow'});
});

test('nothing goes to who has only asked to write', async t => {
	const client = new InstagramClient('someone');
	const {ig} = client as unknown as {ig: {state: Record<string, unknown>}};
	Object.defineProperty(ig.state, 'cookieUserId', {value: '1001'});
	Object.defineProperty(ig, 'directThread', {
		value: {
			getByParticipants: async () => ({
				thread: {thread_id: '9', pending: true, users: [], items: []},
			}),
		},
	});
	const {id, isRequest} = await client.ensureThread('42');
	t.is(id, '9');
	t.true(isRequest);
	await t.throwsAsync(client.sendMessage(id, 'hi'), {message: /:accept/});
	await t.throwsAsync(client.sendPhoto(id, 'a.png'), {message: /:accept/});
});

test('a request that was accepted stays so, whatever an older answer says', async t => {
	const client = new InstagramClient('someone');
	const {ig} = client as unknown as {
		ig: {state: Record<string, unknown>; request: Record<string, unknown>};
	};
	Object.defineProperty(ig.state, 'cookieUserId', {value: '1001'});
	Object.defineProperty(ig.state, 'cookieCsrfToken', {value: 'token'});
	let answer = () => {};
	const gate = new Promise<void>(resolve => {
		answer = resolve;
	});
	ig.request['send'] = async ({url}: {url: string}) => {
		if (!url.includes('pending_inbox')) return {body: {}};
		await gate;
		const threads = [{thread_id: '9', pending: true, users: [], items: []}];
		return {body: {inbox: {threads, has_older: false}}};
	};

	const loading = client.getThreads(false, 'requests');
	await client.acceptRequest('9');
	answer();
	const {threads: loaded} = await loading;
	t.is(loaded[0]!.id, '9');
	await t.notThrowsAsync(client.markThreadAsUnread('9'));
});

test('a photo that may have arrived is sent again with the same number', async t => {
	const client = new InstagramClient('someone');
	const {ig} = client as unknown as {
		ig: {
			state: {generateDevice: (seed: string) => void; authorization: string};
			request: Record<string, unknown>;
		};
	};
	ig.state.generateDevice('someone');
	ig.state.authorization = 'Bearer IGT:2:e30=';
	Object.defineProperty(ig.state, 'cookieUserId', {value: '1001'});
	const numbers: unknown[] = [];
	let isLost = true;
	ig.request['faultTolerantRequest'] = async () => ({
		statusCode: 200,
		body: {media_id: '1'},
	});
	ig.request['send'] = async ({form}: {form: Record<string, unknown>}) => {
		numbers.push(form['client_context']);
		if (isLost) throw new Error('ESOCKETTIMEDOUT');
		return {body: {payload: {item_id: '2'}}};
	};

	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'instagram-cli-'));
	t.teardown(async () => fs.rm(directory, {recursive: true}));
	const file = path.join(directory, 'a.png');
	const picture: Uint8Array = await new Jimp({
		width: 4,
		height: 4,
		color: 0xff_00_00_ff,
	}).getBuffer('image/png');
	await fs.writeFile(file, picture);
	const send = async () => client.sendPhoto('7', file);
	await t.throwsAsync(send, {message: /may have been sent/});
	await t.throwsAsync(send, {message: /may have been sent/});
	isLost = false;
	t.is(await send(), '2');
	t.is(new Set(numbers).size, 1);

	// Now it is there: asked again, it is another one
	await send();
	t.is(new Set(numbers).size, 2);
});

test('the logs keep the reason of an error, not the answer', t => {
	t.is(
		hideAnswers(
			'ig:request Request GET /api/v1/x/ failed: {"message":"login_required","user":{"name":"alice"}}',
		),
		'ig:request Request GET /api/v1/x/ failed: login_required',
	);
	t.is(
		hideAnswers('Request GET /api/v1/x/ failed: <html>\nalice</html>'),
		'Request GET /api/v1/x/ failed: (answer not kept)',
	);
	const plain = 'Requesting POST /api/v1/direct_v2/inbox/';
	t.is(hideAnswers(plain), plain);

	// Whoever writes them, also inside an error
	const logger = getLogger();
	const search = 'GET /api/v1/users/search/?q=alice&count=30 - 400';
	logger.error(search, 'Client', new Error(search));
	const written = JSON.stringify(logger.getBufferedLogs().at(-1));
	t.true(written.includes('/users/search/?... - 400'));
	t.false(written.includes('alice'));

	const receipt =
		'POST /api/v1/direct_v2/threads/340282/items/31415_9/seen/ - 404';
	logger.error(receipt, 'Client', new Error(receipt));
	const receiptEntry = JSON.stringify(logger.getBufferedLogs().at(-1));
	t.true(receiptEntry.includes('/direct_v2/threads/#/items/#/seen/ - 404'));
	t.notRegex(receiptEntry, /340282|31415/);
	logger.info('POST /api/v1/direct_v2/threads/broadcast/text/');
	t.regex(logger.getBufferedLogs().at(-1)!.message, /threads\/broadcast\/text/);
	logger.warn('GET https://x.example/a/b?token=secret failed');
	t.regex(logger.getBufferedLogs().at(-1)!.message, /a\/b\?\.{3} failed/);
	logger.warn('GET /api/v1/users/alice/usernameinfo/ - 404');
	t.regex(logger.getBufferedLogs().at(-1)!.message, /users\/#\/usernameinfo/);
	logger.error('Playback failed: no sound');
	t.is(logger.getBufferedLogs().at(-1)!.message, 'Playback failed: no sound');
});

test('what the live connection says of the user is not logged', t => {
	const enabled = debugModule.disable();
	t.teardown(() => {
		debugModule.enable(enabled);
	});
	getLogger().enableVerbose();
	t.true(debugModule.enabled('ig:request'));
	for (const name of ['realtime', 'realtime:message', 'realtime:direct']) {
		t.false(debugModule.enabled(`ig:mqtt:${name}`));
	}
});
