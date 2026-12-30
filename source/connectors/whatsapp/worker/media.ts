import {Buffer} from 'node:buffer';
import {createCipheriv, createHash, createHmac, randomBytes} from 'node:crypto';
import {
	downloadContentFromMessage,
	getMediaKeys,
	type MediaType,
	type proto,
} from 'baileys';
import zod from 'zod';
import {isConnectionProblem} from '../../../utils/error-text.js';
import {isUntrustedServerError} from '../../secure-connections.js';
import {getUploadTime, type OutgoingMedia} from '../protocol.js';
import type {DownloadableNode} from './message-parser.js';
import {getStatusCode, Problem} from './problem.js';

const ORIGIN = 'https://web.whatsapp.com';
/** Of the code that says that nobody changed what is locked */
const CHECK_LENGTH = 10;
/** A video is checked in pieces, so that it can start before its end */
const PIECE = 65_536;
const BLOCK = 16;

const hash = (data: Uint8Array): Uint8Array =>
	createHash('sha256').update(data).digest();

type LockedMedia = {
	readonly body: Uint8Array;
	readonly mediaKey: Uint8Array;
	readonly fileSha256: Uint8Array;
	readonly fileEncSha256: Uint8Array;
	readonly sidecar: Uint8Array;
};

/**
 * Locks a photo or a video before it leaves, as WhatsApp does: the key goes only
 * in the message. The library writes them on the disk to do it, and this process
 * cannot.
 */
export async function lockMedia(
	data: Uint8Array,
	type: MediaType,
	mediaKey: Uint8Array = randomBytes(32),
): Promise<LockedMedia> {
	const {iv, cipherKey, macKey} = await getMediaKeys(mediaKey, type);
	const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
	const locked = Buffer.concat([cipher.update(data), cipher.final()]);
	const sign = (...parts: Uint8Array[]) => {
		const hmac = createHmac('sha256', macKey!);
		for (const part of parts) hmac.update(part);
		return hmac.digest().subarray(0, CHECK_LENGTH);
	};

	const checked = Buffer.concat([locked, sign(iv, locked)]);
	const whole = Buffer.concat([iv, checked]);
	const pieces: Uint8Array[] = [];
	// What is left at the end was already in the piece before
	for (let start = 0; whole.length - start > BLOCK; start += PIECE) {
		pieces.push(sign(whole.subarray(start, start + PIECE + BLOCK)));
	}

	return {
		body: checked,
		mediaKey,
		fileSha256: hash(data),
		fileEncSha256: hash(checked),
		sidecar: Buffer.concat(pieces),
	};
}

export type MediaServers = {
	readonly auth: string;
	readonly hosts: ReadonlyArray<{readonly hostname: string}>;
};

/** What to say when it is not the file, but the way to it */
function toNetworkProblem(error: unknown): Problem | undefined {
	if (isUntrustedServerError(error)) {
		return new Problem('blocked', {cause: error});
	}

	return isConnectionProblem(error)
		? new Problem('not-told', {cause: error})
		: undefined;
}

const uploadAnswer = zod.object({url: zod.string(), direct_path: zod.string()});

async function upload(
	{body, fileEncSha256}: LockedMedia,
	type: 'image' | 'video',
	{auth, hosts}: MediaServers,
	timeout: number,
): Promise<zod.infer<typeof uploadAnswer>> {
	const name = Buffer.from(fileEncSha256).toString('base64url');
	const query = `auth=${encodeURIComponent(auth)}&token=${name}`;
	const signal = AbortSignal.timeout(timeout);
	let problem: unknown;
	for (const {hostname} of hosts) {
		try {
			// eslint-disable-next-line no-await-in-loop -- the next one only if this fails
			const response = await fetch(
				`https://${hostname}/mms/${type}/${name}?${query}`,
				{
					method: 'POST',
					body: new Uint8Array(body),
					headers: {
						'Content-Type': 'application/octet-stream',
						Origin: ORIGIN,
					},
					signal,
				},
			);
			if (!response.ok) throw new Error(`Status ${response.status}`);
			// eslint-disable-next-line no-await-in-loop -- as above
			return uploadAnswer.parse(await response.json());
		} catch (error) {
			problem = error;
		}
	}

	// The message has not left yet: nobody has received anything
	throw toNetworkProblem(problem) ?? new Problem('not-told', {cause: problem});
}

/** Uploads a photo or a video, and makes the message that has its key. */
export async function makeMediaMessage(
	media: OutgoingMedia,
	{isOnce, servers}: {isOnce: boolean; servers: MediaServers},
): Promise<proto.IMessage> {
	const {data, width, height} = media;
	const type = media.kind === 'photo' ? 'image' : 'video';
	const locked = await lockMedia(data, type);
	const {url, direct_path: directPath} = await upload(
		locked,
		type,
		servers,
		getUploadTime(media),
	);
	const {mediaKey, fileSha256, fileEncSha256, sidecar} = locked;
	const node = {
		url,
		directPath,
		mediaKey,
		fileSha256,
		fileEncSha256,
		fileLength: data.length,
		mediaKeyTimestamp: Math.floor(Date.now() / 1000),
		width,
		height,
		viewOnce: isOnce || undefined,
	};
	const message: proto.IMessage =
		media.kind === 'photo'
			? {
					imageMessage: {
						...node,
						mimetype: 'image/jpeg',
						jpegThumbnail: media.thumbnail,
					},
				}
			: {
					videoMessage: {
						...node,
						mimetype: 'video/mp4',
						seconds: Math.max(1, Math.round(media.durationMs / 1000)),
						streamingSidecar: sidecar,
					},
				};
	return isOnce ? {viewOnceMessageV2: {message}} : message;
}

/** Whether WhatsApp has already deleted it: only the phone can send it again. */
const isExpired = (error: unknown): boolean =>
	[403, 404, 410].includes(getStatusCode(error) ?? 0);

/**
 * The pieces of something that came with a message, unlocked. It ends with an
 * error if it is not what was sent.
 *
 * @param askAgain - Has the phone upload it once more: it changes the node
 */
export async function* downloadMedia(
	node: DownloadableNode,
	type: MediaType,
	askAgain: () => Promise<void>,
): AsyncGenerator<Uint8Array> {
	const start = async () => downloadContentFromMessage(node, type);
	let stream;
	try {
		stream = await start();
	} catch (error) {
		if (!isExpired(error)) throw toNetworkProblem(error) ?? error;
		try {
			await askAgain();
			stream = await start();
		} catch (secondError) {
			throw (
				toNetworkProblem(secondError) ??
				new Problem('media-gone', {cause: secondError})
			);
		}
	}

	try {
		for await (const piece of stream) yield piece as Uint8Array;
	} catch (error) {
		throw toNetworkProblem(error) ?? error;
	}
}
