/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'ava';
import {Jimp} from 'jimp';
import {fetchMedia} from '../source/connectors/instagram/media-server.js';
import {startDownload} from '../source/media/media-download.js';
import {prepareMedia, type ViewOnceOptions} from '../source/chat/view-once.js';
import {addViewNumbers, resolveViewable} from '../source/chat/viewable.js';
import type {Message, ViewOnceMessage} from '../source/chat/types.js';
import {CDN, replaceCdn} from './_instagram.js';

const oldAddress = 'https://cdn.example/a.jpg';
const viewOnce: ViewOnceMessage = {
	id: '1',
	timestamp: new Date(),
	userId: '2',
	username: 'bob',
	isOutgoing: false,
	threadId: 't',
	itemType: 'view_once',
	viewMode: 'once',
	mediaKind: 'photo',
	openCount: 0,
	media: {
		id: 'm',
		kind: 'photo',
		photos: [{ref: oldAddress, width: 10, height: 20}],
		videos: [],
	},
};

type Changes = {
	/** Instagram cannot be told */
	readonly fails?: boolean;
	/** The message as Instagram has it now */
	readonly latest?: Message | Error;
};

const makeConnector = (
	calls: string[],
	{fails = false, latest}: Changes = {},
) => ({
	getService: () => ({
		id: 'service',
		name: 'The service',
		shortName: 'TS',
		colors: ['#ff0000'] as const,
	}),
	async getMessage() {
		calls.push('asked again');
		if (latest instanceof Error) throw latest;
		return latest;
	},
	async getPost() {
		return undefined;
	},
	async markAsOpened(_thread: string, _message: string, isReplay: boolean) {
		calls.push(isReplay ? 'replayed' : 'seen');
		if (fails) throw new Error('offline');
	},
	/** Nothing has to be there: what is prepared is made up too */
	download: () =>
		startDownload(async function* () {
			yield new Uint8Array();
		}),
});

type Preparation = {
	/** The addresses that no longer work */
	readonly expired?: readonly string[];
	readonly canShowVideos?: boolean;
	readonly hasPlayer?: boolean;
	readonly signal?: AbortSignal;
};

/** Nothing is downloaded: the addresses are made up */
const makeOptions = ({
	expired = [],
	canShowVideos = true,
	hasPlayer = true,
	signal = new AbortController().signal,
}: Preparation = {}): ViewOnceOptions => ({
	signal,
	canShowVideos,
	canPlay: async () => hasPlayer,
	async prepare(item) {
		if (expired.includes(item.file.ref)) throw new Error('it answered 403');
		return item;
	},
});

const asVideo = (ref: string): ViewOnceMessage => ({
	...viewOnce,
	mediaKind: 'video',
	media: {...viewOnce.media!, videos: [{ref, width: 1, height: 1}]},
});

test('opening view-once media tells the sender and can be done once', async t => {
	const calls: string[] = [];
	const connector = makeConnector(calls);
	const result = await resolveViewable(viewOnce, connector, makeOptions());

	t.deepEqual(calls, ['seen']);
	t.true('item' in result && result.item.isEphemeral);
	const opened = 'item' in result ? result.updated : undefined;
	t.like(opened, {openCount: 1, isOver: true, media: undefined});

	const again = await resolveViewable(opened!, connector, makeOptions());
	t.deepEqual(again, {error: 'Already opened.'});
	t.deepEqual(calls, ['seen']);
});

test('view-once media is not shown when the sender cannot be told', async t => {
	await t.throwsAsync(
		resolveViewable(viewOnce, makeConnector([], {fails: true}), makeOptions()),
		{message: 'offline'},
	);
});

test('replayable media opens twice', async t => {
	const calls: string[] = [];
	const connector = makeConnector(calls);
	const first = await resolveViewable(
		{...viewOnce, viewMode: 'replayable'},
		connector,
		makeOptions(),
	);
	const second = await resolveViewable(
		'item' in first ? (first.updated ?? viewOnce) : viewOnce,
		connector,
		makeOptions(),
	);
	t.deepEqual(calls, ['seen', 'replayed']);
	const last = 'item' in second ? second.updated : undefined;
	t.like(last, {openCount: 2, isOver: true, media: undefined});
});

test('the sender is not told about view-once media that cannot be shown', async t => {
	const calls: string[] = [];
	const options = makeOptions({expired: [oldAddress]});
	const gone = await resolveViewable(viewOnce, makeConnector(calls), options);
	t.deepEqual(gone, {
		error:
			'This photo cannot be opened: The service no longer has it in this chat. bob was not told.',
	});
	const refused = await resolveViewable(
		viewOnce,
		makeConnector(calls, {latest: viewOnce}),
		options,
	);
	t.deepEqual(refused, {
		error: 'This photo cannot be opened: it answered 403. bob was not told.',
	});
	const offline = await resolveViewable(
		viewOnce,
		makeConnector(calls, {latest: new Error('No network')}),
		options,
	);
	t.deepEqual(offline, {
		error: 'This photo cannot be opened: No network. bob was not told.',
	});

	// Only the still of a video
	const video: ViewOnceMessage = {...viewOnce, mediaKind: 'video'};
	const still = await resolveViewable(
		video,
		makeConnector(calls, {latest: video}),
		makeOptions(),
	);
	t.deepEqual(still, {
		error:
			'This video cannot be opened: The service sent only a still of it. bob was not told.',
	});
	t.deepEqual(new Set(calls), new Set(['asked again']));
});

test('a video that this computer cannot play is not asked for again', async t => {
	const calls: string[] = [];
	const connector = makeConnector(calls);
	const video = asVideo('https://cdn.example/a.mp4');
	const terminal = await resolveViewable(
		video,
		connector,
		makeOptions({canShowVideos: false}),
	);
	t.deepEqual(terminal, {
		error:
			'This video cannot be opened: this terminal cannot show videos. bob was not told.',
	});
	const player = await resolveViewable(
		video,
		connector,
		makeOptions({hasPlayer: false}),
	);
	t.regex('error' in player ? player.error : '', /ffmpeg.*bob was not told/s);
	t.deepEqual(calls, []);
});

test('view-once media without an address that works is asked for again', async t => {
	const ref = 'https://cdn.example/new.jpg';
	const latest: ViewOnceMessage = {
		...viewOnce,
		media: {
			...viewOnce.media!,
			photos: [{ref, width: 10, height: 20}],
		},
	};
	const {media, ...withoutMedia} = viewOnce;
	const options = makeOptions({expired: [oldAddress]});
	for (const message of [viewOnce, withoutMedia]) {
		const calls: string[] = [];
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const result = await resolveViewable(
			message,
			makeConnector(calls, {latest}),
			options,
		);
		t.like(result, {item: {kind: 'photo', file: {ref}, isEphemeral: true}});
		t.deepEqual(calls, ['asked again', 'seen']);
	}

	// Opened in the meantime on the phone
	const calls: string[] = [];
	const opened: ViewOnceMessage = {...withoutMedia, openCount: 1, isOver: true};
	const result = await resolveViewable(
		viewOnce,
		makeConnector(calls, {latest: opened}),
		options,
	);
	t.like(result, {error: 'Already opened.', updated: {isOver: true}});
	t.deepEqual(calls, ['asked again']);
});

test('what turns out to be something else needs another yes', async t => {
	const calls: string[] = [];
	const {media, ...withoutMedia} = viewOnce;
	const latest = asVideo('https://cdn.example/a.mp4');
	const result = await resolveViewable(
		withoutMedia,
		makeConnector(calls, {latest}),
		makeOptions(),
	);
	t.like(result, {
		error: 'It is a video to open once: open it again to see it.',
		updated: {mediaKind: 'video'},
	});

	const twice = await resolveViewable(
		withoutMedia,
		makeConnector(calls, {latest: {...viewOnce, viewMode: 'replayable'}}),
		makeOptions(),
	);
	t.like(twice, {
		error: 'It is a photo to open twice: open it again to see it.',
	});
	t.deepEqual(calls, ['asked again', 'asked again']);
});

test("changing one's mind while it downloads tells nobody", async t => {
	const calls: string[] = [];
	const controller = new AbortController();
	const {signal} = controller;
	const options: ViewOnceOptions = {
		...makeOptions({signal}),
		async prepare(item) {
			controller.abort();
			return item;
		},
	};
	await t.throwsAsync(
		resolveViewable(viewOnce, makeConnector(calls), options),
		{
			name: 'AbortError',
		},
	);
	t.deepEqual(calls, []);
});

test('all of it is here, and can be shown, before the sender is told', async t => {
	const photo = await new Jimp({width: 4, height: 3}).getBuffer('image/png');
	const server = http.createServer(({url}, response) => {
		if (url === '/slow') return;
		if (url === '/cut') {
			response.writeHead(200, {'content-length': photo.length * 2});
			response.write(photo, () => response.destroy());
			return;
		}

		response
			.writeHead(url === '/gone' ? 403 : 200)
			.end(url === '/photo' ? photo : 'something else');
	});
	t.teardown(() => {
		server.closeAllConnections();
		server.close();
	});
	await new Promise<void>(resolve => {
		server.listen(0, '127.0.0.1', resolve);
	});
	const {port} = server.address() as AddressInfo;
	replaceCdn(t, `http://127.0.0.1:${port}/`);
	const prepare = async (name: string, signal = new AbortController().signal) =>
		prepareMedia(
			{kind: 'photo', file: {ref: name}, title: ''},
			startDownload(stopped => fetchMedia(`${CDN}${name}`, stopped)),
			signal,
		);

	const {data} = await prepare('photo');
	t.deepEqual(Buffer.from(data!), photo);
	await t.throwsAsync(prepare('gone'), {message: /403/});
	await t.throwsAsync(prepare('cut'));
	await t.throwsAsync(prepare('text'));

	const controller = new AbortController();
	const slow = prepare('slow', controller.signal);
	controller.abort();
	await t.throwsAsync(slow);
});

test('numbers skip what the settings hide', t => {
	const messages = [viewOnce, {...viewOnce, id: '2', isOutgoing: true}];
	const all = {reels: true, viewOnce: true};
	t.deepEqual([...addViewNumbers(new Map(), messages, all)], [['1', 1]]);
	t.is(addViewNumbers(new Map(), messages, {...all, viewOnce: false}).size, 0);
	const opened = {...viewOnce, openCount: 1, isOver: true};
	t.is(addViewNumbers(new Map(), [opened], all).size, 0);
});

test('a number stays with its message when others are added around it', t => {
	const all = {reels: true, viewOnce: true};
	const first = addViewNumbers(new Map(), [viewOnce], all);
	const older = {...viewOnce, id: 'older'};
	const newer = {...viewOnce, id: 'newer'};
	const second = addViewNumbers(first, [older, viewOnce, newer], all);
	t.deepEqual(Object.fromEntries(second), {1: 1, older: 2, newer: 3});
	t.is(addViewNumbers(second, [older, viewOnce], all), second);
});
