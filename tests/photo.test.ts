/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import {Buffer} from 'node:buffer';
import test from 'ava';
import {IgApiClient} from 'instagram-private-api';
import {Jimp} from 'jimp';
import {
	PREVIEW_WIDTH,
	preparePhoto,
	preparePhotoApart,
} from '../source/media/photo.js';
import {prepareMedia, type MediaView} from '../source/media/to-send.js';
import {RequestLimitError} from '../source/connectors/instagram/request-guard.js';
import {
	explainLostAnswer,
	sendUploadedPhoto,
	uploadPhoto,
} from '../source/connectors/instagram/photo-sender.js';
import {isUncertain} from '../source/chat/send-problem.js';
import {preparePreview} from '../source/media/photo-preview.js';
import {isPlayerInstalled} from '../source/media/video-player.js';
import {makeVideo} from './_made-up-video.js';

const makePicture = async (
	width: number,
	height: number,
	color: number,
): Promise<Uint8Array> =>
	new Jimp({width, height, color}).getBuffer('image/png');

const testWithFfmpeg = (await isPlayerInstalled()) ? test : test.skip;

test('the Instagram library reads photo dimensions with the installed image-size', async t => {
	const ig = new IgApiClient();
	Object.assign(ig.upload, {photo: () => ({upload_id: '1'})});
	Object.assign(ig.media, {configure: (options: unknown) => options});

	const file = Buffer.from(await makePicture(23, 17, 0xff_00_00_ff));
	t.like(await ig.publish.photo({file}), {width: 23, height: 17});
});

// A 12 by 8 rectangle with partial transparency.
const sticker = Buffer.from(
	'UklGRh4AAABXRUJQVlA4TBEAAAAvC8ABEAfQiP5XpHeBiOh/AAA=',
	'base64',
);

test('sticker previews leave ordinary pictures alone and reject oversized or cancelled WebP files', async t => {
	const controller = new AbortController();
	const {signal} = controller;
	const png = await makePicture(10, 10, 0xff_11_22_77);
	t.is(await preparePreview(png, signal), png);
	const oversized = Buffer.concat([sticker, Buffer.alloc(4 * 1024 * 1024)]);
	await t.throwsAsync(preparePreview(oversized, signal), {message: /too big/});
	const wide = Buffer.from(sticker);
	wide.writeUInt16LE(4095, 21);
	await t.throwsAsync(preparePreview(wide, signal), {message: /too big/});
	controller.abort();
	await t.throwsAsync(preparePreview(sticker, signal), {name: 'AbortError'});
});

testWithFfmpeg(
	'WebP becomes a transparent PNG in memory without changing the original',
	async t => {
		const original = Buffer.from(sticker);
		const png = await preparePreview(sticker, new AbortController().signal);
		t.deepEqual(sticker, original);
		const image = await Jimp.read(Buffer.from(png));
		t.is(image.mime, 'image/png');
		t.is(image.width, 12);
		t.is(image.height, 8);
		t.is(image.getPixelColor(2, 2), 0xff_11_22_77);
	},
);

test('full resolution keeps the pixels and strips the original metadata', async t => {
	const input = await new Jimp({
		width: 3072,
		height: 128,
		color: 0x00_ff_00_ff,
	}).getBuffer('image/jpeg');
	// A JPEG comment, right after the start marker.
	const comment = Buffer.from('private note');
	const photo = await preparePhotoApart(
		Buffer.concat([
			input.subarray(0, 2),
			Buffer.from([0xff, 0xfe, 0, comment.length + 2]),
			comment,
			input.subarray(2),
		]),
		'full',
	);
	const image = await Jimp.read(Buffer.from(photo.data));
	t.is(image.width, 3072);
	t.is(image.height, 128);
	t.is(photo.quality, 'full');
	t.false(Buffer.from(photo.data).includes('private note'));
	const preview = await Jimp.read(Buffer.from(photo.preview));
	t.is(preview.width, PREVIEW_WIDTH);
});

test('a picture becomes a JPEG that Instagram accepts', async t => {
	const photo = await preparePhoto(
		await makePicture(3000, 1500, 0xff_00_00_ff),
	);
	t.is(photo.width, 2048);
	t.is(photo.height, 1024);
	t.is(photo.data[0], 0xff);
	t.is(photo.data[1], 0xd8);
	const preview = await Jimp.read(Buffer.from(photo.preview));
	t.is(preview.width, PREVIEW_WIDTH);
	t.is(preview.height, PREVIEW_WIDTH / 2);

	// Small ones keep their size, and what is transparent is white, not black
	const small = await preparePhoto(await makePicture(10, 20, 0x00_00_00_00));
	t.is(small.width, 10);
	t.is(small.height, 20);
	const {bitmap} = await Jimp.read(Buffer.from(small.data));
	t.true(bitmap.data[0]! > 250);

	await t.throwsAsync(preparePhoto(Buffer.from('not a picture')), {
		message: /cannot be read/,
	});
});

test.serial(
	'a big photo does not stop the rest while it is prepared',
	async t => {
		const file = await makePicture(4000, 3000, 0xff_00_00_ff);
		let longest = 0;
		let last = Date.now();
		const timer = setInterval(() => {
			longest = Math.max(longest, Date.now() - last);
			last = Date.now();
		}, 10);
		const start = Date.now();
		const photo = await preparePhotoApart(file);
		clearInterval(timer);
		t.like(photo, {kind: 'photo', width: 2048, height: 1536});
		t.true(longest < (Date.now() - start) / 2, `stopped for ${longest} ms`);

		// What goes wrong there is known here
		const problem = await preparePhotoApart(Buffer.from('not a picture')).catch(
			(error: unknown) => error,
		);
		t.true(problem instanceof Error);
		t.regex(String(problem), /cannot be read/);
	},
);

test('what can be sent is known from what is inside, not from its name', async t => {
	const photo = await prepareMedia(await makePicture(10, 20, 0));
	t.like(photo, {kind: 'photo', width: 10, height: 20});
	const video = makeVideo({seconds: 7});
	t.like(await prepareMedia(video), {
		kind: 'video',
		data: video,
		width: 640,
		height: 360,
		durationMs: 7000,
	});

	await t.throwsAsync(prepareMedia(Buffer.from('some text')), {
		message: /^Only photos and MP4/,
	});
	await t.throwsAsync(prepareMedia(video.subarray(0, 60)), {
		message: /cannot be read/,
	});
});

type Request = {
	url: string;
	body?: Uint8Array;
	form?: Record<string, unknown>;
	headers?: Record<string, unknown>;
	strictSSL?: boolean;
	followRedirect?: boolean;
};

/** An Instagram that only writes down what it is asked */
function makeInstagram({
	upload = {statusCode: 200, body: {media_id: '123'} as unknown},
	answer = {payload: {item_id: '456'}} as unknown,
} = {}) {
	const ig = new IgApiClient();
	ig.state.generateDevice('someone');
	ig.state.authorization = 'Bearer IGT:2:e30=';
	Object.defineProperty(ig.state, 'cookieUserId', {value: '1001'});
	const requests: Request[] = [];
	Object.assign(ig.request, {
		async faultTolerantRequest(request: Request) {
			requests.push(request);
			return upload;
		},
		async send(request: Request) {
			requests.push(request);
			return {body: answer};
		},
	});
	return {ig, requests};
}

const photo = {
	kind: 'photo' as const,
	data: Buffer.from('jpeg'),
	width: 40,
	height: 30,
	sendingId: '789',
};
const send = async (view: MediaView) => {
	const {ig, requests} = makeInstagram();
	const id = await uploadPhoto(ig, photo, view);
	const itemId = await sendUploadedPhoto(ig, '777', id, photo, view);
	return {requests, itemId};
};

test('a photo to keep is uploaded and then sent', async t => {
	const {requests, itemId} = await send('keep');
	t.is(itemId, '456');
	t.is(requests.length, 2);

	const [upload, message] = requests;
	t.regex(
		upload!.url,
		/^https:\/\/rupload\.facebook\.com\/messenger_image\/\d{13}_0_\d{18,}$/,
	);
	t.true(upload!.strictSSL);
	// It carries the session key
	t.false(upload!.followRedirect);
	t.deepEqual(Buffer.from(upload!.body!), photo.data);
	t.false('ephemeral_media_view_mode' in upload!.headers!);

	t.true(message!.url.endsWith('/broadcast/photo_attachment/'));
	t.like(message!.form, {attachment_fbid: '123', thread_ids: '[777]'});
	t.false('view_mode' in message!.form!);
	// The same number again, if the user has to try again
	t.is(message!.form!['client_context'], '789');
});

test('a photo that disappears says so in both steps', async t => {
	for (const [view, mode] of [
		['once', '0'],
		['replayable', '1'],
	] as const) {
		// eslint-disable-next-line no-await-in-loop -- one case at a time
		const {requests} = await send(view);
		const [upload, message] = requests;
		t.is(upload!.headers!['ephemeral_media_view_mode'], mode);
		t.regex(upload!.url, /\/789_0_\d{18,}$/);
		t.true(message!.url.endsWith('/broadcast/raven_attachment/'));
		const signed = String(message!.form!['signed_body']);
		const body: Record<string, unknown> = JSON.parse(
			signed.slice('SIGNATURE.'.length),
		);
		t.like(body, {
			view_mode: view,
			attachment_fbid: '123',
			thread_ids: '["777"]',
			extra: {source_width: 40, source_height: 30},
			client_context: '789',
			upload_id: '789',
		});
	}
});

test('a photo not taken by Instagram is not sent', async t => {
	const {ig} = makeInstagram({upload: {statusCode: 429, body: {}}});
	const error = await t.throwsAsync(uploadPhoto(ig, photo, 'keep'), {
		message: /did not take the photo \(429\)/,
	});
	// Read by who slows the requests down
	t.like(error, {response: {statusCode: 429}});
	for (const body of [undefined, null, '<html></html>']) {
		const empty = makeInstagram({upload: {statusCode: 502, body}});
		// eslint-disable-next-line no-await-in-loop -- one case at a time
		await t.throwsAsync(uploadPhoto(empty.ig, photo, 'keep'), {
			message: /did not take the photo \(502\)/,
		});
	}

	const silent = makeInstagram({answer: {}});
	await t.throwsAsync(
		sendUploadedPhoto(silent.ig, '777', '123', photo, 'once'),
		{message: /may have been sent/},
	);
});

test('a lost answer is not told as a refusal', t => {
	const answer = (statusCode: number) =>
		Object.assign(new Error(String(statusCode)), {response: {statusCode}});
	for (const refusal of [
		answer(400),
		answer(429),
		new RequestLimitError('Paused'),
	]) {
		t.is(explainLostAnswer('The photo', refusal), refusal);
	}

	// The server stopped halfway, or said something else
	for (const error of [answer(200), answer(408), answer(502)]) {
		t.true(isUncertain(explainLostAnswer('The photo', error)));
	}

	// Without a network it never left
	const offline = Object.assign(new Error('x'), {code: 'ENOTFOUND'});
	t.is(explainLostAnswer('The photo', offline), offline);
	const untrusted = Object.assign(new Error('x'), {code: 'CERT_UNTRUSTED'});
	t.is(explainLostAnswer('The photo', untrusted), untrusted);
	t.regex(
		(explainLostAnswer('The photo', new Error('ESOCKETTIMEDOUT')) as Error)
			.message,
		/may have been sent/,
	);
});
