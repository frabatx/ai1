/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import test from 'ava';
import {downloadContentFromMessage, initAuthCreds} from 'baileys';
import {openSocket} from '../source/connectors/whatsapp/worker/library.js';
import {
	downloadMedia,
	lockMedia,
} from '../source/connectors/whatsapp/worker/media.js';
import {
	isWhatsAppHost,
	whatsappServers,
} from '../source/connectors/whatsapp/worker/network.js';
import {makeBoom} from './_whatsapp.js';

const library = path.dirname(createRequire(import.meta.url).resolve('baileys'));
const {serial} = test;
const originalFetch = globalThis.fetch;
test.afterEach.always(() => {
	globalThis.fetch = originalFetch;
});

/** What the servers give back, asked in pieces as the library does */
function serve(getBody: () => Uint8Array | undefined): string[] {
	const asked: string[] = [];
	globalThis.fetch = async input => {
		asked.push(String(input instanceof Request ? input.url : input));
		const body = getBody();
		return body
			? new Response(new Uint8Array(body))
			: new Response('', {status: 410});
	};

	return asked;
}

const read = async (pieces: AsyncIterable<Uint8Array>): Promise<Uint8Array> => {
	const all: Uint8Array[] = [];
	for await (const piece of pieces) all.push(piece);
	return Buffer.concat(all);
};

serial('what is locked here is opened by the library', async t => {
	// Around the length of the pieces, where it is easy to be wrong
	for (const length of [1, 15, 16, 65_509, 65_510, 65_536, 200_000]) {
		const data = Buffer.alloc(length, 'made up ');
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const locked = await lockMedia(data, 'video');
		serve(() => locked.body);
		const node = {
			mediaKey: locked.mediaKey,
			directPath: '/made-up',
			fileEncSha256: locked.fileEncSha256,
			fileSha256: locked.fileSha256,
		};
		// eslint-disable-next-line no-await-in-loop -- as above
		const stream = await downloadContentFromMessage(node, 'video');
		// eslint-disable-next-line no-await-in-loop -- as above
		t.true(data.equals(await read(stream)), String(length));
		t.deepEqual(
			[...locked.fileSha256],
			[...createHash('sha256').update(data).digest()],
		);
	}
});

serial('the pieces of a video are checked as the library does', async t => {
	const {encryptedStream} = (await import(
		path.join(library, 'Utils/messages-media.js')
	)) as {
		encryptedStream: (
			media: unknown,
			type: string,
			options: Record<string, unknown>,
		) => Promise<{
			mediaKey: Uint8Array;
			streamingSidecar: Uint8Array;
			encFilePath: string;
		}>;
	};
	for (const length of [1, 65_494, 65_510, 65_526, 131_060, 200_000]) {
		const data = Buffer.alloc(length, 'made up ');
		// eslint-disable-next-line no-await-in-loop -- one after the other
		const {mediaKey, streamingSidecar, encFilePath} = await encryptedStream(
			data,
			'video',
			{saveOriginalFileIfRequired: false},
		);
		// eslint-disable-next-line no-await-in-loop -- as above
		await fs.rm(encFilePath, {force: true});
		// eslint-disable-next-line no-await-in-loop -- as above
		const {sidecar} = await lockMedia(data, 'video', mediaKey);
		t.deepEqual([...sidecar], [...streamingSidecar], String(length));
	}
});

serial('something that was changed on the way is an error', async t => {
	const locked = await lockMedia(Buffer.from('a photo'), 'image');
	const changed = Buffer.from(locked.body);
	changed[0]! ^= 1;
	serve(() => changed);
	const {mediaKey, fileEncSha256, fileSha256} = locked;
	const node = {mediaKey, fileEncSha256, fileSha256, directPath: '/made-up'};
	await t.throwsAsync(
		read(downloadMedia(node, 'image', async () => undefined)),
	);
});

serial('what WhatsApp has deleted is asked to the phone, once', async t => {
	const data = Buffer.from('a photo');
	const locked = await lockMedia(data, 'image');
	const {mediaKey, fileEncSha256, fileSha256} = locked;
	const node = {mediaKey, fileEncSha256, fileSha256, directPath: '/old'};
	let isThere = false;
	const asked = serve(() => (isThere ? locked.body : undefined));
	const found = await read(
		downloadMedia(node, 'image', async () => {
			isThere = true;
			node.directPath = '/new';
		}),
	);
	t.is(found.toString(), 'a photo');
	t.true(asked.at(-1)!.includes('/new'));

	isThere = false;
	let count = 0;
	await t.throwsAsync(
		read(
			downloadMedia(node, 'image', async () => {
				count++;
				throw makeBoom(404);
			}),
		),
		{message: 'media-gone'},
	);
	t.is(count, 1);
});

serial('the servers of WhatsApp, and who they belong to', t => {
	t.true(isWhatsAppHost('web.whatsapp.com'));
	t.true(isWhatsAppHost('media-mxp1-1.cdn.whatsapp.net'));
	t.false(isWhatsAppHost('whatsapp.com.example.com'));
	t.false(isWhatsAppHost('notwhatsapp.com'));
	t.false(isWhatsAppHost('example.com'));
	const check = (owner: string) =>
		whatsappServers.checkCertificate('web.whatsapp.com', {
			subject: {O: owner, CN: '*.whatsapp.com'},
			issuer: {O: 'Someone known'},
		} as never);
	t.is(check('Meta Platforms, Inc.'), undefined);
	t.truthy(check('A company proxy'));
});

serial(
	'it does not say to be online, nor writes anything on its own',
	async t => {
		const written: unknown[] = [];
		const socket = openSocket({
			auth: {
				creds: initAuthCreds(),
				keys: {get: async () => ({}), async set() {}},
			},
			getMessage: async () => undefined,
			reconnect: () => false,
		}) as ReturnType<typeof openSocket> & {ws: {send: unknown}};
		// It is made without connecting
		socket.ws.send = (data: unknown) => {
			written.push(data);
		};

		t.is(written.length, 0);
		await socket.destroy();

		// These cover patches/baileys: without it, a name that changes says "online"
		const socketCode = await fs.readFile(
			path.join(library, 'Socket/socket.js'),
			'utf8',
		);
		t.regex(socketCode, /attrs: { name, type: 'unavailable' }/);
		// And view once media that does not come here is not told at all
		const messagesCode = await fs.readFile(
			path.join(library, 'Socket/messages-recv.js'),
			'utf8',
		);
		t.regex(messagesCode, /unavailableType\?\.startsWith\('view_once'\)/);
	},
);
