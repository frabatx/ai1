/* eslint-disable @typescript-eslint/no-unsafe-call, no-control-regex */

import {Buffer} from 'node:buffer';
import {runInNewContext} from 'node:vm';
import test from 'ava';
import {drawCallFrame} from '../source/media/call-frame.js';
import {
	captureInputs,
	readFrames,
	incomingVideo,
} from '../source/media/call-devices.js';
import {getVideoInfo, readForPlayer} from '../source/media/mp4-index.js';
import {
	encodeFrame,
	getFfmpegArguments,
	getVideoLayout,
	makeProgressReader,
} from '../source/media/video-player.js';
import {makeBox, makeVideo} from './_made-up-video.js';

const area = {
	row: 2,
	column: 1,
	rows: 40,
	columns: 100,
	cellWidth: 10,
	cellHeight: 20,
};

test('videos keep their proportions and stay inside the area', t => {
	const portrait = getVideoLayout({width: 1080, height: 1920}, area);
	t.is(portrait.rows, 40);
	t.is(portrait.columns, 45);
	t.is(portrait.column, 28);
	t.is(portrait.pixelWidth % 2, 0);

	const landscape = getVideoLayout({width: 1920, height: 1080}, area);
	t.is(landscape.columns, 100);
	t.is(landscape.rows, 28);
	t.is(landscape.row, 8);

	// Unknown size: assume a portrait video
	t.deepEqual(
		getVideoLayout({}, area),
		getVideoLayout({width: 9, height: 16}, area),
	);
});

test('frames are split in chunks and replace the previous one', t => {
	const layout = getVideoLayout({width: 1, height: 1}, area);
	const output = encodeFrame(Buffer.alloc(9000), layout, 0);
	const payloads = [...output.matchAll(/_G([^;\u001B]*);([^\u001B]*)/g)];

	t.is(payloads.length, 3);
	t.true(payloads.every(match => match[2]!.length <= 4096));
	t.deepEqual(
		payloads.map(([, control]) => /m=(\d)/.exec(control!)?.[1]),
		['1', '1', '0'],
	);
	t.true(output.includes('i=901,p=1'));
	t.true(output.includes('a=d,d=I,i=902'));
});

test('ffmpeg reads only what the app gives it', t => {
	const size = {width: 2, height: 2};
	const result = getFfmpegArguments({size, hasSound: true, startAt: 5});
	const getOption = (name: string) => result[result.indexOf(name) + 1];
	// Neither the network nor the files of this computer
	t.is(getOption('-protocol_whitelist'), 'pipe');
	t.is(getOption('-i'), 'pipe:0');
	t.is(getOption('-ss'), '5.00');
	// Or it would take the video for keys pressed
	t.true(result.includes('-nostdin'));
	t.true(result.includes('0:a:0'));
	t.false(getFfmpegArguments({size, hasSound: false}).includes('0:a:0'));
});

/** The list of where the pieces are, with numbers of 32 or 64 bits */
const makePositions = (name: 'stco' | 'co64', positions: number[]) => {
	const header = Buffer.alloc(8);
	header.writeUInt32BE(positions.length, 4);
	const list = positions.map(position => {
		const bytes = Buffer.alloc(8);
		bytes.writeBigUInt64BE(BigInt(position));
		return name === 'co64' ? bytes : bytes.subarray(4);
	});
	return makeBox(name, header, ...list);
};

const makeIndex = (...positions: Uint8Array[]) =>
	makeBox(
		'moov',
		...positions.map(list =>
			makeBox('trak', makeBox('mdia', makeBox('minf', makeBox('stbl', list)))),
		),
	);

const readInPieces = async (video: Uint8Array, length: number) => {
	async function* split() {
		for (let at = 0; at < video.length; at += length) {
			yield video.subarray(at, at + length);
		}
	}

	const pieces: Uint8Array[] = [];
	for await (const piece of readForPlayer(split())) pieces.push(piece);
	return pieces;
};

test('a video whose index is at the end is given with the index first', async t => {
	const start = Buffer.concat([makeBox('ftyp'), makeBox('free')]);
	const content = makeBox('mdat', Buffer.from('sound and picture'));
	const at = (video: Uint8Array, text: string) =>
		Buffer.from(video).indexOf(text);
	const before = Buffer.concat([start, content]);
	const index = makeIndex(
		makePositions('stco', [at(before, 'sound')]),
		makePositions('co64', [at(before, 'picture')]),
	);
	const last = makeBox('udta', Buffer.from('the end'));
	const video = Buffer.concat([before, index, last]);

	for (const length of [1, 7, 1000]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		const pieces = await readInPieces(video, length);
		t.is(pieces.length, 1);
		const [moved] = pieces;
		const shifted = makeIndex(
			makePositions('stco', [at(moved!, 'sound')]),
			makePositions('co64', [at(moved!, 'picture')]),
		);
		t.deepEqual(
			Buffer.from(moved!),
			Buffer.concat([start, shifted, content, last]),
		);
	}

	// Already first, or something else: at once, and as it is
	const good = Buffer.concat([start, index, content]);
	for (const other of [good, Buffer.from('OggS and something more')]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		const pieces = await readInPieces(other, 20);
		t.true(pieces.length > 1);
		t.deepEqual(Buffer.concat(pieces), other);
	}

	// "Up to the end" is no longer true once it is first
	const endless = Buffer.concat([before, index]);
	endless.writeUInt32BE(0, before.length);
	const [whole] = await readInPieces(endless, 1000);
	const place = start.length;
	t.is(Buffer.from(whole!).readUInt32BE(place), index.length);
	t.is(at(whole!, 'mdat'), place + index.length + 4);

	// Nobody waits for a start that never ends
	const enormous = makeBox('ftyp', Buffer.alloc(100));
	enormous.writeUInt32BE(0xff_ff_ff_00);
	const given = await readInPieces(enormous, 20);
	t.is(given.length, 6);

	// Broken ones are for the player to refuse
	const wrong = makePositions('stco', [1]);
	wrong.writeUInt32BE(1000, 12);
	const many = Array.from({length: 2000}, () => makeBox('free'));
	for (const broken of [
		video.subarray(0, start.length + 4),
		video.subarray(0, before.length + index.length - 4),
		Buffer.concat([before, makeBox('moov', ...many)]),
		Buffer.concat([before, makeIndex(wrong)]),
		before,
	]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		t.deepEqual(Buffer.concat(await readInPieces(broken, 9)), broken);
	}

	t.deepEqual(await readInPieces(new Uint8Array(), 1), [Buffer.alloc(0)]);
});

test('only sound without a picture can be faster and tells where it is', t => {
	const voice = getFfmpegArguments({hasSound: true, speed: 1.5}, 'linux');
	t.is(voice[voice.indexOf('-af') + 1], 'atempo=1.5');
	t.is(voice[voice.indexOf('-progress') + 1], 'pipe:1');
	// It would hold it to the normal speed
	t.false(voice.includes('-re'));
	t.is(voice[voice.indexOf('-protocol_whitelist') + 1], 'pipe');
	t.false(getFfmpegArguments({hasSound: true}).includes('-af'));

	const size = {width: 2, height: 2};
	const video = getFfmpegArguments({size, hasSound: true});
	t.true(video.includes('-re'));
	// The frames go there
	t.false(video.includes('-progress'));
});

test('Windows plays decoded audio over a separate pipe and keeps progress off it', t => {
	const voice = getFfmpegArguments({hasSound: true, speed: 1.5}, 'win32');
	t.is(voice[voice.indexOf('-progress') + 1], 'pipe:2');
	t.is(voice[voice.indexOf('-readrate') + 1], '1.5');
	t.deepEqual(voice.slice(-3), ['-f', 'wav', 'pipe:1']);
	const video = getFfmpegArguments(
		{size: {width: 2, height: 2}, hasSound: true},
		'win32',
	);
	t.true(video.includes('pipe:1'));
	t.deepEqual(video.slice(-3), ['-f', 'wav', 'pipe:3']);
	t.deepEqual(getFfmpegArguments({hasSound: true}, 'linux').slice(-3), [
		'-f',
		'pulse',
		'ai1',
	]);
});

test('the position is read whichever way it comes', t => {
	const positions: number[] = [];
	const read = makeProgressReader(seconds => {
		positions.push(seconds);
	});
	const write = (text: string) => {
		read(Buffer.from(text));
	};

	write('out_time_us=N/A\nprogress=continue\n');
	t.deepEqual(positions, []);
	write('bitrate=1\nout_time_us=200000\nprogress=continue\n');
	write('out_time_us=4000');
	t.deepEqual(positions, [0.2]);
	write('00\nprogress=continue\n');
	t.deepEqual(positions, [0.2, 0.4]);
	write('out_time_us=600000\nprogress=continue\nout_time_us=800000\n');
	t.deepEqual(positions, [0.2, 0.4, 0.8]);
});

test('the size and the length of a video are known without playing it', t => {
	t.deepEqual(getVideoInfo(makeVideo()), {
		width: 640,
		height: 360,
		durationMs: 5000,
	});
	// Filmed with the phone on its side
	t.like(getVideoInfo(makeVideo({isOnSide: true})), {width: 360, height: 640});

	t.is(getVideoInfo(Buffer.from('not a video')), undefined);
	t.is(getVideoInfo(makeVideo().subarray(0, 100)), undefined);
	t.is(getVideoInfo(makeBox('moov')), undefined);
	t.is(getVideoInfo(makeBox('moov', makeBox('mvhd'))), undefined);
	const header = makeBox('mvhd', Buffer.alloc(100));
	t.is(getVideoInfo(makeBox('moov', header, makeBox('trak'))), undefined);
	const track = makeBox('trak', makeBox('tkhd'));
	t.is(getVideoInfo(makeBox('moov', header, track)), undefined);
});

test('video calls rotate the picture and reject incomplete and oversized frames', t => {
	const frame = {
		width: 4,
		height: 2,
		rotation: 90,
		pixels: Uint8Array.from([
			16, 235, 16, 235, 16, 235, 16, 235, 128, 128, 128, 128,
		]),
	};
	const output = drawCallFrame(frame, area, true, 0)!;
	t.true(output.includes('c=40,r=40,'));
	t.true(drawCallFrame(frame, area, false, 0)!.includes('▀'));
	t.is(drawCallFrame({...frame, width: 65_536}, area, true, 0), undefined);
	t.is(
		drawCallFrame({...frame, pixels: frame.pixels.slice(1)}, area, false, 0),
		undefined,
	);
});

test('capture uses device inputs only and remote video can only read its pipe', t => {
	t.deepEqual(captureInputs('linux').camera, [
		'-f',
		'v4l2',
		'-i',
		'/dev/video0',
	]);
	t.true(captureInputs('darwin').camera.includes('default:none'));
	const names = '"Test 1" (video)\n"Test 2" (audio)';
	t.is(captureInputs('win32', names).mic.at(-1), 'audio=Test 2');
	t.throws(() => captureInputs('win32', '"Test" (video)'));
	t.true(incomingVideo.includes('pipe:0'));
	t.is(incomingVideo[incomingVideo.indexOf('-protocol_whitelist') + 1], 'pipe');
	const frames: number[] = [];
	const read = readFrames(pixels => {
		frames.push(pixels[0]!);
	});
	const size = 640 * 480 * 1.5;
	read(new Uint8Array(1).fill(11));
	read(new Uint8Array(size * 2 - 2).fill(22));
	t.deepEqual(frames, [11]);
	read(new Uint8Array(1));
	t.deepEqual(frames, [11, 22]);
});

test('a microphone alone suffices for a Windows voice answer', t => {
	const devices = '"Microphone" (audio)';
	t.deepEqual(captureInputs('win32', devices, false).mic, [
		'-f',
		'dshow',
		'-i',
		'audio=Microphone',
	]);
	t.throws(() => captureInputs('win32', devices));
});

test('the browser preview accepts only authenticated local fixed-size frames and closes on stop', async t => {
	const {startBrowserPreview} =
		await import('../source/media/browser-preview.js');
	const controller = new AbortController();
	t.teardown(() => {
		controller.abort();
	});
	const events: string[] = [];
	let url = '';
	const context = {
		signal: controller.signal,
		controls() {},
		end() {
			events.push('end');
			controller.abort();
		},
		status(phase: string) {
			events.push(phase);
		},
		picture(frame: Parameters<typeof drawCallFrame>[0]) {
			events.push('picture');
			t.is(frame.format, 'rgba');
			t.true(
				drawCallFrame(frame, area, false, 0)?.includes('38;2;12;34;56') ??
					false,
			);
			t.truthy(drawCallFrame(frame, area, true, 0));
			t.is(
				drawCallFrame({...frame, pixels: frame.pixels.slice(1)}, area, true, 0),
				undefined,
			);
		},
	};
	const launch = async (value: string) => {
		url = value;
	};

	await t.throwsAsync(startBrowserPreview(context, '1/../../', launch));
	await startBrowserPreview(context, '123456789', launch);
	const {origin, hash} = new URL(url);
	t.regex(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
	const page = await fetch(origin);
	const html = await page.text();
	t.true(
		page.headers
			.get('content-security-policy')!
			.includes("frame-ancestors 'none'"),
	);
	t.false(html.includes(hash.slice(1)));
	t.false(html.includes('123456789'));
	const headers = {origin, authorization: 'Bearer ' + hash.slice(1)};
	const post = async (path: string, body?: Uint8Array) =>
		fetch(origin + path, {method: 'POST', headers, body});
	const status = async (path: string, body?: Uint8Array) => {
		const response = await post(path, body);
		return response.status;
	};

	const invalid = [
		{...headers, origin: 'https://example.org'},
		{origin},
		{...headers, authorization: 'Bearer wrong'},
	];
	const rejected = await Promise.all(
		invalid.map(async bad =>
			fetch(origin + '/session', {method: 'POST', headers: bad}),
		),
	);
	t.deepEqual(
		rejected.map(response => response.status),
		[403, 403, 403],
	);
	const session = await post('/session');
	t.is(await session.text(), 'https://www.instagram.com/direct/t/123456789/');
	t.is(await status('/frame'), 409);
	const watch = await post('/watch');
	t.is(watch.status, 200);
	t.is(await status('/watch'), 409);
	t.is(await status('/frame', new Uint8Array(4)), 400);
	t.deepEqual(events, []);
	const pixels = new Uint8Array(480 * 270 * 4);
	pixels.set([12, 34, 56, 255]);
	t.is(await status('/frame', pixels), 204);
	t.is(await status('/frame', pixels), 204);
	t.deepEqual(events, ['Connected', 'picture', 'picture']);
	t.is(await status('/stop'), 204);
	await watch.text().catch(() => undefined);
	t.true(controller.signal.aborted);
	t.is(events.at(-1), 'end');
	await t.throwsAsync(fetch(origin));
});

test('leaving the terminal closes the preview while the browser is still picking a tab', async t => {
	const {startBrowserPreview} =
		await import('../source/media/browser-preview.js');
	const controller = new AbortController();
	t.teardown(() => {
		controller.abort();
	});
	let url = '';
	await startBrowserPreview(
		{
			signal: controller.signal,
			controls() {},
			picture() {
				t.fail();
			},
			status() {
				t.fail();
			},
			end() {
				t.fail();
			},
		},
		'123',
		async value => {
			url = value;
		},
	);
	const {origin, hash} = new URL(url);
	const watch = await fetch(origin + '/watch', {
		method: 'POST',
		headers: {origin, authorization: 'Bearer ' + hash.slice(1)},
	});
	t.is(watch.status, 200);
	controller.abort();
	await watch.text().catch(() => undefined);
	await t.throwsAsync(fetch(origin));
});

test('the preview page stops whole screens and sends only a confirmed video surface', async t => {
	const {previewPage} = await import('../source/media/preview-page.js');
	const html = previewPage('nonce', 480, 270);
	const script = html
		.split('<script nonce="nonce">')[1]!
		.split('</script>')[0]!;
	type Element = {hidden: boolean; onclick?: () => Promise<void>};
	const elements = new Map<string, Element>();
	const get = (id: string) => {
		let element = elements.get(id);
		if (!element) {
			element = {hidden: true};
			elements.set(id, element);
		}

		return element;
	};

	const ready = Promise.withResolvers<void>();
	const shown = Promise.withResolvers<void>();
	const closed = Promise.withResolvers<void>();
	const calls: string[] = [];
	let surface = 'monitor';
	let stopped = 0;
	const settings: unknown[] = [];
	const track = {
		readyState: 'live',
		getSettings() {
			return {displaySurface: surface};
		},
		stop() {
			stopped++;
		},
	};
	const canvas = {
		getContext: () => ({
			fillRect() {},
			drawImage() {},
			getImageData() {
				return {data: new Uint8Array(480 * 270 * 4)};
			},
		}),
	};
	const video = {videoWidth: 1280, videoHeight: 720, async play() {}};
	runInNewContext(script, {
		location: {hash: '#' + 'a'.repeat(64)},
		history: {replaceState() {}},
		addEventListener() {},
		window: {},
		document: {
			getElementById: get,
			querySelector: () => video,
			createElement: () => canvas,
		},
		navigator: {
			mediaDevices: {
				async getDisplayMedia(options: unknown) {
					settings.push(options);
					return {getTracks: () => [track], getVideoTracks: () => [track]};
				},
			},
		},
		setTimeout() {},
		async fetch(route: string) {
			calls.push(route);
			if (route === '/frame') shown.resolve();
			if (route === '/stop') closed.resolve();
			return {
				ok: true,
				async text() {
					if (route === '/watch') {
						ready.resolve();
						await closed.promise;
						return '';
					}

					return 'https://www.instagram.com/direct/t/7/';
				},
			};
		},
	});
	await ready.promise;
	t.deepEqual(calls, ['/session', '/watch']);
	t.is(settings.length, 0);
	await get('pick').onclick!();
	t.is(stopped, 1);
	t.true(get('show').hidden);
	surface = 'browser';
	await get('pick').onclick!();
	t.false(get('show').hidden);
	t.deepEqual(calls, ['/session', '/watch']);
	t.like(settings[1], {
		audio: false,
		monitorTypeSurfaces: 'exclude',
		surfaceSwitching: 'exclude',
	});
	await get('show').onclick!();
	await shown.promise;
	await get('stop').onclick!();
	await closed.promise;
	t.deepEqual(calls, ['/session', '/watch', '/frame', '/stop']);
	t.is(stopped, 2);
});
