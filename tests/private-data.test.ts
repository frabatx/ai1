/* eslint-disable @typescript-eslint/no-unsafe-call */

import http from 'node:http';
import type {AddressInfo} from 'node:net';
import test, {type ExecutionContext} from 'ava';
import debugModule from 'debug';
import {Jimp} from 'jimp';
import type {MediaDownload} from '../source/media/media-download.js';
import {makeAccount, makeClient} from './_instagram.js';

const {captureLibraryLogs, hideAnswers} =
	await import('../source/connectors/instagram/library-logs.js');
const {fetchMedia} =
	await import('../source/connectors/instagram/media-server.js');
const {preparePhoto} = await import('../source/media/photo.js');
const {startDownload} = await import('../source/media/media-download.js');
const {createContextualLogger, getLogger} =
	await import('../source/utils/logger.js');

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

	const {ig} = makeAccount().account;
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
	const download = (from: string, maxSilence?: number) =>
		startDownload(signal => fetchMedia(from, signal), {maxSilence});
	const play = async (media: MediaDownload) => {
		let text = '';
		for await (const chunk of media.read()) {
			text += new TextDecoder().decode(chunk);
		}

		return text;
	};

	const media = download(address);
	t.deepEqual(await Promise.all([play(media), play(media)]), [
		'first second',
		'first second',
	]);
	t.is(await play(media), 'first second');
	t.is(count, 1);

	const gone = download(`${address}gone`);
	await t.throwsAsync(play(gone), {message: /did not give the media \(403\)/});

	const silent = await listen(t, (_request, response) => {
		response.write('first');
	});
	await t.throwsAsync(play(download(silent, 100)), {
		message: /stopped coming/,
	});
});

test('nothing goes to who has only asked to write', async t => {
	const {client, ig} = makeClient();
	Object.defineProperty(ig, 'directThread', {
		value: {
			getByParticipants: async () => ({
				thread: {thread_id: '9', pending: true, users: [], items: []},
			}),
		},
	});
	const {id, isRequest} = await client.openPerson('42');
	t.is(id, '9');
	t.true(isRequest);
	const photo = {data: new Uint8Array(), width: 1, height: 1, sendingId: '1'};
	for (const send of [
		async () => client.sendText(id, 'hi'),
		async () => client.sendPhoto(id, photo, 'keep'),
		async () => client.sendVideo(id, photo.data),
		async () => client.sendReaction(id, '1', '❤️'),
		async () => client.markAsSeen(id, '1', false),
		async () => client.markAsOpened(id, '1', false),
	]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await t.throwsAsync(send, {message: /:accept/});
	}
});

test('a request that was accepted stays so, whatever an older answer says', async t => {
	const {client, ig} = makeClient();
	let answer = () => {};
	const gate = new Promise<void>(resolve => {
		answer = resolve;
	});
	ig['request']!['send'] = async ({url}: {url: string}) => {
		if (!url.includes('pending_inbox')) return {body: {}};
		await gate;
		const threads = [{thread_id: '9', pending: true, users: [], items: []}];
		return {body: {inbox: {threads, has_older: false}}};
	};

	const loading = client.getThreads('requests');
	await client.acceptRequest('9');
	answer();
	const {threads: loaded} = await loading;
	t.is(loaded[0]!.id, '9');
	await t.notThrowsAsync(client.markAsUnread('9'));
});

test('a photo that may have arrived is sent again with the same number', async t => {
	const {account, client, ig} = makeClient();
	account.ig.state.generateDevice('someone');
	account.ig.state.authorization = 'Bearer IGT:2:e30=';
	const numbers: unknown[] = [];
	let isLost = true;
	ig['request']!['faultTolerantRequest'] = async () => ({
		statusCode: 200,
		body: {media_id: '1'},
	});
	ig['request']!['send'] = async ({form}: {form: Record<string, unknown>}) => {
		numbers.push(form['client_context']);
		if (isLost) throw new Error('ESOCKETTIMEDOUT');
		return {body: {payload: {item_id: '2'}}};
	};

	const picture: Uint8Array = await new Jimp({
		width: 4,
		height: 4,
		color: 0xff_00_00_ff,
	}).getBuffer('image/png');
	// Prepared again each time, as when it is pasted once more
	const send = async () =>
		client.sendPhoto('7', await preparePhoto(picture), 'keep');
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
	const logger = createContextualLogger('Client');
	const getLast = () => getLogger().getBufferedLogs().at(-1)!;
	const search = 'GET /api/v1/users/search/?q=alice&count=30 - 400';
	logger.error(search, new Error(search));
	const written = JSON.stringify(getLast());
	t.true(written.includes('/users/search/?... - 400'));
	t.false(written.includes('alice'));

	const receipt =
		'POST /api/v1/direct_v2/threads/340282/items/31415_9/seen/ - 404';
	logger.error(receipt, new Error(receipt));
	const receiptEntry = JSON.stringify(getLast());
	t.true(receiptEntry.includes('/direct_v2/threads/#/items/#/seen/ - 404'));
	t.notRegex(receiptEntry, /340282|31415/);
	logger.info('POST /api/v1/direct_v2/threads/broadcast/text/');
	t.regex(getLast().message, /threads\/broadcast\/text/);
	logger.warn('GET https://x.example/a/b?token=secret failed');
	t.regex(getLast().message, /a\/b\?\.{3} failed/);
	logger.warn('GET /api/v1/users/alice/usernameinfo/ - 404');
	t.regex(getLast().message, /users\/#\/usernameinfo/);
	logger.error('Playback failed: no sound');
	t.is(getLast().message, 'Playback failed: no sound');
});

test('what the live connection says of the user is not logged', t => {
	const enabled = debugModule.disable();
	t.teardown(() => {
		debugModule.enable(enabled);
	});
	captureLibraryLogs('ig:*,ink:*');
	t.true(debugModule.enabled('ig:request'));
	for (const name of ['realtime', 'realtime:message', 'realtime:direct']) {
		t.false(debugModule.enabled(`ig:mqtt:${name}`));
	}
});
