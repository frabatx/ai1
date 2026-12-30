import type {tl} from '@mtcute/core';
import {uploadFile} from '@mtcute/core/methods.js';
import Long from 'long';
import type {Mention} from '../../chat/mentions.js';
import type {TextOptions} from '../../chat/connector.js';
import {UncertainSendError} from '../../chat/send-problem.js';
import type {MediaToSend, MediaView} from '../../media/to-send.js';
import {explain, TelegramError} from './errors.js';
import {getNumber, toMessageId} from './message-parser.js';
import {toPeer} from './people.js';
import {getPeer, type Access} from './requests.js';

/** The number that means "once" where the seconds to look at it go */
const ONCE = 0x7f_ff_ff_ff;
/** The most that can go together in a message */
export const MAX_ALBUM = 10;

type Attempt = {
	readonly threadId: string;
	/** Made here: Telegram takes each only once, however many times it comes */
	readonly randomIds: readonly string[];
	/** Such as "The photo" */
	readonly what: string;
};

/** The number of the message it became, or nobody knows if it became one */
type Outcome = number | 'unknown';

/** They do not say that this message was not taken, or not of this time */
const unclearKinds: ReadonlySet<string> = new Set([
	// It came a time before, and which message it became is not said
	'RANDOM_ID_DUPLICATE',
	'MSG_WAIT_FAILED',
	// Not a reason as Telegram writes them
	'UNKNOWN',
]);

/**
 * Whether Telegram said that it did not take a message. Anything else that goes
 * wrong, also something nobody thought of, says nothing about it.
 */
const isRefusal = (error: unknown): boolean =>
	error instanceof TelegramError &&
	error.status >= 400 &&
	error.status < 500 &&
	!unclearKinds.has(error.kind);

const describeMedia = (media: readonly MediaToSend[]): string => {
	const kinds = new Set(media.map(({kind}) => kind));
	const name = [...kinds].join(' or ');
	if (kinds.size > 1) return 'The photos and videos';
	return media.length > 1 ? `The ${name}s` : `The ${name}`;
};

/** Sends messages, each only once even if it is tried again. */
export class Sender {
	/**
	 * By the numbers made here; one that was only refused is not in it. None is
	 * let go: they are as many as the messages someone writes.
	 */
	private readonly outcomes = new Map<string, Outcome>();
	private readonly access: Access;

	constructor(access: Access) {
		this.access = access;
	}

	/**
	 * Takes note of which message became what was sent. Only Telegram can say it:
	 * two messages that look the same are still two.
	 */
	public noteSent(randomId: string, number: number): void {
		this.outcomes.set(randomId, number);
	}

	public async sendText(
		threadId: string,
		text: string,
		{sendingId, replyTo, mentions}: TextOptions,
	): Promise<string> {
		const attempt: Attempt = {
			threadId,
			randomIds: [sendingId],
			what: 'The message',
		};
		const [id] = await this.sendOnce(attempt, async () => {
			const peer = await getPeer(this.access, threadId);
			// Resolve before the send attempt. A missing user cannot leave the
			// outcome uncertain or silently turn a tag into ordinary text.
			const tags = await Promise.all(
				(mentions ?? []).map(async tag => this.getMention(threadId, peer, tag)),
			);
			await this.ask(attempt, async () =>
				this.askToSendText(peer, threadId, {text, sendingId, replyTo}, tags),
			);
		});
		return id!;
	}

	/** Photos and videos together: either they all arrive or none does. */
	public async sendMedia(
		threadId: string,
		media: readonly MediaToSend[],
		view: MediaView,
	): Promise<string[]> {
		if (media.length === 0 || media.length > MAX_ALBUM) {
			throw new Error(`From 1 to ${MAX_ALBUM} photos and videos go together`);
		}

		const attempt: Attempt = {
			threadId,
			randomIds: media.map(({sendingId}) => sendingId),
			what: describeMedia(media),
		};
		return this.sendOnce(attempt, async () => {
			const peer = await getPeer(this.access, threadId);
			const request = await this.prepareMedia(
				peer,
				media,
				view === 'keep' ? undefined : ONCE,
			);
			await this.ask(attempt, async () => this.access.library.call(request));
		});
	}

	/** Until the last request nothing is in the chat: if one fails, none is */
	private async prepareMedia(
		peer: tl.TypeInputPeer,
		media: readonly MediaToSend[],
		ttlSeconds: number | undefined,
	): Promise<
		tl.messages.RawSendMediaRequest | tl.messages.RawSendMultiMediaRequest
	> {
		const files: tl.TypeInputMedia[] = [];
		for (const one of media) {
			// eslint-disable-next-line no-await-in-loop -- one after the other, not to fill the network
			files.push(await this.upload(one, ttlSeconds));
		}

		if (files.length === 1) {
			return {
				_: 'messages.sendMedia',
				peer,
				media: files[0]!,
				message: '',
				randomId: Long.fromString(media[0]!.sendingId),
			};
		}

		const multiMedia: tl.RawInputSingleMedia[] = [];
		for (const [index, file] of files.entries()) {
			multiMedia.push({
				_: 'inputSingleMedia',
				// eslint-disable-next-line no-await-in-loop -- as above
				media: await this.prepareForAlbum(peer, file, ttlSeconds),
				randomId: Long.fromString(media[index]!.sendingId),
				message: '',
			});
		}

		return {_: 'messages.sendMultiMedia', peer, multiMedia};
	}

	private async getMention(
		threadId: string,
		peer: tl.TypeInputPeer,
		{userId, offset, length}: Mention,
	): Promise<tl.RawInputMessageEntityMentionName> {
		const {library, memory} = this.access;
		const person = await library.storage.peers.getById(Number(userId));
		const tag = {_: 'inputMessageEntityMentionName', offset, length} as const;
		if (person?._ === 'inputPeerUser') {
			return {...tag, userId: {...person, _: 'inputUser'}};
		}

		if (person?._ === 'inputPeerUserFromMessage') {
			return {...tag, userId: {...person, _: 'inputUserFromMessage'}};
		}

		// In big groups the author can be known only through a message.
		const source = memory.getLatest(threadId, Infinity, userId);
		if (!source || !Number.isSafeInteger(Number(userId)) || Number(userId) < 1)
			throw new Error('Cannot mention this account');
		return {
			...tag,
			userId: {
				_: 'inputUserFromMessage',
				peer,
				msgId: getNumber(source.id),
				userId: Number(userId),
			},
		};
	}

	private async askToSendText(
		peer: tl.TypeInputPeer,
		threadId: string,
		{text, sendingId, replyTo}: TextOptions & {readonly text: string},
		tags: tl.RawInputMessageEntityMentionName[],
	): Promise<tl.TypeUpdates> {
		const {library, memory} = this.access;
		const randomId = Long.fromString(sendingId);
		const replyHeader = replyTo && {replyToMsgId: getNumber(replyTo.id)};
		const answer = await library.call({
			_: 'messages.sendMessage',
			...(tags.length > 0 && {entities: tags}),
			peer,
			message: text,
			randomId,
			replyTo: replyHeader && {_: 'inputReplyToMessage', ...replyHeader},
		});
		if (answer._ !== 'updateShortSentMessage') return answer;

		// Only what is new comes back: the rest is known here
		const {id, date, entities, media, pts, ptsCount} = answer;
		const selfId = Number(memory.people.getSelfId());
		return {
			_: 'updates',
			updates: [
				{_: 'updateMessageID', id, randomId},
				{
					_: 'updateNewMessage',
					message: {
						_: 'message',
						out: true,
						id,
						fromId: {_: 'peerUser', userId: selfId},
						peerId: toPeer(threadId),
						replyTo: replyHeader && {_: 'messageReplyHeader', ...replyHeader},
						date,
						message: text,
						entities,
						media,
					},
					pts,
					ptsCount,
				},
			],
			users: [],
			chats: [],
			date: 0,
			seq: 0,
		};
	}

	/**
	 * Does what it takes to send something, unless it is already there.
	 *
	 * @returns the ids of the messages
	 */
	private async sendOnce(
		attempt: Attempt,
		work: () => Promise<void>,
	): Promise<string[]> {
		const known = this.getSentIds(attempt);
		if (known) return known;

		let problem: unknown;
		try {
			this.access.connection.assertUp();
			await work();
		} catch (error) {
			problem = explain(error);
		}

		const ids = this.getSentIds(attempt);
		if (ids) return ids;
		// Being refused now says nothing of the time before
		const isUncertain = attempt.randomIds.some(
			randomId => this.outcomes.get(randomId) === 'unknown',
		);
		throw isUncertain
			? new UncertainSendError(attempt.what, {cause: problem})
			: problem;
	}

	/** The request after which it is in the chat, unless it is refused. */
	private async ask(
		{randomIds}: Attempt,
		send: () => Promise<tl.TypeUpdates>,
	): Promise<void> {
		try {
			const answer = await send();
			if ('updates' in answer) {
				for (const update of answer.updates) {
					if (update._ === 'updateMessageID') {
						this.noteSent(update.randomId.toString(), update.id);
					}
				}
			}

			this.noteUnknown(randomIds);
			// What was sent comes back as everything else that happens
			this.access.library.handleClientUpdate(answer, false);
		} catch (error) {
			if (!isRefusal(explain(error))) this.noteUnknown(randomIds);
			throw error;
		}
	}

	private noteUnknown(randomIds: readonly string[]): void {
		for (const randomId of randomIds) {
			if (typeof this.outcomes.get(randomId) !== 'number') {
				this.outcomes.set(randomId, 'unknown');
			}
		}
	}

	private getSentIds({threadId, randomIds}: Attempt): string[] | undefined {
		const numbers = randomIds
			.map(randomId => this.outcomes.get(randomId))
			.filter(outcome => typeof outcome === 'number');
		return numbers.length === randomIds.length
			? numbers.map(number => toMessageId(threadId, number))
			: undefined;
	}

	/** Sends the content of a file, that is not in any chat yet. */
	private async upload(
		media: MediaToSend,
		ttlSeconds: number | undefined,
	): Promise<tl.TypeInputMedia> {
		const isPhoto = media.kind === 'photo';
		const {inputFile: file} = await uploadFile(this.access.library, {
			file: media.data,
			// What it was called here is nobody else's business
			fileName: isPhoto ? 'photo.jpg' : 'video.mp4',
			fileMime: isPhoto ? 'image/jpeg' : 'video/mp4',
		});
		if (media.kind === 'photo') {
			// A document preserves the pixels. A disappearing photo must
			// always use Telegram's photo transport with the original timer.
			if (media.quality === 'full' && ttlSeconds === undefined) {
				return {
					_: 'inputMediaUploadedDocument',
					file,
					forceFile: true,
					mimeType: 'image/jpeg',
					attributes: [{_: 'documentAttributeFilename', fileName: 'photo.jpg'}],
				};
			}

			return {_: 'inputMediaUploadedPhoto', file, ttlSeconds};
		}

		return {
			_: 'inputMediaUploadedDocument',
			file,
			mimeType: 'video/mp4',
			// Without sound it would become a GIF, which cannot be in an album
			nosoundVideo: true,
			attributes: [
				{
					_: 'documentAttributeVideo',
					supportsStreaming: true,
					duration: media.durationMs / 1000,
					w: media.width,
					h: media.height,
				},
			],
			ttlSeconds,
		};
	}

	/** In an album goes only what Telegram has already looked at. */
	private async prepareForAlbum(
		peer: tl.TypeInputPeer,
		media: tl.TypeInputMedia,
		ttlSeconds: number | undefined,
	): Promise<tl.TypeInputMedia> {
		const ready = await this.access.library.call({
			_: 'messages.uploadMedia',
			peer,
			media,
		});
		if (ready._ === 'messageMediaPhoto' && ready.photo?._ === 'photo') {
			const {id, accessHash, fileReference} = ready.photo;
			return {
				_: 'inputMediaPhoto',
				id: {_: 'inputPhoto', id, accessHash, fileReference},
				ttlSeconds,
			};
		}

		if (
			ready._ === 'messageMediaDocument' &&
			ready.document?._ === 'document'
		) {
			const {id, accessHash, fileReference} = ready.document;
			return {
				_: 'inputMediaDocument',
				id: {_: 'inputDocument', id, accessHash, fileReference},
				ttlSeconds,
			};
		}

		throw new Error('Telegram did not take this file');
	}
}
