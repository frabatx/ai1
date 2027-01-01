/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import test from 'ava';
import {Long, type tl} from '@mtcute/core';
import type {Message} from '../source/chat/types.js';
import {
	alice,
	ALICE,
	bob,
	BOB,
	channel,
	CHANNEL,
	chats,
	group,
	GROUP,
	makeMessage,
	SELF,
	toPeer,
	users,
} from './_telegram.js';

const {Memory} = await import('../source/connectors/telegram/memory.js');

const {parseReactions} =
	await import('../source/connectors/telegram/message-parser.js');

const read = (...messages: tl.TypeMessage[]) => {
	const memory = new Memory();
	const parsed = memory.addMessages({messages, users, chats}, 0);
	return {memory, parsed, first: parsed[0]!};
};

/** What the screen shows of a message with this inside */
const show = (media: tl.TypeMessageMedia, message = ''): Message =>
	read(makeMessage(5, ALICE, {message, media})).first;

const file = {
	id: Long.fromNumber(77),
	accessHash: Long.ONE,
	fileReference: new Uint8Array([1]),
	date: 0,
	dcId: 4,
};

const makeDocument = (
	attributes: tl.TypeDocumentAttribute[],
	more: Partial<tl.RawMessageMediaDocument> = {},
): tl.RawMessageMediaDocument => ({
	_: 'messageMediaDocument',
	document: {
		_: 'document',
		...file,
		mimeType: 'application/octet-stream',
		size: 2048,
		thumbs: [
			{_: 'photoStrippedSize', type: 'i', bytes: new Uint8Array([1])},
			{_: 'photoSize', type: 'm', w: 32, h: 24, size: 90},
		],
		attributes,
	},
	...more,
});

const photo: tl.RawPhoto = {
	_: 'photo',
	...file,
	sizes: [
		{_: 'photoStrippedSize', type: 'i', bytes: new Uint8Array([1])},
		{_: 'photoSize', type: 'm', w: 32, h: 24, size: 90},
		{_: 'photoSizeProgressive', type: 'y', w: 128, h: 96, sizes: [40, 900]},
	],
};

test('a photo has every size there is, and its words', t => {
	const {memory, first} = read(
		makeMessage(5, ALICE, {
			message: 'The \u001B[31msea',
			media: {_: 'messageMediaPhoto', photo},
		}),
	);
	if (first.itemType !== 'media') throw new Error('This is not a photo');
	t.is(first.caption, 'The sea');
	t.is(first.media.kind, 'photo');
	t.deepEqual(
		first.media.photos.map(({width, height}) => [width, height]),
		[
			[32, 24],
			[128, 96],
		],
	);
	const {ref} = first.media.photos[1]!;
	const found = memory.getFile(ref);
	t.is(found?.size, 900);
	t.is(found?.dcId, 4);
	t.is(found?.location.thumbSize, 'y');
	// What the screen gets says nothing of how to get it
	t.false(JSON.stringify(first).includes('accessHash'));
});

const videoOf = (more: Partial<tl.RawDocumentAttributeVideo> = {}) => ({
	_: 'documentAttributeVideo' as const,
	duration: 3,
	w: 64,
	h: 48,
	...more,
});

test('videos, round ones and GIFs are videos with a still', t => {
	for (const message of [
		show(makeDocument([videoOf()])),
		show(makeDocument([videoOf({roundMessage: true})], {round: true})),
		show(makeDocument([videoOf(), {_: 'documentAttributeAnimated'}])),
	]) {
		if (message.itemType !== 'media') throw new Error('This is not a video');
		t.is(message.media.kind, 'video');
		t.is(message.media.photos.length, 1);
		t.deepEqual(
			message.media.videos.map(({width, height}) => [width, height]),
			[[64, 48]],
		);
		t.is(message.caption, undefined);
	}
});

test('a voice message has how long and how loud it is', t => {
	const message = show(
		makeDocument(
			[
				{
					_: 'documentAttributeAudio',
					voice: true,
					duration: 7,
					waveform: new Uint8Array(63).fill(255),
				},
			],
			{voice: true},
		),
	);
	if (message.itemType !== 'voice') throw new Error('This is not a voice');
	t.is(message.durationMs, 7000);
	t.true((message.waveform?.length ?? 0) > 50);
	t.true(message.waveform?.every(level => level === 31));
});

test('the name of a file cannot say where to save it', t => {
	const getName = (fileName: string) => {
		const message = show(
			makeDocument([{_: 'documentAttributeFilename', fileName}]),
		);
		return message.itemType === 'file' ? message.name : undefined;
	};

	t.is(getName('notes.pdf'), 'notes.pdf');
	t.is(getName('../../.ssh/keys'), '_.._.ssh_keys');
	t.is(getName(String.raw`C:\Windows\a.exe`), 'C__Windows_a.exe');
	t.is(getName('...'), 'File');
	t.is(getName('a\u001B[2Jb.txt'), 'ab.txt');
});

test('what can be seen once says so, also when it is gone', t => {
	const ttlSeconds = 0x7f_ff_ff_ff;
	const there = show({_: 'messageMediaPhoto', photo, ttlSeconds});
	t.like(there, {itemType: 'view_once', mediaKind: 'photo', openCount: 0});
	t.true(there.itemType === 'view_once' && there.media !== undefined);

	const gone = show({_: 'messageMediaDocument', video: true, ttlSeconds});
	t.like(gone, {itemType: 'view_once', mediaKind: 'video', isOver: true});
	const voice = show(
		makeDocument([{_: 'documentAttributeAudio', voice: true, duration: 7}], {
			ttlSeconds,
		}),
	);
	t.is(voice.itemType, 'placeholder');
});

test('what goes away on its own cannot be saved, whatever it is', t => {
	const ttlSeconds = 0x7f_ff_ff_ff;
	const kinds: tl.TypeDocumentAttribute[][] = [
		[],
		[{_: 'documentAttributeFilename', fileName: 'notes.pdf'}],
		[{_: 'documentAttributeAudio', duration: 7, title: 'Song'}],
		[{_: 'documentAttributeImageSize', w: 80, h: 60}],
	];
	for (const attributes of kinds) {
		const {memory, first} = read(
			makeMessage(5, ALICE, {
				message: '',
				media: makeDocument(attributes, {ttlSeconds}),
			}),
		);
		t.is(first.itemType, 'placeholder');
		for (const type of ['', 'm']) {
			t.is(memory.getFile(`${first.id}#document-77-${type}`), undefined);
		}
	}

	// Without the time it is a file like the others
	t.is(show(makeDocument([])).itemType, 'file');
});

test('a link that is hidden behind words is shown', t => {
	const {parsed} = read(
		makeMessage(5, ALICE, {
			message: 'Look here now',
			entities: [
				{
					_: 'messageEntityTextUrl',
					offset: 5,
					length: 4,
					url: 'https://example.com/other',
				},
			],
		}),
		makeMessage(6, ALICE, {
			message: 'example.com/a',
			entities: [{_: 'messageEntityUrl', offset: 0, length: 13}],
		}),
		makeMessage(7, ALICE, {
			message: 'Open',
			entities: [
				{
					_: 'messageEntityTextUrl',
					offset: 0,
					length: 4,
					url: 'tg://settings',
				},
			],
		}),
	);
	t.like(parsed[0], {
		itemType: 'text',
		text: 'Look here (https://example.com/other) now',
	});
	t.deepEqual(parsed[1]?.itemType === 'link' && parsed[1].link, {
		url: 'https://example.com/a',
		text: 'example.com/a',
	});
	t.like(parsed[2], {itemType: 'text', text: 'Open (tg://settings)'});
});

const sticker: tl.RawDocumentAttributeSticker = {
	_: 'documentAttributeSticker',
	alt: '🐢',
	stickerset: {_: 'inputStickerSetEmpty'},
};

function makeSticker(
	mimeType: string,
	withThumb = true,
): tl.RawMessageMediaDocument {
	const {document} = makeDocument([
		sticker,
		{_: 'documentAttributeImageSize', w: 512, h: 400},
	]);
	if (document?._ !== 'document') throw new Error('Missing document');
	return {
		_: 'messageMediaDocument',
		document: {...document, mimeType, thumbs: withThumb ? document.thumbs : []},
	};
}

test('a sticker uses the WebP original, or only the still of an animation', t => {
	for (const mime of ['image/webp', 'application/x-tgsticker', 'video/webm']) {
		const {memory, first} = read(
			makeMessage(5, ALICE, {message: '', media: makeSticker(mime)}),
		);
		if (first.itemType !== 'media') throw new Error('Missing sticker picture');
		const original = mime === 'image/webp';
		t.true(first.media.isSticker);
		t.is(first.caption, '🐢');
		t.is(first.media.photos.length, 1);
		const [photo] = first.media.photos;
		t.is(photo?.width, original ? 512 : 32);
		t.is(memory.getFile(photo!.ref)?.location.thumbSize, original ? '' : 'm');
		t.is(Boolean(memory.getFile(`${first.id}#document-77-`)), original);
	}

	const {first, memory} = read(
		makeMessage(5, ALICE, {
			message: '',
			media: {...makeSticker('image/webp'), ttlSeconds: 30},
		}),
	);
	t.is(first.itemType, 'placeholder');
	t.is(memory.getFile(`${first.id}#document-77-`), undefined);
	t.is(memory.getFile(`${first.id}#document-77-m`), undefined);
});

test('what this app cannot show says what it is', t => {
	const text = (message: Message) =>
		message.itemType === 'placeholder' ? message.text : message.itemType;
	t.is(text(show(makeSticker('application/x-tgsticker', false))), '🐢 Sticker');
	t.is(
		text(
			show({
				_: 'messageMediaContact',
				phoneNumber: '390000000000',
				firstName: 'Carol',
				lastName: '',
				vcard: '',
				userId: 0,
			}),
		),
		'Contact: Carol, +390000000000',
	);
	t.is(text(show({_: 'messageMediaDice', value: 4, emoticon: '🎲'})), '🎲 4');
	t.regex(text(show({_: 'messageMediaUnsupported'})), /cannot show/);
	// If there are words, those can be read
	t.like(show({_: 'messageMediaUnsupported'}, 'Hello'), {
		itemType: 'text',
		text: 'Hello',
	});
	t.is(
		show({
			_: 'messageMediaGeo',
			geo: {_: 'geoPoint', lat: 1.5, long: 2.5, accessHash: Long.ONE},
		}).itemType,
		'link',
	);
});

const describe = (
	action: tl.TypeMessageAction,
	fromId = ALICE,
): string | undefined => {
	const {first} = read({
		_: 'messageService',
		id: 5,
		peerId: toPeer(GROUP),
		fromId: toPeer(fromId),
		date: 1_760_000_000,
		action,
	});
	return first.itemType === 'placeholder'
		? `${first.username}: ${first.text}`
		: undefined;
};

test('what people do in a chat is told in words', t => {
	t.is(
		describe({_: 'messageActionChatAddUser', users: [BOB]}),
		'Alice: Added Bob Example',
	);
	t.is(
		describe({_: 'messageActionChatAddUser', users: [ALICE]}),
		'Alice: Joined',
	);
	t.is(
		describe({_: 'messageActionChatDeleteUser', userId: ALICE}),
		'Alice: Left',
	);
	t.is(
		describe({
			_: 'messageActionPhoneCall',
			callId: Long.ONE,
			reason: {_: 'phoneCallDiscardReasonMissed'},
		}),
		'Alice: Missed call',
	);
	t.regex(describe({_: 'messageActionEmpty'}) ?? '', /Something happened/);
});

test('who writes, and in which chat', t => {
	const {parsed} = read(
		makeMessage(1, ALICE),
		makeMessage(2, ALICE, {out: true}),
		makeMessage(3, GROUP, {fromId: toPeer(BOB)}),
		makeMessage(4, CHANNEL, {fromId: undefined}),
		makeMessage(5, SELF, {fromId: toPeer(SELF)}),
		makeMessage(6, 2999),
		{_: 'messageEmpty', id: 7},
	);
	t.deepEqual(
		parsed.map(({threadId, userId, username, isOutgoing}) => [
			threadId,
			userId,
			username,
			isOutgoing,
		]),
		[
			[alice, alice, 'Alice', false],
			[alice, String(SELF), 'Me', true],
			[group, bob, 'Bob Example', false],
			[channel, channel, 'News of the sea', false],
			[String(SELF), String(SELF), 'Me', true],
			['2999', '2999', 'Someone', false],
		],
	);
});

test('photos sent together stay close, in order', t => {
	const groupedId = Long.fromNumber(9);
	const together = [7, 5, 6].map(id =>
		makeMessage(id, ALICE, {
			date: 1_760_000_000,
			groupedId,
			media: {_: 'messageMediaPhoto', photo},
		}),
	);
	const {parsed} = read(...together);
	t.deepEqual(
		parsed.map(({id}) => id),
		[`${alice}/5`, `${alice}/6`, `${alice}/7`],
	);
	const moments = parsed.map(({microseconds}) => microseconds!);
	t.deepEqual(
		moments,
		[...moments].sort((a, b) => a - b),
	);
	t.is(new Set(moments).size, 3);
});

test('a reaction cannot write outside of its place', t => {
	const count = (emoticon: string): tl.RawReactionCount => ({
		_: 'reactionCount',
		reaction: {_: 'reactionEmoji', emoticon},
		count: 1,
	});
	const reactions: tl.RawMessageReactions = {
		_: 'messageReactions',
		results: [count('\u001B[2J👍\u202E'), count('\u001B[2J')],
		recentReactions: [
			{
				_: 'messagePeerReaction',
				peerId: toPeer(BOB),
				date: 0,
				reaction: {_: 'reactionEmoji', emoticon: '\u001B[2J👍\u202E'},
			},
		],
	};
	// As they come live, when nothing else looks at them
	t.deepEqual(parseReactions(reactions, String(SELF)), [
		{emoji: '👍', senderId: bob},
	]);
	const {first} = read(makeMessage(5, GROUP, {reactions}));
	t.deepEqual(first.reactions, [{emoji: '👍', senderId: bob}]);
});

test('many reactions do not become an endless list', t => {
	const {first} = read(
		makeMessage(5, CHANNEL, {
			reactions: {
				_: 'messageReactions',
				results: [
					{
						_: 'reactionCount',
						reaction: {_: 'reactionEmoji', emoticon: '🔥'},
						count: 250_000,
					},
				],
			},
		}),
	);
	t.is(first.reactions?.length, 999);
});
