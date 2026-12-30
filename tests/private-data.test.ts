/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs/promises';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import process from 'node:process';
import {setTimeout as wait} from 'node:timers/promises';
import test, {type ExecutionContext} from 'ava';
import debugModule from 'debug';
import {Jimp} from 'jimp';
import type {Message} from '../source/chat/types.js';
import type {MediaDownload} from '../source/media/media-download.js';
import {makeMessage} from './_fake-chat.js';
import {CDN, makeAccount, makeClient, replaceCdn} from './_instagram.js';

const {captureLibraryLogs, describeRequest} =
	await import('../source/connectors/instagram/library-logs.js');
const {fetchMedia} =
	await import('../source/connectors/instagram/media-server.js');
const {preparePhoto} = await import('../source/media/photo.js');
const {startDownload} = await import('../source/media/media-download.js');
const {createContextualLogger, getLogger} =
	await import('../source/utils/logger.js');

const page = {limit: 30};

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

test('Instagram keeps cookies across requests within one account only', async t => {
	const cookies: Array<string | undefined> = [];
	const server = await listen(t, (request, response) => {
		cookies.push(request.headers.cookie);
		response.setHeader('Set-Cookie', 'example=one; Path=/; HttpOnly');
		response.end('{"status":"ok"}');
	});

	const first = makeAccount().account.ig;
	const second = makeAccount().account.ig;
	first.state.generateDevice('first');
	second.state.generateDevice('second');
	const options = {baseUrl: server, url: '/x', method: 'GET'};
	await first.request.send({...options});
	await first.request.send({...options});
	await second.request.send({...options});
	t.deepEqual(cookies, [undefined, 'example=one', undefined]);
});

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

test.serial('no proxy is asked, not even the one of the computer', async t => {
	let count = 0;
	const proxy = await listen(t, (_request, response) => {
		count++;
		response.end('{}');
	});
	const server = await listen(t, (_request, response) => {
		response.end('{"status":"ok"}');
	});
	const names = ['http_proxy', 'HTTP_PROXY'];
	const before = {...process.env};
	t.teardown(() => {
		process.env = before;
	});
	for (const name of names) process.env[name] = proxy;

	const {ig} = makeAccount().account;
	ig.state.generateDevice('someone');
	await ig.request.send({baseUrl: server, url: '/x', method: 'GET'});
	t.is(count, 0);
});

test.serial('media comes only from where it should', async t => {
	const other = await listen(t, (_request, response) => {
		response.end('private');
	});
	const load = async (address: string) => {
		const chunks = fetchMedia(address, new AbortController().signal);
		for await (const chunk of chunks) t.fail(`${chunk.length} bytes`);
	};

	for (const address of [
		other,
		'https://example.com/a',
		'http://scontent.cdninstagram.com/a',
		'https://someone@scontent.cdninstagram.com/a',
		'https://scontent.cdninstagram.com:8443/a',
	]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await t.throwsAsync(load(address), {message: /not on a server/});
	}

	const first = await listen(t, (_request, response) => {
		response.writeHead(302, {location: other}).end();
	});
	replaceCdn(t, first);
	await t.throwsAsync(load(`${CDN}a`));
});

test.serial(
	'a video is downloaded once, however many times it plays',
	async t => {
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

		replaceCdn(t, address);
		const media = download(CDN);
		t.deepEqual(await Promise.all([play(media), play(media)]), [
			'first second',
			'first second',
		]);
		t.is(await play(media), 'first second');
		t.is(count, 1);

		const gone = download(`${CDN}gone`);
		await t.throwsAsync(play(gone), {
			message: /did not give the media \(403\)/,
		});

		const silent = await listen(t, (_request, response) => {
			response.write('first');
		});
		replaceCdn(t, silent);
		await t.throwsAsync(play(download(CDN, 100)), {
			message: /stopped coming/,
		});
	},
);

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
	const size = {data: new Uint8Array(), width: 1, height: 1, sendingId: '1'};
	const photo = {kind: 'photo', ...size} as const;
	const video = {kind: 'video', durationMs: 1, ...size} as const;
	for (const send of [
		async () => client.sendText(id, 'hi', {sendingId: '1'}),
		async () => client.sendMedia(id, [photo], 'keep'),
		async () => client.sendMedia(id, [video], 'keep'),
		async () => client.sendReaction(id, '1', '❤️'),
		async () => client.markAsSeen(id, '1', false),
		async () => client.markAsOpened(id, '1', false),
	]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await t.throwsAsync(send, {message: /:accept/});
	}
});

test('a request is one whichever list it comes from', async t => {
	const {client, ig} = makeClient();
	let isPending: boolean | undefined = true;
	ig['request']!['send'] = async () => ({
		body: {
			inbox: {
				threads: [
					{thread_id: '9', thread_title: 'Someone', pending: isPending},
				],
			},
		},
	});
	const isRequest = async () => {
		const {threads} = await client.getThreads('primary', page);
		return threads[0]!.isRequest;
	};

	t.true(await isRequest());
	await t.throwsAsync(client.sendText('9', 'hi', {sendingId: '1'}), {
		message: /:accept/,
	});

	// An answer that does not say it changes nothing
	isPending = undefined;
	t.true(await isRequest());
	await t.throwsAsync(client.unsend('9', '1'), {message: /:accept/});

	// Accepted from the phone
	isPending = false;
	t.false(await isRequest());
	await t.notThrowsAsync(client.markAsUnread('9'));
});

test('chats and messages come all together, however few Instagram gives', async t => {
	const {client, ig} = makeClient();
	const asked: unknown[] = [];
	// Two at a time, up to the fifth
	ig['request']!['send'] = async ({qs, url}: Record<string, any>) => {
		asked.push(qs.limit);
		const start = Number(qs.cursor ?? 0);
		const numbers = [start, start + 1].filter(number => number < 5);
		const position = {
			has_older: start + 2 < 5,
			oldest_cursor: String(start + 2),
		};
		if ((url as string).includes('/threads/')) {
			const items = numbers.map(number => ({
				item_id: String(number),
				user_id: 1002,
				timestamp: String(10_000_000 - number * 1000),
				item_type: 'text',
				text: 'hello',
			}));
			return {body: {thread: {...position, items}}};
		}

		const threads = numbers.map(number => ({thread_id: String(number)}));
		return {body: {inbox: {...position, threads}}};
	};

	const first = await client.getMessages('7', {limit: 4});
	t.deepEqual(
		first.messages.map(({id}) => id),
		['3', '2', '1', '0'],
	);
	t.deepEqual(asked.splice(0), [4, 2]);
	const {messages, cursor} = await client.getMessages('7', {
		limit: 4,
		cursor: first.cursor,
	});
	t.is(messages.length, 1);
	t.is(cursor, undefined);
	asked.length = 0;

	const {threads, hasMore} = await client.getThreads('primary', {limit: 3});
	t.is(threads.length, 4);
	t.true(hasMore);
	t.deepEqual(asked, [3, 1]);
	const next = await client.getThreads('primary', {
		limit: 3,
		isNextPage: true,
	});
	t.deepEqual(
		next.threads.map(({id}) => id),
		['4'],
	);
	t.false(next.hasMore);
});

test('a dotted Instagram handle is sent as the selected username in a DM', async t => {
	const {client, ig} = makeClient();
	const users = client.getMentionUsers([
		{id: '1001', username: 'me', fullName: 'Me'},
		{id: '1002', username: 'example.it', fullName: 'Alice'},
	]);
	t.deepEqual(
		users.map(({id}) => id),
		['1002'],
	);
	let sent: unknown;
	ig['request']!['send'] = async ({form}: {form: unknown}) => {
		sent = form;
		return {body: {payload: {item_id: '1'}}};
	};

	await client.sendText('7', 'Hi @example.it', {
		sendingId: '1',
		mentions: [{userId: '1002', offset: 3, length: 11}],
	});
	t.like(sent, {text: 'Hi @example.it'});
});

test('what Instagram says of a text that was sent', async t => {
	const {client, ig} = makeClient();
	const forms: Array<Record<string, unknown>> = [];
	let answer: unknown;
	ig['request']!['send'] = async ({form}: {form: Record<string, unknown>}) => {
		forms.push(form);
		if (answer instanceof Error) throw answer;
		return {body: answer};
	};

	const original: Message = makeMessage('7', 'where?');
	const send = async (body: unknown, text = 'here') => {
		answer = body;
		return client.sendText('7', text, {sendingId: '1', replyTo: original});
	};

	t.is(await send({payload: {item_id: '1'}}), '1');
	t.is(await send({message_metadata: [{item_id: '2'}]}), '2');
	t.is(await send({payload: {item_id: '3'}}, 'https://example.com/a'), '3');
	t.is(forms[2]!['link_text'], 'https://example.com/a');
	for (const form of forms) t.is(form['replied_to_item_id'], original.id);

	// It could be there: sending it again is up to who can see the chat
	const lost = Object.assign(new Error('x'), {code: 'ECONNRESET'});
	for (const body of [{status: 'ok'}, undefined, lost]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await t.throwsAsync(send(body), {message: /may have been sent/});
	}

	const offline = Object.assign(new Error('x'), {code: 'ENOTFOUND'});
	await t.throwsAsync(send(offline), {is: offline});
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

	const loading = client.getThreads('requests', page);
	await client.acceptRequest('9');
	answer();
	const {threads: loaded} = await loading;
	t.is(loaded[0]!.id, '9');
	await t.notThrowsAsync(client.markAsUnread('9'));
});

test('an answer that comes late does not make a request less of one', async t => {
	const {client, ig} = makeClient();
	const getAnswer = (pending: unknown) => ({
		body: {
			inbox: {
				threads: [{thread_id: '9', thread_title: 'Someone', pending}],
				has_older: false,
			},
		},
	});
	const answers: Array<(value: unknown) => void> = [];
	ig['request']!['send'] = async () =>
		new Promise(resolve => {
			answers.push(resolve);
		});

	// In the same instant, for the clock
	const early = client.searchThreads('Someone');
	const late = client.getThreads('general', page);
	await wait(5);
	answers[1]!(getAnswer(true));
	await late;
	answers[0]!(getAnswer(false));
	const [found] = await early;
	t.true(found!.isRequest);

	// Something else than yes or no says nothing
	const strange = client.getThreads('general', page);
	await wait(5);
	answers[2]!(getAnswer(null));
	await strange;
	await t.throwsAsync(client.markAsSeen('9', '1', false), {
		message: /:accept/,
	});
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
	const send = async () => {
		const photo = await preparePhoto(picture);
		const [id] = await client.sendMedia('7', [photo], 'keep');
		return id;
	};

	await t.throwsAsync(send, {message: /may have been sent/});
	await t.throwsAsync(send, {message: /may have been sent/});
	isLost = false;
	t.is(await send(), '2');
	t.is(new Set(numbers).size, 1);

	// Now it is there: asked again, it is another one
	await send();
	t.is(new Set(numbers).size, 2);
});

test('of a request the logs say where it goes and why it was refused', t => {
	t.is(
		describeRequest('Requesting POST /api/v1/direct_v2/threads/12/items/3/'),
		'POST /api/v1/direct_v2/threads/#/items/#/',
	);
	t.is(
		describeRequest('Requesting GET https://i.instagram.com/api/v1/x/?q=zelda'),
		'GET /api/v1/x/',
	);
	t.is(
		describeRequest(
			'ig:request Request GET /api/v1/users/zelda/usernameinfo/ failed: {"message":"login_required","user":"zelda"}',
		),
		'GET /api/v1/users/#/usernameinfo/ failed: login_required',
	);
	for (const answer of [
		'<html>\nzelda</html>',
		'{"message":"Hi zelda"}',
		'{"item":{"message":"zelda_loves_link"}}',
	]) {
		t.is(
			describeRequest(`Request GET /api/v1/x/ failed: ${answer}`),
			'GET /api/v1/x/ failed: (answer not kept)',
		);
	}

	t.is(describeRequest('zelda has written to you'), undefined);
});

test.serial('nothing private ends in the files of the logs', async t => {
	const directory = path.join(process.env['XDG_STATE_HOME']!, 'ai1/logs');
	await fs.mkdir(directory, {recursive: true});
	const names = ['session-2020-01-31_09.log', 'session-notes.log', 'other.log'];
	for (const name of names) {
		const filePath = path.join(directory, name);
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await fs.writeFile(filePath, '');
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await fs.utimes(filePath, 1, 1);
	}

	await getLogger().initialize();
	const filePath = getLogger().getLogFilePath();
	// Only the old ones of the app are removed
	const left = await fs.readdir(directory);
	t.deepEqual(left.sort(), ['other.log', 'session-notes.log']);

	const cause: Error = Object.assign(new TypeError('zelda'), {
		name: 'zelda',
		code: 'ECONNRESET',
	});
	// They can go around in circles
	cause.cause = cause;
	const problem = Object.assign(new Error('zelda wrote this'), {
		name: 'zelda',
		code: 'ERR_ZELDA',
		status: 'zelda',
		stack: 'zelda',
		response: {statusCode: 400, body: {user: 'zelda'}},
		cause,
	});
	const logger = createContextualLogger('Test');
	for (const error of [problem, 'zelda', {name: 'zelda'}, ['zelda']]) {
		logger.error('It failed', error);
	}

	const enabled = debugModule.disable();
	const realLog = debugModule.log;
	t.teardown(() => {
		debugModule.enable(enabled);
		debugModule.log = realLog;
	});
	captureLibraryLogs();
	debugModule('ig:request')('Requesting GET /api/v1/users/search/?q=zelda');
	for (const name of ['ig:state', 'ig:mqtt:realtime', 'ig:mqtt:realtime:x']) {
		debugModule(name)('zelda');
	}

	const {client, ig} = makeClient();
	ig['request']!['send'] = async () => {
		throw problem;
	};

	await Promise.allSettled([
		client.sendText('zelda', 'zelda', {sendingId: '1'}),
		client.getThreads('primary', page),
		client.searchPeople('zelda'),
		client.getMessages('zelda', page),
		client.markAsUnread('zelda'),
	]);

	logger.info('The end');
	let written = '';
	while (!written.includes('The end')) {
		// eslint-disable-next-line no-await-in-loop -- wait and look again
		written = await fs.readFile(filePath, 'utf8').catch(() => '');
	}

	t.regex(
		written,
		/ERROR \[Test]: It failed: Error 400, because of TypeError ECONNRESET(?:, because of TypeError ECONNRESET)*\n/,
	);
	t.regex(written, /GET \/api\/v1\/users\/#\/\n/);
	t.regex(written, /\[InstagramClient]: Failed to /);
	t.notRegex(written, /zelda/i);
	const {mode} = await fs.stat(filePath);
	t.is(mode & 0o777, 0o600);
});

test('a video is never sent as if it disappeared', async t => {
	const {client, ig} = makeClient();
	ig['request']!['send'] = async () => {
		throw new Error('Something left');
	};

	const size = {data: new Uint8Array(), width: 1, height: 1, sendingId: '1'};
	const photo = {kind: 'photo', ...size} as const;
	const video = {kind: 'video', durationMs: 1, ...size} as const;
	// Not even what goes with it, and could disappear
	await t.throwsAsync(client.sendMedia('7', [photo, video], 'once'), {
		message: 'On Instagram a video cannot disappear',
	});
});
