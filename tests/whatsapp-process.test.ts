/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import {Buffer} from 'node:buffer';
import {EventEmitter, once} from 'node:events';
import fs from 'node:fs/promises';
import net, {type AddressInfo} from 'node:net';
import path from 'node:path';
import test from 'ava';
import * as esbuild from 'esbuild';
import type {Message} from '../source/chat/types.js';
import {dataDir} from './_temporary-home.js';
import {skipWaits} from './_whatsapp.js';
import {FakeProcess, makeStarter, until} from './_whatsapp-process.js';

const {startProcess, WorkerProcess} =
	await import('../source/connectors/whatsapp/worker-process.js');
const {parseLiveEvent} =
	await import('../source/connectors/whatsapp/protocol.js');
type Options = ConstructorParameters<typeof WorkerProcess>[0];

const WORKER = 'connectors/whatsapp/worker';
let folder = '';

test.before(async () => {
	// Where the libraries are found, as in the app that is installed
	await fs.mkdir('node_modules/.cache', {recursive: true});
	folder = await fs.realpath(
		await fs.mkdtemp(path.resolve('node_modules/.cache/ai1-whatsapp-')),
	);
	await esbuild.build({
		entryPoints: [`source/${WORKER}/main.ts`, `source/${WORKER}/network.ts`],
		bundle: true,
		splitting: true,
		platform: 'node',
		format: 'esm',
		outdir: folder,
		outbase: 'source',
		packages: 'external',
	});
});

test.after.always(async () => {
	if (folder) await fs.rm(folder, {recursive: true, force: true});
});

/** Runs some code with what the real process can do, and says how it went */
async function runApart(name: string, code: string): Promise<unknown> {
	const entry = path.join(folder, `${name}.js`);
	await fs.writeFile(entry, code);
	const child = startProcess({entry, folders: [folder]});
	const [answer] = (await Promise.race([
		once(child, 'message'),
		once(child, 'exit').then(([exitCode]) => [`ended: ${String(exitCode)}`]),
	])) as [unknown];
	child.kill('SIGKILL');
	return answer;
}

test.serial(
	'the real process starts with only its own code to read',
	async t => {
		// It connects only when it is told to start: here it never is
		const child = startProcess({
			entry: path.join(folder, WORKER, 'main.js'),
			folders: [folder],
		});
		const [answer] = (await once(child, 'message')) as [unknown];
		t.deepEqual(answer, {type: 'ready'});
		// The health check stays local, even without loading an account.
		const response = once(child, 'message');
		child.send({type: 'ping'});
		const [pong] = await response;
		t.deepEqual(pong, {type: 'pong'});
		// Without the app it ends too
		const ended = once(child, 'exit');
		child.disconnect();
		t.deepEqual(await ended, [0, null]);
	},
);

test.serial(
	'the library is there only once the network is guarded',
	async t => {
		// Wherever the pieces of the process are, this one is found first
		const place = path.join(folder, 'node_modules/baileys');
		await fs.mkdir(place, {recursive: true});
		const real = import.meta.resolve('baileys');
		await fs.writeFile(
			path.join(place, 'package.json'),
			JSON.stringify({type: 'module', exports: './index.js'}),
		);
		// As soon as it is loaded it tries to go somewhere else
		await fs.writeFile(
			path.join(place, 'index.js'),
			`
import net from 'node:net';
export * from ${JSON.stringify(real)};
const socket = net.connect(9, '127.0.0.1');
socket.once('error', error => process.send({type: 'tried', code: error.code}));
`,
		);
		t.teardown(async () => fs.rm(place, {recursive: true}));
		const child = startProcess({
			entry: path.join(folder, WORKER, 'main.js'),
			folders: [folder],
		});
		const code = await new Promise(resolve => {
			child.on('message', (message: {type: string; code?: string}) => {
				if (message.type !== 'ready') resolve(message.code);
			});
			child.once('exit', resolve);
		});
		child.kill('SIGKILL');
		t.is(code, 'ERR_UNKNOWN_SERVER');
	},
);

test('it cannot read files, write, or start anything', async t => {
	await fs.mkdir(dataDir, {recursive: true});
	const secret = path.join(dataDir, 'secret');
	await fs.writeFile(secret, 'secret');
	const denied = 'ERR_ACCESS_DENIED';
	const answer = await runApart(
		'permissions',
		`
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {createRequire} from 'node:module';
const attempt = work => {
	try {
		work();
		return 'done';
	} catch (error) {
		return error.code;
	}
};
process.send({
	read: attempt(() => fs.readFileSync(${JSON.stringify(secret)})),
	list: attempt(() => fs.readdirSync(${JSON.stringify(path.dirname(folder))} + '/../..')),
	source: attempt(() => fs.readFileSync(${JSON.stringify(path.resolve('source/cli.ts'))})),
	write: attempt(() => fs.writeFileSync(${JSON.stringify(path.join(folder, 'new'))}, 'x')),
	temporary: attempt(() => fs.writeFileSync('/tmp/ai1-made-up', 'x')),
	spawn: attempt(() => { const {error} = spawnSync('ls'); if (error) throw error; }),
	thread: attempt(() => new Worker('1', {eval: true})),
	addon: attempt(() => process.dlopen({exports: {}}, '/made-up.node')),
	environment: Object.keys(process.env).filter(name => name !== 'NODE_CHANNEL_FD' && name !== 'NODE_CHANNEL_SERIALIZATION_MODE' && !name.startsWith('__CF')),
});
`,
	);
	t.like(answer, {
		read: denied,
		list: denied,
		source: denied,
		write: denied,
		temporary: denied,
		spawn: denied,
		thread: denied,
		environment: [],
	});
	t.not((answer as {addon: string}).addon, 'done');
});

test('it reaches only the servers of WhatsApp', async t => {
	let count = 0;
	const server = net.createServer(socket => {
		count++;
		socket.destroy();
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const {port} = server.address() as AddressInfo;
	const answer = await runApart(
		'servers',
		`
import net from 'node:net';
import tls from 'node:tls';
import https from 'node:https';
import {guardNetwork} from './${WORKER}/network.js';
guardNetwork();
const wait = emitter => new Promise(resolve => {
	emitter.once('error', error => resolve(error.code));
	emitter.once('connect', () => resolve('connected'));
	emitter.once('response', () => resolve('connected'));
});
const getCode = async work => {
	try {
		await work();
		return 'done';
	} catch (error) {
		return error.code ?? error.cause?.code;
	}
};
process.send([
	await wait(net.connect(${port}, '127.0.0.1')),
	await wait(net.connect({port: ${port}, host: 'web.whatsapp.com'})),
	await wait(net.connect({path: '/tmp/made-up.sock'})),
	await wait(tls.connect({port: 443, host: 'example.com'})),
	await wait(tls.connect({port: 443, host: 'whatsapp.com.example.com'})),
	await wait(https.get('https://example.com/')),
	await getCode(() => fetch('https://example.com/')),
	await getCode(() => fetch('http://127.0.0.1:${port}/')),
]);
`,
	);
	t.deepEqual(
		answer,
		Array.from({length: 8}, () => 'ERR_UNKNOWN_SERVER'),
	);
	t.is(count, 0);
	server.close();
});

function open(options: Partial<Options> = {}) {
	const {processes, options: starter, getLast} = makeStarter();
	const news: unknown[] = [];
	let goneCount = 0;
	const worker = new WorkerProcess({
		...starter,
		onNews(item) {
			news.push(item);
		},
		onGone() {
			goneCount++;
		},
		...options,
	});
	return {
		worker,
		news,
		processes,
		child: getLast(),
		getGoneCount: () => goneCount,
	};
}

test('it gets the keys only once it is ready', t => {
	const account = {credentials: 'c', chats: '[]', keys: []};
	const child = new FakeProcess();
	open({account, start: () => child as never});
	t.deepEqual(child.received, []);
	child.say({type: 'ready'});
	t.deepEqual(child.received, [{type: 'start', account}]);
});

test('an answer that is not as expected is an error, and texts are cleaned', async t => {
	const {worker, child} = open();
	const thread = {
		id: 'a@lid',
		title: 'An\u001B[2Jna\n',
		users: [],
		lastActivity: new Date(),
		unread: false,
		muted: false,
	};
	child.answers = {
		openPerson: thread,
		getThreads: {threads: [{...thread, id: 'a\u001B'}], hasMore: false},
	};
	const opened = await worker.call('openPerson', 'a@lid');
	t.false(opened.title.includes('\u001B'));
	t.false(opened.title.includes('\n'));
	await t.throwsAsync(
		worker.call('getThreads', 'chats', {limit: 1, isNextPage: false}),
		{message: /Could not read the WhatsApp response/},
	);
	// It has left, also if what comes back makes no sense
	child.answers['sendText'] = {id: 'A'};
	await t.throwsAsync(
		worker.call('sendText', 'a@lid', 'Hi', {sendingId: '1'}),
		{message: 'It may have been sent'},
	);
});

test('nothing that could draw on the screen comes through', t => {
	const base = {
		id: 'a@lid/A',
		timestamp: new Date(),
		userId: 'a@lid',
		username: 'Anna',
		isOutgoing: false,
		threadId: 'a@lid',
	};
	const text = {...base, itemType: 'text', text: 'Hi'};
	const parse = (value: unknown) =>
		parseLiveEvent('message', value)?.value as Message | undefined;
	const answering = (itemType: string) =>
		parse({
			...text,
			repliedTo: {id: 'a@lid/B', userId: 'a@lid', username: 'Anna', itemType},
		});
	const linking = (url: string) =>
		parse({...base, itemType: 'link', link: {url, text: 'Look'}});

	t.truthy(answering('voice'));
	t.truthy(linking('https://example.com/a?b=%07#c'));
	// Written as they are, not to have them in this file
	for (const code of [0x07, 0x1b, 0x0a, 0x9b, 0x20_2e]) {
		const character = String.fromCodePoint(code);
		t.is(answering(`text${character}`), undefined);
		const linked = linking(`https://example.com/${character}a`);
		// A new line is taken away, as browsers do
		const url = linked?.itemType === 'link' ? linked.link.url : undefined;
		t.is(url, character === '\n' ? 'https://example.com/a' : undefined);
	}

	t.is(answering('anything'), undefined);
	t.is(linking('https://example.com/a b'), undefined);
});

test('a process that says something else is stopped at once', async t => {
	const {worker, child, getGoneCount} = open();
	const text = worker.call('sendText', 'a@lid', 'Hi', {sendingId: '1'});
	const list = worker.call('searchThreads', 'x');
	child.say({type: 'open', path: '/etc/passwd'});
	t.true(child.isKilled);
	t.is(getGoneCount(), 1);
	// Nobody knows whether it left
	await t.throwsAsync(text, {message: 'It may have been sent'});
	await t.throwsAsync(list, {message: 'WhatsApp did not answer'});
	await t.throwsAsync(worker.call('searchThreads', 'x'), {
		message: /^Not connected/,
	});
	child.say({type: 'linked'});
	t.is(getGoneCount(), 1);
});

test('a process that crashes is told once, one that is stopped is not', async t => {
	const crashed = open();
	crashed.child.emit('error', new Error('Made up'));
	crashed.child.exit();
	t.is(crashed.getGoneCount(), 1);

	const stopped = open();
	const stopping = stopped.worker.stop();
	t.true(stopped.child.isKilled);
	stopped.child.exit();
	await stopping;
	t.is(stopped.getGoneCount(), 0);
});

test('one that has a problem is told only once it is really over', async t => {
	const {worker, child, getGoneCount} = open();
	child.isSlow = true;
	const text = worker.call('sendText', 'a@lid', 'Hi', {sendingId: '1'});
	child.emit('error', new Error('Made up'));
	// Another one now would use the same keys together with it
	t.true(child.isKilled);
	t.is(getGoneCount(), 0);
	// But nobody has to wait for it
	await t.throwsAsync(text, {message: 'It may have been sent'});
	child.exit();
	t.is(getGoneCount(), 1);

	const strange = open();
	strange.child.isSlow = true;
	strange.child.say({type: 'open', path: '/etc/passwd'});
	t.is(strange.getGoneCount(), 0);
	strange.child.exit();
	t.is(strange.getGoneCount(), 1);

	// One that did not even start says nothing else
	const missing = open();
	missing.child.isSlow = true;
	missing.child.pid = undefined;
	missing.child.emit('error', new Error('Made up'));
	t.is(missing.getGoneCount(), 1);
});

test.serial('without an answer nobody waits forever', async t => {
	const {worker, child} = open();
	child.say({type: 'ready'});
	skipWaits(t);
	await t.throwsAsync(worker.call('getMessage', 'a@lid', 'a@lid/A'), {
		message: 'WhatsApp did not answer',
	});
	await t.throwsAsync(
		worker.call('sendText', 'a@lid', 'Hi', {sendingId: '1'}),
		{
			message: 'It may have been sent',
		},
	);

	const pieces = worker.download('one', new AbortController().signal);
	await t.throwsAsync(pieces.next(), {message: 'WhatsApp did not answer'});
	t.is(child.received.at(-1)!.type, 'stop');
});

test('the pieces of a file, its end, and changing idea', async t => {
	const {worker, child} = open();
	const controller = new AbortController();
	const read = async (ref: string) => {
		const pieces: Uint8Array[] = [];
		for await (const piece of worker.download(ref, controller.signal)) {
			pieces.push(piece);
		}

		return Buffer.concat(pieces).toString();
	};

	const getId = () => {
		const message = child.received.findLast(({type}) => type === 'download');
		return message?.type === 'download' ? message.id : 0;
	};

	const whole = read('one');
	await until(() => getId() > 0);
	child.say({type: 'piece', id: getId(), data: new Uint8Array([72, 105])});
	child.say({type: 'piece', id: getId(), data: new Uint8Array([33])});
	child.say({type: 'end', id: getId()});
	t.is(await whole, 'Hi!');

	const first = getId();
	const failed = read('two');
	await until(() => getId() > first);
	child.say({type: 'end', id: getId(), code: 'media-gone'});
	await t.throwsAsync(failed, {message: /^WhatsApp no longer has it/});

	const second = getId();
	const stopped = read('three');
	await until(() => getId() > second);
	controller.abort();
	await stopped;
	t.deepEqual(child.received.at(-1), {type: 'stop', id: getId()});
});

test('one bad preview leaves the other chats and the affected chat visible', async t => {
	const {worker, child} = open();
	const good = {
		id: 'a@lid',
		title: 'A',
		users: [],
		lastActivity: new Date(),
		unread: false,
		muted: false,
	};
	const affected = {...good, id: 'b@lid', title: 'B', unread: true};
	child.answers = {
		getThreads: {
			threads: [good, {...affected, lastMessage: {id: 'bad'}}],
			hasMore: false,
		},
	};
	const list = await worker.call('getThreads', 'chats', {
		limit: 5,
		isNextPage: false,
	});
	t.deepEqual(list.threads, [good, affected]);
	t.true(list.isIncomplete);
});

test('one bad message leaves a visible gap instead of hiding the entire page', async t => {
	const {worker, child} = open();
	const first = {
		id: 'a@lid/A',
		threadId: 'a@lid',
		timestamp: new Date(),
		userId: 'a@lid',
		username: 'A',
		isOutgoing: false,
		itemType: 'text',
		text: 'First',
	};
	const last = {...first, id: 'a@lid/C', text: 'Last'};
	child.answers = {
		getMessages: {
			messages: [first, {...first, id: 'bad id'}, last],
			cursor: 'older',
		},
	};
	const page = await worker.call('getMessages', 'a@lid', {limit: 5});
	t.deepEqual(page, {
		messages: [first, last],
		isIncomplete: true,
		cursor: 'older',
	});
});

test.serial(
	'a timed out inbox probes the local worker before restarting it',
	async t => {
		skipWaits(t);
		const {worker, child, getGoneCount} = open();
		child.say({type: 'ready'});
		await t.throwsAsync(
			worker.call('getThreads', 'chats', {limit: 5, isNextPage: false}),
		);
		t.is(child.received.at(-1)?.type, 'ping');
		t.false(child.isKilled);
		child.say({type: 'pong'});
		await new Promise(resolve => {
			setTimeout(resolve, 50);
		});
		t.false(child.isKilled);

		await t.throwsAsync(
			worker.call('getThreads', 'chats', {limit: 5, isNextPage: false}),
		);
		await until(() => child.isKilled);
		t.is(getGoneCount(), 1);
	},
);

test.serial(
	'a late answer proves the worker is alive even if the request has expired',
	async t => {
		skipWaits(t);
		const {worker, child} = open();
		child.say({type: 'ready'});
		await t.throwsAsync(
			worker.call('getThreads', 'chats', {limit: 5, isNextPage: false}),
		);
		t.is(child.received.at(-1)?.type, 'ping');
		child.say({
			type: 'answer',
			id: child.getCall('getThreads')!.id,
			value: {threads: [], hasMore: false},
		});
		await new Promise(resolve => {
			setTimeout(resolve, 50);
		});
		t.false(child.isKilled);
	},
);

test.serial(
	'the video call engine loads under the normal worker restrictions',
	async t => {
		const result = await runApart(
			'voip',
			`
		import {guardNetwork} from './${WORKER}/network.js';
		guardNetwork();
		const lib=await import('baileys-voip');
		const engine=await import(new URL('wasm.js',import.meta.resolve('baileys-voip')));
		const wasm=await engine.loadEngine();
		process.send([typeof lib.createCallManager,typeof wasm.VoipEngine]);
	`,
		);
		t.deepEqual(result, ['function', 'function']);
	},
);

test('video calls reject stale events, and release capture if the worker goes away', async t => {
	const {worker, child} = open();
	const controller = new AbortController();
	const events: string[] = [];
	const send = worker.startVideo('1@lid', controller.signal, event =>
		events.push(String(event.kind)),
	);
	child.say({type: 'video', id: 1, event: {kind: 'ringing'}});
	controller.abort();
	send({kind: 'video', data: new Uint8Array(8)});
	const next = new AbortController();
	worker.startVideo('2@lid', next.signal, event =>
		events.push(String(event.kind)),
	);
	child.say({type: 'video', id: 1, event: {kind: 'connected'}});
	child.say({type: 'video', id: 2, event: {kind: 'ringing'}});
	child.exit();
	t.deepEqual(events, ['ringing', 'ringing', 'ended']);
	t.deepEqual(
		child.received.filter(m => m.type === 'video').map(m => m.event.kind),
		['start', 'stop', 'start'],
	);
	await worker.stop();
});

test('a WhatsApp video call keeps capture local until connected, respects mute and closes the relay', async t => {
	const {startVideoCall} =
		await import('../source/connectors/whatsapp/video-call.js');
	const {worker, child} = open();
	const controller = new AbortController();
	const {signal} = controller;
	let transmit!: (kind: 'audio' | 'video', data: Uint8Array) => void;
	let mute!: (muted: boolean) => Promise<void>;
	const events: string[] = [];
	await startVideoCall(
		worker,
		'2@lid',
		{
			signal,
			end() {
				controller.abort();
			},
			controls(fn) {
				mute = fn;
			},
			status(value) {
				events.push(value);
			},
			picture() {},
		},
		async () => async () => {
			events.push('relay');
			return {
				send() {
					events.push('packet');
				},
				close() {
					events.push('close');
				},
			};
		},
		async (_context, send) => {
			transmit = send;
			return {
				video() {
					events.push('picture');
				},
				audio() {
					events.push('sound');
				},
			};
		},
	);
	const say = (event: unknown) => {
		child.say({type: 'video', id: 1, event});
	};

	const endpoint = {
		ip: '127.0.0.1',
		port: 3478,
		iceUfrag: 'fake',
		icePwd: 'fake',
	};
	say({kind: 'dial', relay: 1, endpoint});
	t.deepEqual(events, []);
	say({kind: 'dial', relay: 2, endpoint: {...endpoint, ip: '31.13.70.1'}});
	await until(() =>
		child.received.some(m => m.type === 'video' && m.event.kind === 'open'),
	);
	const data = new Uint8Array([1, 2]);
	say({kind: 'packet', relay: 2, data});
	transmit('video', data);
	say({kind: 'ringing'});
	transmit('audio', data);
	say({kind: 'connected'});
	say({kind: 'audio', data});
	say({kind: 'video', data, rotation: 90});
	transmit('audio', data);
	await mute(true);
	transmit('audio', data);
	transmit('video', data);
	say({kind: 'ended'});
	transmit('video', data);
	t.true(signal.aborted);
	t.deepEqual(events, [
		'relay',
		'packet',
		'Ringing',
		'Connected',
		'sound',
		'picture',
		'close',
	]);
	t.deepEqual(
		child.received.filter(m => m.type === 'video').map(m => m.event.kind),
		['start', 'close', 'open', 'audio', 'mute', 'video', 'stop'],
	);
	await worker.stop();
});

test('WhatsApp only accepts the current private offer and withdraws it when answered elsewhere', async t => {
	const {Phone} = await import('../source/connectors/whatsapp/worker/phone.js');
	const events: unknown[] = [];
	const phone = new Phone(
		event => {
			events.push(event);
		},
		async () => {
			throw new Error('Unexpected dial');
		},
	);
	// eslint-disable-next-line unicorn/prefer-event-target -- Baileys sockets expose on and emit.
	const ev = new EventEmitter();
	const ringing = new Map<string, unknown>();
	// eslint-disable-next-line unicorn/prefer-event-target -- CallManager uses the Node event API.
	const manager = Object.assign(new EventEmitter(), {ringing});
	phone.attach(
		{ev} as never,
		() => 'Alice',
		() => manager as never,
	);
	let rejected = 0;
	const offer = {
		id: 'one',
		caller: '1@lid',
		isVideo: true,
		async reject() {
			rejected++;
		},
	};
	const ring = (value: typeof offer) => {
		ringing.set(value.id, value);
		manager.emit('incoming', value);
	};

	manager.emit('incoming', {...offer, isGroup: true});
	manager.emit('incoming', {...offer, silenceReason: 'busy'});
	t.deepEqual(events, []);
	ring(offer);
	manager.emit('endedElsewhere', 'one');
	t.is(phone.take(1, true), undefined);
	t.deepEqual(events, [
		{type: 'incoming', title: 'Alice', offerId: 1, video: true},
		{type: 'withdraw', offerId: 1},
	]);
	const voice = {...offer, id: 'two', isVideo: false};
	ring(voice);
	phone.decline(1);
	t.is(phone.take(2, true), undefined);
	t.is(phone.take(2, false)?.offer, voice as never);
	t.is(phone.take(2, false), undefined);
	t.is(rejected, 0);
	ring(offer);
	phone.decline(3);
	phone.decline(3);
	t.is(rejected, 1);
	ring(voice);
	ev.emit('connection.update', {connection: 'close'});
	t.is(phone.take(4, false), undefined);
	t.deepEqual(events.at(-1), {type: 'withdraw', offerId: 4});
});

test('answering WhatsApp without video never forwards camera samples', async t => {
	const {startVideoCall} =
		await import('../source/connectors/whatsapp/video-call.js');
	const {worker, child} = open();
	const controller = new AbortController();
	let capture!: (kind: 'audio' | 'video', data: Uint8Array) => void;
	await startVideoCall(
		worker,
		{offerId: 8, video: false},
		{
			signal: controller.signal,
			controls() {},
			picture() {
				t.fail();
			},
			status() {},
			end() {
				controller.abort();
			},
		},
		async () => async () => {
			throw new Error('Unexpected dial');
		},
		async (_context, send, video) => {
			t.false(video);
			capture = send;
			return {
				video() {
					t.fail();
				},
				audio() {},
			};
		},
	);
	child.say({type: 'video', id: 1, event: {kind: 'connected'}});
	capture('video', new Uint8Array(8));
	capture('audio', new Uint8Array(8));
	child.say({
		type: 'video',
		id: 1,
		event: {kind: 'video', data: new Uint8Array(8), rotation: 0},
	});
	controller.abort();
	worker.decline(9);
	const messages = child.received
		.filter(m => m.type === 'video')
		.map(m => m.event);
	t.deepEqual(messages[0], {kind: 'answer', offerId: 8, video: false});
	t.deepEqual(
		messages.map(event => event.kind),
		['answer', 'audio', 'stop'],
	);
	t.deepEqual(child.received.at(-1), {type: 'decline', offerId: 9});
	await worker.stop();
});

test('a late WhatsApp answer hangs up even if the user left during setup', async t => {
	const {MediaCall} =
		await import('../source/connectors/whatsapp/worker/video-call.js');
	const events: string[] = [];
	const accepting = Promise.withResolvers<void>();
	const accepted = Promise.withResolvers<void>();
	const call = new MediaCall(1, event => {
		events.push(String(event.kind));
	});
	const offer = {
		async accept({video}: {video: boolean}) {
			events.push(video ? 'video' : 'audio');
			accepting.resolve();
			await accepted.promise;
			return {
				async hangup() {
					events.push('hang up');
				},
			};
		},
	};
	const starting = call.start({} as never, {
		offer: offer as never,
		video: false,
	});
	await accepting.promise;
	call.receive({kind: 'stop'});
	accepted.resolve();
	await starting;
	t.deepEqual(events, ['audio', 'ended', 'hang up']);
});
