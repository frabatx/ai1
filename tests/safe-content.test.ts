/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import test from 'ava';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {sanitizeDeep, sanitizeText} =
	await import('../source/utils/safe-content.js');
const {isTrustedAddress} =
	await import('../source/connectors/instagram/trusted-media.js');
const {parseMessageItem} =
	await import('../source/connectors/instagram/message-parser.js');
const {ConfigManager} = await import('../source/config.js');

const context = {
	userCache: new Map([['1002', 'bob\u001B[31m']]),
	currentUserId: '1001',
};
const item = {item_id: '1', user_id: 1002, timestamp: '1700000000000000'};
const parse = (rest: Record<string, unknown>) =>
	parseMessageItem({...item, ...rest} as any, 'thread', context);

test('text from other people cannot control the terminal', t => {
	t.is(sanitizeText('\u001B[31mred\u001B[0m\u0007'), 'red');
	t.is(
		sanitizeText('\u001B]8;;https://bad.example\u0007click\u001B]8;;\u0007'),
		'click',
	);
	t.is(sanitizeText('abc\u202Edef\u2066'), 'abcdef');
	t.is(sanitizeText('a\tb\r\nc'), 'a b\nc');
});

test('emoji, accents and other alphabets stay as they are', t => {
	const text = 'perché 👨‍👩‍👧 🇮🇹 ❤️ 日本語 שלום';
	t.is(sanitizeText(text), text);
});

test('nested text is cleaned, dates are left alone', t => {
	const date = new Date();
	t.deepEqual(sanitizeDeep({a: ['x\u0007'], date, n: 1, none: undefined}), {
		a: ['x'],
		date,
		n: 1,
		none: undefined,
	});
});

test.serial('media only comes from the servers of Instagram', t => {
	t.true(isTrustedAddress('https://scontent-mxp1-1.cdninstagram.com/a.jpg'));
	t.true(isTrustedAddress('https://video.xx.fbcdn.net/a.mp4'));
	const untrusted = [
		'http://scontent.cdninstagram.com/a.jpg',
		'file:///etc/passwd',
		'/etc/passwd',
		'https://cdninstagram.com.bad.example/a.jpg',
		'https://badcdninstagram.com/a.jpg',
		'',
	];
	t.deepEqual(
		untrusted.filter(address => isTrustedAddress(address)),
		[],
	);
});

test('messages are safe as soon as they are read', t => {
	const text = parse({item_type: 'text', text: 'hi\u001B]0;title\u0007'});
	t.like(text, {text: 'hi', username: 'bob'});

	const media = parse({
		item_type: 'media',
		media: {
			id: '1',
			media_type: 1,
			image_versions2: {
				candidates: [
					{url: 'file:///etc/passwd', width: 1, height: 1},
					{url: 'https://a.fbcdn.net/a.jpg', width: 2, height: 2},
				],
			},
		},
	});
	t.like(media, {
		media: {photos: [{ref: 'https://a.fbcdn.net/a.jpg'}]},
	});

	t.like(
		parse({
			item_type: 'voice_media',
			voice_media: {media: {audio: {audio_src: 'https://bad.example/a.m4a'}}},
		}),
		{itemType: 'placeholder'},
	);
});

test.serial('a voice never comes from the servers of the GIFs', async t => {
	const gif = 'https://media.giphy.com/a.m4a';
	const audio = {audio_src: gif};
	await ConfigManager.getInstance().set('instagram.gifs', true);
	t.true(isTrustedAddress(gif));
	t.like(parse({item_type: 'voice_media', voice_media: {media: {audio}}}), {
		itemType: 'placeholder',
		text: '[Voice message]',
	});
	audio.audio_src = 'https://cdn.fbsbx.com/a.m4a';
	t.like(parse({item_type: 'voice_media', voice_media: {media: {audio}}}), {
		itemType: 'voice',
	});
	await ConfigManager.getInstance().set('instagram.gifs', false);
});

test('a message in an unknown shape does not hide the others', t => {
	t.like(
		parse({
			item_type: 'text',
			text: 'hi',
			reactions: {likes_count: 1, likes: 1},
		}),
		{itemType: 'placeholder', username: 'bob', isOutgoing: false},
	);

	// Not knowing who opened it is no reason to hide it
	t.like(
		parse({
			item_type: 'raven_media',
			visual_media: {seen_user_ids: {unexpected: true}},
		}),
		{itemType: 'view_once', username: 'bob'},
	);
});
