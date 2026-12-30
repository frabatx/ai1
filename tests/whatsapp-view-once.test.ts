/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import {Buffer} from 'node:buffer';
import test from 'ava';
import {WAMessageStatus, type proto, type WAMessage} from 'baileys';
import {
	anna,
	bruno,
	group,
	inChat,
	makeMessage,
	me,
	openEngine,
	toBytes,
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
	const still = JSON.stringify([anna, 'A', 'still']);
	await t.throwsAsync(engine.download(still).next(), {message: 'gone'});
});

test('one of mine does not open again', async t => {
	const {engine, receive} = await openEngine();
	receive(makeMessage({id: 'A', fromMe: true}, wrappings['first']));
	const message = await engine.getMessage(anna, inChat(anna, 'A'));
	t.like(message, {itemType: 'view_once', media: undefined});
	const file = JSON.stringify([anna, 'A', 'file']);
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
		[inChat(group, 'A'), inChat(group, 'B')],
	);
	await engine.markAsSeen(group, inChat(group, 'B'));
	t.deepEqual(
		getSocket()
			.read.map(({id}) => id)
			.filter(id => id !== 'A'),
		[],
	);
});
