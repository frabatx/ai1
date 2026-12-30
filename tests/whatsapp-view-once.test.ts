/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import {Buffer} from 'node:buffer';
import test from 'ava';
import {
	WAMessageStatus,
	WAMessageStubType,
	type proto,
	type WAMessage,
} from 'baileys';
import {
	anna,
	annaHidden,
	bruno,
	group,
	inChat,
	makeBoom,
	makeMessage,
	me,
	openEngine,
	toBytes,
	mineIn,
} from './_whatsapp.js';

const mediaKey = Buffer.alloc(32, 7);
const directPath = '/v/secret-path';
const image = {
	imageMessage: {
		mediaKey,
		directPath,
		url: 'https://mmg.whatsapp.net/secret-address',
		jpegThumbnail: toBytes('small'),
		viewOnce: true,
	},
};
/** Whichever way it comes wrapped, and also if it says it only once */
const wrappings: Record<string, proto.IMessage> = {
	flag: image,
	first: {viewOnceMessage: {message: image}},
	second: {viewOnceMessageV2: {message: {imageMessage: {mediaKey}}}},
	third: {viewOnceMessageV2Extension: {message: {imageMessage: {mediaKey}}}},
	disappearing: {
		ephemeralMessage: {
			message: {viewOnceMessageV2: {message: {imageMessage: {mediaKey}}}},
		},
	},
	corrected: {
		editedMessage: {
			message: {viewOnceMessageV2: {message: {imageMessage: {mediaKey}}}},
		},
	},
	deep: {
		editedMessage: {
			message: {
				ephemeralMessage: {
					message: {viewOnceMessage: {message: {imageMessage: {mediaKey}}}},
				},
			},
		},
	},
};

/** Whether something has what is needed to get the photo again */
const hasSecrets = (value: unknown): boolean => {
	const text = JSON.stringify(value, (_key, item: unknown) =>
		item instanceof Uint8Array ||
		(typeof item === 'object' &&
			item !== null &&
			'type' in item &&
			'data' in item)
			? Buffer.from(
					(item as {data?: number[]}).data ?? (item as Uint8Array),
				).toString('hex')
			: item,
	);
	return [mediaKey.toString('hex'), 'secret', toBytes('small')]
		.map(secret =>
			typeof secret === 'string' ? secret : Buffer.from(secret).toString('hex'),
		)
		.some(secret => text.includes(secret));
};

test('however it is wrapped, what is to view once is never a photo like the others', async t => {
	const {engine, receive, getSocket} = await openEngine();
	for (const [name, content] of Object.entries(wrappings)) {
		receive(makeMessage({id: name}, content));
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const message = await engine.getMessage(anna, inChat(anna, name));
		t.like(message, {itemType: 'view_once', openCount: 0}, `As ${name}`);
	}

	// In something that is not known, or that is not a photo
	receive(
		makeMessage({id: 'A'}, {spoilerMessage: {message: wrappings['first']}}),
		makeMessage(
			{id: 'B'},
			{viewOnceMessage: {message: {conversation: 'Read and forget'}}},
		),
	);
	for (const id of ['A', 'B']) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const message = await engine.getMessage(anna, inChat(anna, id));
		t.is(message?.itemType, 'placeholder');
		// eslint-disable-next-line no-await-in-loop -- as above
		await engine.sendText(anna, 'Nice', {
			sendingId: id,
			replyToId: inChat(anna, id),
		});
	}

	t.false(hasSecrets(getSocket().sent));
	t.false(JSON.stringify(getSocket().sent).includes('forget'));
});

test('answering it does not give the photo again', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage({id: 'CLOSED'}, wrappings['first'], 1),
		makeMessage({id: 'OPEN'}, wrappings['first'], 2),
	);
	await engine.markAsOpened(anna, inChat(anna, 'OPEN'));
	for (const [index, id] of ['CLOSED', 'OPEN'].entries()) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await engine.sendText(anna, 'Nice', {
			sendingId: id,
			replyToId: inChat(anna, id),
		});
		const {contextInfo} = getSocket().sent[index]!.message.extendedTextMessage!;
		t.is(contextInfo?.stanzaId, id);
		// It says what it was, and nothing more
		t.true(contextInfo?.quotedMessage?.imageMessage?.viewOnce);
		t.false(hasSecrets(contextInfo));
	}
});

test('once opened, nothing of it is left', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(
		makeMessage({id: 'HERE'}, wrappings['first'], 1),
		makeMessage({id: 'PHONE'}, wrappings['first'], 2),
	);
	const refs = getLive('message').map(message =>
		message.itemType === 'view_once' ? message.media!.photos[0]!.ref : '',
	);
	await engine.markAsOpened(anna, inChat(anna, 'HERE'));
	const key = {id: 'PHONE', remoteJid: anna, fromMe: false};
	getSocket().emit('messages.update', [
		{key, update: {status: WAMessageStatus.PLAYED}},
	]);
	for (const ref of refs) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await t.throwsAsync(engine.download(ref).next(), {message: 'gone'});
	}

	for (const id of ['HERE', 'PHONE']) {
		// eslint-disable-next-line no-await-in-loop -- as above
		const message = await engine.getMessage(anna, inChat(anna, id));
		t.like(message, {itemType: 'view_once', isOver: true, media: undefined});
		// eslint-disable-next-line no-await-in-loop -- as above
		const raw = await getSocket().options.getMessage({
			id,
			remoteJid: anna,
			fromMe: false,
		});
		t.false(hasSecrets(raw));
	}

	// Who opened it on the phone does not open it here too, without a word
	await t.throwsAsync(engine.markAsOpened(anna, inChat(anna, 'PHONE')), {
		message: 'gone',
	});
	t.is(getSocket().receipts.length, 1);
});

test('a correction does not make a photo like the others of it', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, wrappings['first']));
	const correct = () => {
		getSocket().emit('messages.update', [
			{
				key: {id: 'A', remoteJid: anna, fromMe: false},
				update: {
					message: {
						editedMessage: {
							message: {imageMessage: {mediaKey, directPath, caption: 'Look'}},
						},
					},
				},
			},
		]);
	};

	correct();
	t.like(await engine.getMessage(anna, inChat(anna, 'A')), {
		itemType: 'view_once',
	});
	await engine.markAsOpened(anna, inChat(anna, 'A'));
	correct();
	t.like(await engine.getMessage(anna, inChat(anna, 'A')), {
		itemType: 'view_once',
		isOver: true,
	});
});

test('a small copy of it is not given before it is opened', async t => {
	const {engine, receive, getLive} = await openEngine();
	receive(
		makeMessage(
			{id: 'A'},
			{
				viewOnceMessage: {
					message: {videoMessage: {mediaKey, jpegThumbnail: toBytes('small')}},
				},
			},
		),
	);
	const [message] = getLive('message');
	t.is(message?.itemType, 'view_once');
	if (message?.itemType !== 'view_once') return;
	t.deepEqual(message.media?.photos, []);
	const still = JSON.stringify([anna, '/A', 'still']);
	await t.throwsAsync(engine.download(still).next(), {message: 'gone'});
});

test('one of mine does not open again', async t => {
	const {engine, receive} = await openEngine();
	receive(makeMessage({id: 'A', fromMe: true}, wrappings['first']));
	const message = await engine.getMessage(anna, mineIn(anna, 'A'));
	t.like(message, {itemType: 'view_once', media: undefined});
	const file = JSON.stringify([anna, '|A', 'file']);
	await t.throwsAsync(engine.download(file).next(), {message: 'gone'});
});

test('when WhatsApp gives it only to the phone the chat says that it came', async t => {
	const {receive, getLive} = await openEngine();
	// The library leaves only this
	receive(
		makeMessage(
			{id: 'A', isViewOnce: true} as WAMessage['key'] & {id: string},
			undefined,
		),
	);
	t.like(getLive('message')[0], {
		itemType: 'placeholder',
		text: 'View once: it can only be opened on your phone',
	});
});

test('answering what never came here does not stop the answer', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(
		makeMessage(
			{id: 'A', isViewOnce: true} as WAMessage['key'] & {id: string},
			undefined,
		),
	);
	await engine.sendText(anna, 'What was it?', {
		sendingId: '1',
		replyToId: inChat(anna, 'A'),
	});
	const {contextInfo} = getSocket().sent[0]!.message.extendedTextMessage!;
	t.is(contextInfo?.stanzaId, 'A');
});

test('the status of a group is not a message of the chat', async t => {
	const {engine, receive, getSocket} = await openEngine();
	const key = {remoteJid: group, participant: bruno};
	receive(
		makeMessage({...key, id: 'A'}, 'A message', 1),
		makeMessage(
			{...key, id: 'STATUS'},
			{groupStatusMessageV2: {message: {conversation: 'A status'}}},
			2,
		),
		makeMessage(
			{...key, id: 'OLD'},
			{
				ephemeralMessage: {
					message: {groupStatusMessage: {message: image}},
				},
			},
			3,
		),
		makeMessage({...key, id: 'B', participant: me, fromMe: true}, 'Mine', 4),
	);
	const {messages} = await engine.getMessages(group, {limit: 2});
	t.deepEqual(
		messages.map(({id}) => id),
		[inChat(group, 'A'), mineIn(group, 'B')],
	);
	await engine.markAsSeen(group, mineIn(group, 'B'));
	t.deepEqual(
		getSocket()
			.read.map(({id}) => id)
			.filter(id => id !== 'A'),
		[],
	);
});

/** The library says in the key that it can be seen only on the phone */
const once = (id: string): WAMessage['key'] & {id: string} => {
	const key: WAMessage['key'] & {id: string} = {id, isViewOnce: true};
	return key;
};

const wrap = (content: proto.IMessage, times: number): proto.IMessage =>
	times === 0
		? content
		: {ephemeralMessage: {message: wrap(content, times - 1)}};

test('however many times it is wrapped it stays protected', async t => {
	const {engine, receive} = await openEngine();
	for (const times of [9, 10, 11, 30]) {
		const id = `T${times}`;
		receive(makeMessage({id}, wrap(image, times)));
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const message = await engine.getMessage(anna, inChat(anna, id));
		t.is(message?.itemType, 'view_once', `Wrapped ${times} times`);
	}

	// Where nobody here knows what is in it
	receive(
		makeMessage(
			{id: 'DEEP'},
			wrap({spoilerMessage: {message: wrap(image, 20)}}, 20),
		),
		makeMessage(
			{id: 'HEAD'},
			{interactiveMessage: {header: {imageMessage: image.imageMessage}}},
		),
	);
	for (const id of ['DEEP', 'HEAD']) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		t.like(await engine.getMessage(anna, inChat(anna, id)), {
			itemType: 'placeholder',
			text: 'View once: it can only be opened on your phone',
		});
	}
});

test('what is not protected is not taken for something that is', async t => {
	const {engine, receive} = await openEngine();
	receive(
		makeMessage({id: 'PHOTO'}, wrap({imageMessage: {mediaKey, url: 'x'}}, 12)),
		// The answer to a photo to view once is a text like the others
		makeMessage(
			{id: 'ANSWER'},
			{
				extendedTextMessage: {
					text: 'Nice one',
					contextInfo: {
						stanzaId: 'A',
						participant: me,
						quotedMessage: {viewOnceMessage: {message: image}},
					},
				},
			},
		),
	);
	t.like(await engine.getMessage(anna, inChat(anna, 'PHOTO')), {
		itemType: 'media',
	});
	t.like(await engine.getMessage(anna, inChat(anna, 'ANSWER')), {
		itemType: 'text',
		text: 'Nice one',
	});
});

test('one sign that it is protected is enough, whenever it comes', async t => {
	const {engine, receive, getSocket} = await openEngine();
	const photo = {imageMessage: {mediaKey, directPath}};
	const closed = {messageStubType: WAMessageStubType.CIPHERTEXT};
	// In what comes first, in what comes in its place, and in a second copy
	receive(
		makeMessage(once('FIRST'), undefined, 1, closed),
		makeMessage({id: 'FIRST'}, photo, 1),
		makeMessage({id: 'THEN'}, undefined, 2, closed),
		makeMessage(once('THEN'), photo, 2),
		makeMessage({id: 'AGAIN'}, photo, 3),
		makeMessage({id: 'AGAIN'}, wrappings['first'], 3),
		makeMessage({id: 'UPDATE'}, undefined, 4, closed),
	);
	getSocket().emit('messages.update', [
		{
			key: {id: 'UPDATE', remoteJid: anna, fromMe: false},
			update: {key: once('UPDATE'), message: photo},
		},
	]);
	for (const id of ['FIRST', 'THEN', 'AGAIN', 'UPDATE']) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const message = await engine.getMessage(anna, inChat(anna, id));
		t.is(message?.itemType, 'view_once', `In ${id}`);
	}

	// Not from someone else, who can choose the same id
	const key = {id: 'G', remoteJid: group, participant: anna};
	receive(
		makeMessage(key, photo, 5),
		makeMessage({...key, participant: bruno}, wrappings['first'], 5),
	);
	t.like(await engine.getMessage(group, inChat(group, 'G')), {
		itemType: 'media',
	});
});

test('what was opened stays so when two chats become one', async t => {
	const {engine, receive, getSocket, getLive} = await openEngine();
	receive(makeMessage({id: 'A'}, wrappings['first'], 1));
	await engine.markAsOpened(anna, inChat(anna, 'A'));
	// The same one, under the other id
	receive(makeMessage({id: 'A', remoteJid: annaHidden}, wrappings['first'], 1));
	const copy = getLive('message').at(-1);
	const ref =
		copy?.itemType === 'view_once' ? copy.media!.photos[0]!.ref : 'none';
	getSocket().emit('lid-mapping.update', {lid: annaHidden, pn: anna});

	for (const chatId of [anna, annaHidden]) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await t.throwsAsync(engine.markAsOpened(chatId, inChat(chatId, 'A')), {
			message: 'gone',
		});
	}

	await t.throwsAsync(engine.download(ref).next(), {message: 'gone'});
	t.is(getSocket().receipts.length, 1);

	// Nor once it is no longer in memory, and comes again from the phone
	receive(
		...Array.from({length: 5001}, (_, index) =>
			makeMessage({id: `M${index}`, remoteJid: annaHidden}, 'Later', 5),
		),
	);
	t.is(await engine.getMessage(annaHidden, inChat(annaHidden, 'A')), undefined);
	getSocket().emit('messages.upsert', {
		messages: [
			makeMessage({id: 'A', remoteJid: annaHidden}, wrappings['first'], 1),
		],
		type: 'notify',
		requestId: 'made-up',
	});
	await t.throwsAsync(
		engine.markAsOpened(annaHidden, inChat(annaHidden, 'A')),
		{message: 'gone'},
	);
	t.is(getSocket().receipts.length, 1);
});

test('two openings together are one, and one that fails is none', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'A'}, wrappings['first'], 1));
	const open = async () => engine.markAsOpened(anna, inChat(anna, 'A'));
	getSocket().receiptError = makeBoom(428);
	await t.throwsAsync(open());
	// Nobody was told, and nothing was shown
	t.like(await engine.getMessage(anna, inChat(anna, 'A')), {openCount: 0});

	getSocket().receiptError = undefined;
	const results = await Promise.allSettled([open(), open()]);
	t.deepEqual(results.map(({status}) => status).sort(), [
		'fulfilled',
		'rejected',
	]);
	t.is(getSocket().receipts.length, 1);
	t.like(await engine.getMessage(anna, inChat(anna, 'A')), {isOver: true});
});

test('opened on the phone before it came here, it is over', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'Z'}, 'Hi', 0));
	getSocket().emit('messages.update', [
		{
			key: {id: 'A', remoteJid: anna, fromMe: false},
			update: {status: WAMessageStatus.PLAYED},
		},
	]);
	receive(makeMessage({id: 'A'}, wrappings['first'], 1));
	t.like(await engine.getMessage(anna, inChat(anna, 'A')), {isOver: true});
	await t.throwsAsync(engine.markAsOpened(anna, inChat(anna, 'A')), {
		message: 'gone',
	});
});

test('the reason on a missing photo protects the copy that follows', async t => {
	const {engine, receive} = await openEngine();
	const photo = {imageMessage: {mediaKey, directPath}};
	for (const reason of [
		'view_once',
		'view_once_unavailable_fanout',
		'sender_drop',
	]) {
		const key = {id: reason};
		receive(
			makeMessage(key, undefined, 0, {
				messageStubType: WAMessageStubType.CIPHERTEXT,
				messageStubParameters: ['Missing', reason],
			}),
			makeMessage(key, photo),
		);
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const message = await engine.getMessage(anna, inChat(anna, reason));
		t.is(message?.itemType, reason === 'sender_drop' ? 'media' : 'view_once');
	}
});

test('a late sign of protection also retires the normal download', async t => {
	const {engine, receive, getSocket} = await openEngine();
	const key = {id: 'PHOTO', remoteJid: anna, fromMe: false};
	receive(makeMessage(key, {imageMessage: {mediaKey}}));
	const id = inChat(anna, key.id);
	const before = await engine.getMessage(anna, id);
	t.is(before?.itemType, 'media');
	if (before?.itemType !== 'media') return;
	getSocket().emit('messages.update', [{key, update: {message: image}}]);
	const after = await engine.getMessage(anna, id);
	t.is(after?.itemType, 'view_once');
	if (after?.itemType !== 'view_once') return;
	const {ref} = before.media.photos[0]!;
	t.not(after.media!.photos[0]!.ref, ref);
	await t.throwsAsync(engine.download(ref).next(), {message: 'gone'});
});

test('a photo opened on the phone stays closed even before the first message of the chat', async t => {
	const {engine, receive, getSocket} = await openEngine();
	const key = {id: 'FIRST', remoteJid: anna, fromMe: false};
	getSocket().emit('messages.update', [
		{key, update: {status: WAMessageStatus.PLAYED}},
	]);
	receive(makeMessage(key, image));
	t.like(await engine.getMessage(anna, inChat(anna, key.id)), {
		isOver: true,
		media: undefined,
	});
});

test('a second copy can say the phone has already opened it', async t => {
	const {engine, receive} = await openEngine();
	const key = {id: 'PHOTO'};
	receive(
		makeMessage(key, image),
		makeMessage(key, image, 0, {status: WAMessageStatus.PLAYED}),
	);
	t.like(await engine.getMessage(anna, inChat(anna, key.id)), {
		isOver: true,
		media: undefined,
	});
});

test('an opened photo is never ordinary when it comes back without the flag', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'PHOTO'}, image));
	await engine.markAsOpened(anna, inChat(anna, 'PHOTO'));
	receive(
		...Array.from({length: 5001}, (_, index) =>
			makeMessage({id: `X${index}`}, 'Later', 5),
		),
	);
	getSocket().emit('messages.upsert', {
		messages: [
			makeMessage({id: 'PHOTO'}, {imageMessage: {mediaKey, directPath}}),
		],
		type: 'notify',
		requestId: 'again',
	});
	t.like(await engine.getMessage(anna, inChat(anna, 'PHOTO')), {
		itemType: 'view_once',
		isOver: true,
		media: undefined,
	});
});

test('the first sign can be on an update or a copy no longer in memory', async t => {
	const {engine, receive, getSocket} = await openEngine();
	receive(makeMessage({id: 'BEFORE'}, image));
	receive(
		...Array.from({length: 5001}, (_, index) =>
			makeMessage({id: `X${index}`}, 'Later', 5),
		),
	);
	const key = {id: 'UPDATE', remoteJid: anna, fromMe: false};
	getSocket().emit('messages.update', [{key, update: {message: image}}]);
	const photo = {imageMessage: {mediaKey, directPath}};
	receive(makeMessage({id: 'BEFORE'}, photo), makeMessage(key, photo));
	for (const id of ['BEFORE', 'UPDATE']) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		t.like(await engine.getMessage(anna, inChat(anna, id)), {
			itemType: 'view_once',
			openCount: 0,
		});
	}
});
