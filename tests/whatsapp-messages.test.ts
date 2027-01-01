/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {WAMessageStubType as Stub, type proto, type WAMessage} from 'baileys';
import {
	getDownloadable,
	getStill,
	parseContent,
	toFileName,
} from '../source/connectors/whatsapp/worker/message-parser.js';
import type {Maybe} from '../source/connectors/whatsapp/worker/maybe.js';
import {anna, bruno, makeMessage, toBytes} from './_whatsapp.js';

const context = {
	getName: (jid: Maybe<string>) =>
		({[anna]: 'Anna', [bruno]: 'Bruno'})[jid ?? ''] ?? 'Someone',
	makeRef: (part: string) => `ref-${part}`,
};
const parse = (content: proto.IMessage, rest: Partial<WAMessage> = {}) =>
	parseContent(makeMessage({id: 'A'}, content, 0, rest), context);
const parseStub = (type: number, ...parameters: string[]) =>
	parseContent(
		makeMessage({id: 'A'}, undefined, 0, {
			messageStubType: type,
			messageStubParameters: parameters,
		}),
		context,
	);

test('texts, with names in place of the numbers of who is mentioned', t => {
	t.deepEqual(parse({conversation: 'Hi'}), {itemType: 'text', text: 'Hi'});
	t.deepEqual(
		parse({
			extendedTextMessage: {
				text: 'Ask @15550100002',
				contextInfo: {mentionedJid: [bruno]},
			},
		}),
		{itemType: 'text', text: 'Ask @Bruno'},
	);
});

test('a link opens only what is written', t => {
	const url = 'https://example.com/page';
	t.deepEqual(
		parse({extendedTextMessage: {text: `See ${url}`, matchedText: url}}),
		{itemType: 'link', link: {url, text: `See ${url}`}},
	);
	t.deepEqual(
		parse({
			extendedTextMessage: {
				text: 'See https://example.com',
				matchedText: 'https://elsewhere.example',
			},
		}),
		{itemType: 'text', text: 'See https://example.com'},
	);
	t.is(
		parse({
			extendedTextMessage: {text: 'file:///x', matchedText: 'file:///x'},
		})?.itemType,
		'text',
	);
});

test('photos, videos and GIFs, with what is written with them', t => {
	t.deepEqual(
		parse({imageMessage: {width: 40, height: 30, caption: 'The sea'}}),
		{
			itemType: 'media',
			media: {
				id: 'ref-file',
				kind: 'photo',
				photos: [{ref: 'ref-file', width: 40, height: 30}],
				videos: [],
			},
			caption: 'The sea',
		},
	);
	const gif = {
		videoMessage: {gifPlayback: true, jpegThumbnail: toBytes('small')},
	};
	const parsed = parse(gif);
	t.is(parsed?.itemType, 'media');
	if (parsed?.itemType !== 'media') return;
	t.is(parsed.media.kind, 'video');
	t.deepEqual(parsed.media.photos, [{ref: 'ref-still'}]);
	t.is(parsed.media.videos.length, 1);
	t.deepEqual(
		[...getStill(makeMessage({id: 'A'}, gif))!],
		[...toBytes('small')],
	);
});

test('voice messages have a length and a wave, other sounds are files', t => {
	const voice = parse({
		audioMessage: {
			ptt: true,
			seconds: 7,
			waveform: new Uint8Array([0, 50, 100]),
		},
	});
	t.deepEqual(voice, {
		itemType: 'voice',
		file: {ref: 'ref-file'},
		durationMs: 7000,
		waveform: [0, 50, 100],
	});
	const song = parse({
		audioMessage: {mimetype: 'audio/mp4; codecs=x', fileLength: 1200},
	});
	t.is(song?.itemType, 'file');
	if (song?.itemType !== 'file') return;
	t.is(song.name, 'Audio.m4a');
	t.is(song.size, 1200);
});

test('the name of a file is never a path', t => {
	const file = parse({
		documentMessage: {fileName: '../../.zshrc', fileLength: 10},
	});
	t.is(file?.itemType, 'file');
	t.is(file?.itemType === 'file' && file.name, 'zshrc');
	t.is(toFileName(String.raw`C:\Windows\run.exe`), 'run.exe');
	t.is(toFileName('/'), 'Document');
	t.is(toFileName(undefined), 'Document');
	t.true(toFileName('x'.repeat(5000)).length <= 500);
});

test('a sticker is a picture if one came with it, or says what it is', t => {
	t.is(
		parse({stickerMessage: {pngThumbnail: toBytes('png')}})?.itemType,
		'media',
	);
	t.deepEqual(parse({stickerMessage: {}}), {
		itemType: 'placeholder',
		text: 'Sticker',
	});
	t.deepEqual(parse({stickerMessage: {emojis: '😺'}}), {
		itemType: 'placeholder',
		text: 'Sticker: 😺',
	});
});

test('a WebP sticker can be opened even without an embedded thumbnail', t => {
	const stickerMessage = {
		mediaKey: toBytes('key'),
		directPath: '/photo',
		mimetype: 'image/webp',
		width: 512,
		height: 480,
		emojis: '😺',
	};
	const file = {ref: 'ref-file', width: 512, height: 480};
	t.like(parse({stickerMessage}), {
		itemType: 'media',
		caption: '😺',
		media: {isSticker: true, photos: [file]},
	});
	const both = {
		stickerMessage: {...stickerMessage, pngThumbnail: toBytes('small')},
	};
	t.like(parse(both), {
		media: {isSticker: true, photos: [{ref: 'ref-still'}, file]},
	});
	t.like(parse({viewOnceMessageV2: {message: both}}), {
		itemType: 'placeholder',
	});
	t.like(parse({stickerMessage: {...stickerMessage, mediaKey: null}}), {
		itemType: 'placeholder',
	});

	const vector = {lottieStickerMessage: {message: both}};
	t.like(parse(vector), {
		media: {isSticker: true, photos: [{ref: 'ref-still'}]},
	});
	t.deepEqual(
		[...getStill(makeMessage({id: 'A'}, vector))!],
		[...toBytes('small')],
	);
	t.like(parse({lottieStickerMessage: {message: {stickerMessage}}}), {
		itemType: 'placeholder',
	});
});

test('view once: with the photo if it came, and without making it up', t => {
	const photo = {imageMessage: {mediaKey: toBytes('key'), viewOnce: true}};
	const open = parse({viewOnceMessageV2: {message: photo}});
	t.like(open, {itemType: 'view_once', mediaKind: 'photo', openCount: 0});
	t.truthy(open?.itemType === 'view_once' && open.media);

	const empty = parse({viewOnceMessage: {message: {videoMessage: {}}}});
	t.is(empty?.itemType, 'view_once');
	t.falsy(empty?.itemType === 'view_once' && empty.media);

	t.deepEqual(
		parseStub(Stub.CIPHERTEXT, 'No message', 'view_once_unavailable'),
		{
			itemType: 'placeholder',
			text: 'View once: it can only be opened on your phone',
		},
	);
});

test('what cannot be shown says what it is', t => {
	const getText = (content: proto.IMessage) => {
		const parsed = parse(content);
		return parsed?.itemType === 'placeholder' ? parsed.text : undefined;
	};

	t.is(
		getText({
			pollCreationMessageV3: {
				name: 'Pizza?',
				options: [{optionName: 'Yes'}, {optionName: 'No'}],
			},
		}),
		'Poll: Pizza? (Yes, No)',
	);
	t.is(getText({contactMessage: {displayName: 'Carla'}}), 'Contact: Carla');
	t.is(
		getText({groupInviteMessage: {groupName: 'Trip'}}),
		'Invitation to the group Trip',
	);
	t.is(getText({orderMessage: {}}), 'This can only be seen on your phone');
	// It changes something else: there is nothing to show
	t.is(parse({reactionMessage: {text: '👍'}}), undefined);
	t.is(parse({protocolMessage: {}}), undefined);
});

test('a place is a link to a map', t => {
	const place = parse({
		locationMessage: {degreesLatitude: 1.5, degreesLongitude: 2, name: 'Pier'},
	});
	t.is(place?.itemType, 'link');
	if (place?.itemType !== 'link') return;
	t.is(place.link.text, 'Location: Pier');
	t.true(place.link.url.startsWith('https://www.openstreetmap.org/?mlat=1.5&'));
});

test('service messages are in the words of who reads them', t => {
	const getText = (type: number, ...parameters: string[]) => {
		const parsed = parseStub(type, ...parameters);
		return parsed?.itemType === 'placeholder' ? parsed.text : undefined;
	};

	t.is(
		getText(Stub.GROUP_PARTICIPANT_ADD, JSON.stringify({id: bruno})),
		'Bruno joined the group',
	);
	t.is(
		getText(Stub.GROUP_PARTICIPANT_REMOVE, bruno),
		'Anna removed Bruno from the group',
	);
	t.is(getText(Stub.GROUP_CHANGE_SUBJECT, 'Trip'), 'Anna named the group Trip');
	t.is(getText(Stub.CALL_MISSED_VOICE), 'Missed voice call');
	t.is(
		getText(Stub.CHANGE_EPHEMERAL_SETTING, '86400'),
		'Anna turned on disappearing messages',
	);
	t.is(
		getText(Stub.CIPHERTEXT),
		'Waiting for this message, which may take a while',
	);
	t.is(getText(Stub.BIZ_INTRO_TOP), undefined);
});

test('what there is to download, whichever way it is wrapped', t => {
	const wrapped = makeMessage(
		{id: 'A'},
		{
			ephemeralMessage: {
				message: {
					documentWithCaptionMessage: {
						message: {documentMessage: {fileName: 'a.pdf'}},
					},
				},
			},
		},
	);
	t.is(getDownloadable(wrapped)?.type, 'document');
	t.is(getDownloadable(makeMessage({id: 'A'}, 'Hi')), undefined);
});
