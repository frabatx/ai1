/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'ava';
import {Jimp} from 'jimp';
import type {Hub} from '../source/chat/hub.js';
import type {MediaMessage} from '../source/chat/types.js';
import type {ChatCommandContext} from '../source/chat/chat-commands.js';
import {getMediaTexts, getThumbnail} from '../source/chat/message-display.js';
import {getMessagePreviewText} from '../source/chat/thread-utils.js';
import {toViewerItem} from '../source/chat/viewable.js';
import {parseClipboard} from '../source/media/clipboard.js';
import {
	findDroppedFiles,
	parseDroppedPaths,
} from '../source/utils/path-utils.js';
import {notLoadedMessage} from '../source/utils/error-text.js';
import {FakeConnector, makeMessage, makeThread} from './_fake-chat.js';
import {makeVideo} from './_made-up-video.js';
import {dataDir} from './_temporary-home.js';

const {expandEmojis, emojiNames, suggestEmoji} =
	await import('../source/utils/emoji.js');
const {chatCommands, isChatCommand, parseAndDispatchChatCommand} =
	await import('../source/chat/chat-commands.js');

const thread = makeThread('alice');

function makeContext(changes: Partial<ChatCommandContext> = {}) {
	const connector = new FakeConnector();
	const context: ChatCommandContext = {
		// With one service, what is asked of it is the same
		hub: connector as unknown as Hub,
		thread,
		messages: [],
		isReady: true,
		clearSelection() {},
		async onUpload(read) {
			await connector.sendMedia(thread.id, await read(), 'keep');
		},
		...changes,
	};
	return {connector, context};
}

const directory = path.join(dataDir, 'to-send');

test.before(async () => {
	await fs.mkdir(directory, {recursive: true});
	const photo: Uint8Array = await new Jimp({
		width: 40,
		height: 30,
		color: 0xff_00_00_ff,
	}).getBuffer('image/png');
	await fs.writeFile(path.join(directory, 'my photo.png'), photo);
	await fs.writeFile(path.join(directory, 'clip.mp4'), makeVideo());
});

// ── :upload and :download ─────────────────────────────────────────────────────

test(':upload sends a photo however its path is written', async t => {
	const photo = path.join(directory, 'my photo.png');
	// Autocomplete adds a "#"
	for (const typed of [
		photo,
		photo.replaceAll(' ', String.raw`\ `),
		`"${photo}"`,
		`'${photo}'`,
		`#${photo}`,
		`#"${photo}"`,
	]) {
		const {connector, context} = makeContext();
		// eslint-disable-next-line no-await-in-loop
		await chatCommands['upload']!.handler(typed, context);
		t.deepEqual(connector.names(), ['photo alice 40x30 keep'], `for ${typed}`);
	}
});

test(':upload sends as many photos and videos as it is given', async t => {
	const photo = path.join(directory, 'my photo.png');
	const video = path.join(directory, 'clip.mp4');
	for (const typed of [`"${photo}" ${video}`, `#"${photo}" #${video}`]) {
		const {context} = makeContext();
		const kinds: string[][] = [];
		// eslint-disable-next-line no-await-in-loop
		await chatCommands['upload']!.handler(typed, {
			...context,
			async onUpload(read) {
				const media = await read();
				kinds.push(media.map(({kind}) => kind));
			},
		});
		t.deepEqual(kinds, [['photo', 'video']], `for ${typed}`);
	}
});

test(':upload takes its place before it looks for the files', async t => {
	let isAsked = false;
	const {context} = makeContext({
		async onUpload() {
			isAsked = true;
		},
	});
	const upload = parseAndDispatchChatCommand(':upload not-there.png', context);
	t.true(isAsked);
	const {isDone} = await upload;
	t.true(isDone);
	const {context: other} = makeContext();
	t.is(
		await chatCommands['upload']!.handler('', other),
		'Usage: :upload <path-to-file>',
	);
});

test(':upload sends nothing but photos and videos', async t => {
	const {connector, context} = makeContext();
	const upload = async (typed = '') =>
		chatCommands['upload']!.handler(typed, context);
	const video = path.join(directory, 'clip.mp4');
	const text = path.join(directory, 'clip.txt');
	await fs.writeFile(text, 'not a video');
	await t.throwsAsync(upload(text), {message: /^Only photos and MP4/});
	// Not even the others, if one of them cannot go
	await t.throwsAsync(upload(`${video} ${text}`));
	t.is(await upload(), 'Usage: :upload <path-to-file>');
	await t.throwsAsync(upload(path.join(directory, 'missing.mp4')));
	t.deepEqual(connector.names(), []);
	await upload(video);
	t.deepEqual(connector.names(), ['video alice 640x360 keep']);
});

test('a sticker uses its thumbnail in chat and the original format for downloads', async t => {
	const message: MediaMessage = {
		...makeMessage('alice', ''),
		id: 'sticker',
		itemType: 'media' as const,
		caption: '🐢',
		media: {
			id: 'm',
			isSticker: true,
			kind: 'photo' as const,
			photos: [{ref: 'still'}, {ref: 'picture', width: 512, height: 512}],
			videos: [],
		},
	};
	t.is(getThumbnail(message)?.ref, 'still');
	t.is(toViewerItem(message.media, 'Sticker')?.file.ref, 'picture');
	t.is(getMessagePreviewText(message), 'Sticker: 🐢');
	t.deepEqual(getMediaTexts(message), {label: 'Sticker', text: '🐢'});

	const {context} = makeContext({
		messages: [message],
		selectedMessageId: message.id,
	});
	const saved = path.join(dataDir, 'downloads/media_sticker.png');
	t.is(
		await chatCommands['download']!.handler('', context),
		`Saved in ${saved}`,
	);
	const bytes = await fs.readFile(saved);
	t.is(bytes.toString('ascii', 1, 4), 'PNG');
});

test(':download never writes over a file', async t => {
	const message = {
		...makeMessage('alice', ''),
		id: '../../away',
		itemType: 'media' as const,
		media: {
			id: 'm',
			kind: 'photo' as const,
			photos: [{ref: 'picture', width: 1, height: 1}],
			videos: [],
		},
	};
	const {context} = makeContext({
		messages: [message],
		selectedMessageId: message.id,
	});
	const download = async (typed = '') =>
		chatCommands['download']!.handler(typed, context);

	// Whatever its id is, it stays in the folder
	const saved = path.join(dataDir, 'downloads/media_______away.jpg');
	t.is(await download(), `Saved in ${saved}`);
	const {size} = await fs.stat(saved);
	t.true(size > 0);
	const other = path.join(directory, 'mine.jpg');
	await fs.writeFile(other, 'mine');
	t.is(await download(other), `Already there: ${other}`);
	t.is(await fs.readFile(other, 'utf8'), 'mine');
});

// ── :settings command ─────────────────────────────────────────────────────────

test('both :settings and /settings open the settings', async t => {
	let opened = 0;
	const context: ChatCommandContext = {
		...makeContext().context,
		onOpenSettings() {
			opened++;
		},
	};
	const withColon = await parseAndDispatchChatCommand(':settings', context);
	const withSlash = await parseAndDispatchChatCommand('/settings', context);
	t.true(withColon.isCommand && withSlash.isCommand);
	t.is(opened, 2);

	// Any other text starting with a slash is a message
	const message = await parseAndDispatchChatCommand('/settingsfoo', context);
	t.false(message.isCommand);
});

// ── Requests and mistakes ─────────────────────────────────────────────────────

test('commands that would answer a request are refused until it is accepted', async t => {
	const {connector, context} = makeContext({
		thread: {...thread, isRequest: true},
	});
	for (const command of [':upload a.png', ':react', ':unsend', ':reply hi']) {
		// eslint-disable-next-line no-await-in-loop
		const result = await parseAndDispatchChatCommand(command, context);
		t.like(result, {isCommand: true, isDone: false});
		t.regex(result.systemMessage!, /Accept the request first/);
	}

	const view = await parseAndDispatchChatCommand(':view', context);
	t.true(view.isDone);
	t.deepEqual(connector.names(), []);
});

test('nothing leaves before the chat is loaded', async t => {
	// Someone found by searching has no chat yet: it would go nowhere, or worse
	const {connector, context} = makeContext();
	const photo = path.join(directory, 'my photo.png');
	for (const command of [
		`:upload ${photo}`,
		':react',
		':unsend',
		':reply hi',
	]) {
		// eslint-disable-next-line no-await-in-loop
		const result = await parseAndDispatchChatCommand(command, {
			...context,
			isReady: false,
		});
		t.like(result, {isDone: false, systemMessage: notLoadedMessage});
	}

	t.deepEqual(connector.names(), []);
});

test('an answer is sent as it was written', async t => {
	const message = makeMessage('alice', 'one');
	const answers: string[][] = [];
	const {context} = makeContext({
		messages: [message],
		selectedMessageId: message.id,
	});
	await parseAndDispatchChatCommand(':reply  two\n  lines', {
		...context,
		async onReply(text, original) {
			answers.push([text, original.id]);
		},
	});
	t.deepEqual(answers, [['two\n  lines', message.id]]);
});

test('what is not done says so, to give the text back', async t => {
	for (const command of [':replu hello', ':reply hello', ':constructor']) {
		// eslint-disable-next-line no-await-in-loop
		const result = await parseAndDispatchChatCommand(
			command,
			makeContext().context,
		);
		t.like(result, {isCommand: true, isDone: false});
	}
});

test('portable - Windows Terminal paths keep drive letters, backslashes, spaces and apostrophes', t => {
	t.deepEqual(
		parseDroppedPaths(
			String.raw`"C:\My photos\été.png" 'D:\it''s here.mov' E:/file.jpg`,
		),
		[
			String.raw`C:\My photos\été.png`,
			String.raw`D:\it's here.mov`,
			'E:/file.jpg',
		],
	);
	t.deepEqual(parseDroppedPaths('C:\\folder\\file.png\r\nD:\\p.jpg'), [
		String.raw`C:\folder\file.png`,
		String.raw`D:\p.jpg`,
	]);
	for (const text of [
		String.raw`look C:\p.jpg`,
		String.raw`C:\p.jpg please`,
		'C:relative.png',
		String.raw`"C:\x.png`,
		'https://example.test/a.jpg',
	]) {
		t.is(parseDroppedPaths(text), undefined);
	}
});

test('portable - a quoted local file can be dropped on this system', async t => {
	await fs.mkdir(dataDir, {recursive: true});
	const file = path.join(dataDir, 'a b.png');
	await fs.writeFile(file, 'placeholder');
	t.deepEqual(await findDroppedFiles(`"${file}"`), [file]);
	t.is(await findDroppedFiles(`"${file}" "${file}.missing"`), undefined);
});

test('portable - the clipboard handles one copied file as a list, a PNG or Unicode text', t => {
	const files = [String.raw`C:\Folder name\à.png`];
	t.deepEqual(parseClipboard(JSON.stringify({files})), {files});
	t.deepEqual(parseClipboard('{"picture":"YWJj"}'), {
		picture: Buffer.from('abc'),
	});
	t.deepEqual(parseClipboard('{"text":"  è  "}'), {text: '  è  '});
});

test('only complete known shortcodes can turn a leading colon into a message', t => {
	t.false(isChatCommand(':heart: hi'));
	t.false(isChatCommand(':+1:'));
	t.true(isChatCommand(':reply :heart:'));
	t.true(isChatCommand(':unsend'));
	t.true(isChatCommand(':smile'));
	t.true(isChatCommand(':unknown_name:'));
	t.is(
		expandEmojis(':smile: :smiile: :+1: :-1: 10:30:45'),
		'😄 :smiile: 👍 👎 10:30:45',
	);
	t.is(emojiNames('hello 👨‍👩‍👧‍👦 ❤️ 123'), 'hello :man_woman_girl_boy: :heart: 123');
	t.is(suggestEmoji('smi')[0]?.emoji, '😄');
});

test('emoticons become emoji in prose and can start a message', t => {
	t.is(
		expandEmojis("hello <3 and </3, <3<3!\n:) ;-) :D :* :-P :( :'("),
		'hello ❤️ and 💔, ❤️❤️!\n🙂 😉 😄 😘 😛 🙁 😢',
	);
	t.is(expandEmojis(':) :heart: :D!'), '🙂 ❤️ 😄!');
	for (const text of [':)', ':-) hi', ':D!', ':*', ':(']) {
		t.false(isChatCommand(text), `Checking ${text}`);
	}

	for (const text of [':help', ':reply :)', ':download', ':Demo', ':DRAFT']) {
		t.true(isChatCommand(text), `Checking ${text}`);
	}
});

test('emoticons leave numbers, addresses and code alone', t => {
	for (const text of [
		'1<3 and x<3 and <30 and <3.14 and <3rd',
		'12:30 https://example.test/a:) http://host/<3',
		String.raw`abc:D xyz:* C:\tmp\file.txt`,
		'`n <3 && ok` and `:) inside`',
		'```\ncode :)\n<3\n```',
	])
		t.is(expandEmojis(text), text);
});

test('the react command accepts a heart emoticon', async t => {
	const message = makeMessage('alice', 'hello');
	const {connector, context} = makeContext({
		messages: [message],
		selectedMessageId: message.id,
	});
	await parseAndDispatchChatCommand(':react <3', context);
	t.deepEqual(connector.names(), [`react alice ${message.id} ❤️`]);
});
