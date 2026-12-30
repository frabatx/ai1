import type {tl} from '@mtcute/core';
import {uploadFile} from '@mtcute/core/methods.js';
import Long from 'long';
import {isUncertain, UncertainSendError} from '../../chat/send-problem.js';
import type {Message} from '../../chat/types.js';
import {makeSendingId} from '../../media/photo.js';
import type {MediaToSend, MediaView} from '../../media/to-send.js';
import {remember} from '../../utils/remember.js';
import {sanitizeText} from '../../utils/safe-content.js';
import {explain, NoAnswerError, TelegramError} from './errors.js';
import {loadHistory} from './history.js';
import {getNumber, toMessageId} from './message-parser.js';
import {toPeer} from './people.js';
import {getPeer, type Access} from './requests.js';

/** The number that means "once" where the seconds to look at it go */
const ONCE = 0x7f_ff_ff_ff;
/** The most that can go together in a message */
export const MAX_ALBUM = 10;
/** The same text again after this long is another message, not the same one */
const SAME_TEXT_MS = 60_000;
/** Where what was sent a moment ago is */
const RECENT = 20;

type Attempt = {
	readonly threadId: string;
	/** Made here: Telegram takes each only once, however many times it comes */
	readonly randomIds: readonly string[];
	/** Such as "The photo" */
	readonly what: string;
	/** Whether a message of the chat can be one of these */
	readonly isSame: (message: Message) => boolean;
};

/** Whether Telegram may have done it all the same */
const mayHaveWorked = (error: unknown): boolean =>
	error instanceof NoAnswerError ||
	(error instanceof TelegramError && (error.status >= 500 || error.status < 0));

const isAlreadyThere = (error: unknown): boolean =>
	error instanceof TelegramError && error.kind === 'RANDOM_ID_DUPLICATE';

const describeMedia = (media: readonly MediaToSend[]): string => {
	const kinds = new Set(media.map(({kind}) => kind));
	const name = [...kinds].join(' or ');
	if (kinds.size > 1) return 'The photos and videos';
	return media.length > 1 ? `The ${name}s` : `The ${name}`;
};

/** Sends messages, each only once even if it is tried again. */
export class Sender {
	/** Numbers of the messages, by the ones made here to send them */
	private readonly sent = new Map<string, number>();
	/** The latest message there was, the first time each was sent */
	private readonly before = new Map<string, number>();
	/** Those made here for texts that perhaps were sent, by chat and content */
	private readonly uncertainTexts = new Map<string, string>();
	private readonly access: Access;

	constructor(access: Access) {
		this.access = access;
	}

	/** Takes note of which message became what was sent. */
	public noteSent(randomId: string, number: number): void {
		remember(this.sent, randomId, number);
	}

	public async sendText(
		threadId: string,
		text: string,
		replyTo?: Message,
	): Promise<string> {
		const key = JSON.stringify([threadId, replyTo?.id, text]);
		const shown = sanitizeText(text);
		const toAttempt = (randomId: string): Attempt => ({
			threadId,
			randomIds: [randomId],
			what: 'The message',
			isSame: message =>
				(message.itemType === 'text' && message.text === shown) ||
				(message.itemType === 'link' && message.link.text.includes(shown)),
		});
		const uncertainId = this.uncertainTexts.get(key);
		const isRetry =
			uncertainId !== undefined && this.isStillSame(toAttempt(uncertainId));
		const randomId = isRetry ? uncertainId : makeSendingId();
		this.uncertainTexts.delete(key);
		try {
			const [id] = await this.sendOnce(toAttempt(randomId), async () =>
				this.askToSendText(threadId, text, {randomId, replyTo}),
			);
			return id!;
		} catch (error) {
			if (isUncertain(error)) remember(this.uncertainTexts, key, randomId);

			throw error;
		}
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
			isSame: ({itemType}) => ['media', 'view_once'].includes(itemType),
		};
		const known = this.getSentIds(attempt);
		if (known) return known;

		const {library} = this.access;
		const peer = await getPeer(this.access, threadId);
		const ttlSeconds = view === 'keep' ? undefined : ONCE;
		// Nothing is in the chat yet: if one fails, none was sent
		const files: tl.TypeInputMedia[] = [];
		for (const one of media) {
			// eslint-disable-next-line no-await-in-loop -- one after the other, not to fill the network
			files.push(await this.upload(one, ttlSeconds));
		}

		if (files.length === 1) {
			return this.sendOnce(attempt, async () =>
				library.call({
					_: 'messages.sendMedia',
					peer,
					media: files[0]!,
					message: '',
					randomId: Long.fromString(media[0]!.sendingId),
				}),
			);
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

		return this.sendOnce(attempt, async () =>
			library.call({_: 'messages.sendMultiMedia', peer, multiMedia}),
		);
	}

	/**
	 * Whether who sends a text again wants the same one, and not another that
	 * says the same: when it arrived and nobody knows, or it was a moment ago
	 */
	private isStillSame(attempt: Attempt): boolean {
		this.findKnown(attempt);
		const [id] = this.getSentIds(attempt) ?? [];
		if (!id) return true;
		const sentAt = this.access.memory.getMessage(id)?.timestamp.getTime() ?? 0;
		return Date.now() - sentAt < SAME_TEXT_MS;
	}

	private async askToSendText(
		threadId: string,
		text: string,
		{randomId, replyTo}: {randomId: string; replyTo?: Message},
	): Promise<tl.TypeUpdates> {
		const {library, memory} = this.access;
		const replyHeader = replyTo && {replyToMsgId: getNumber(replyTo.id)};
		const answer = await library.call({
			_: 'messages.sendMessage',
			peer: await getPeer(this.access, threadId),
			message: text,
			randomId: Long.fromString(randomId),
			replyTo: replyHeader && {_: 'inputReplyToMessage', ...replyHeader},
		});
		if (answer._ !== 'updateShortSentMessage') return answer;

		// Only what is new comes back: the rest is known here
		const {id, date, entities, media, pts, ptsCount} = answer;
		const selfId = Number(memory.people.getSelfId());
		return {
			_: 'updates',
			updates: [
				{_: 'updateMessageID', id, randomId: Long.fromString(randomId)},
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

	/** @returns the ids of the messages, also if they were already there */
	private async sendOnce(
		attempt: Attempt,
		send: () => Promise<tl.TypeUpdates>,
	): Promise<string[]> {
		const known = this.getSentIds(attempt);
		if (known) return known;

		const {memory, library} = this.access;
		const {threadId, randomIds, what} = attempt;
		if (!this.before.has(randomIds[0]!)) {
			const latest = memory.getLatest(threadId);
			remember(this.before, randomIds[0]!, latest ? getNumber(latest.id) : 0);
		}

		try {
			const answer = await send();
			if ('updates' in answer) {
				for (const update of answer.updates) {
					if (update._ === 'updateMessageID') {
						this.noteSent(update.randomId.toString(), update.id);
					}
				}
			}

			// What was sent comes back as everything else that happens
			library.handleClientUpdate(answer, false);
		} catch (error) {
			const problem = explain(error);
			if (isAlreadyThere(problem)) {
				await this.findSent(attempt);
			} else if (!mayHaveWorked(problem)) {
				throw problem;
			}

			const ids = this.getSentIds(attempt);
			if (ids) return ids;
			throw new UncertainSendError(what, {cause: problem});
		}

		const ids = this.getSentIds(attempt);
		if (!ids) throw new UncertainSendError(what);
		return ids;
	}

	private getSentIds({threadId, randomIds}: Attempt): string[] | undefined {
		const numbers = randomIds
			.map(randomId => this.sent.get(randomId))
			.filter(number => number !== undefined);
		return numbers.length === randomIds.length
			? numbers.map(number => toMessageId(threadId, number))
			: undefined;
	}

	/** Looks in the chat for what Telegram says it already has. */
	private async findSent(attempt: Attempt): Promise<void> {
		this.findKnown(attempt);
		if (this.getSentIds(attempt)) return;
		try {
			await loadHistory(this.access, attempt.threadId, {limit: RECENT});
		} catch {
			// Then nobody knows
			return;
		}

		this.findKnown(attempt);
	}

	/** Looks for it among the messages that came after it was sent. */
	private findKnown({threadId, randomIds, isSame}: Attempt): void {
		if (this.sent.has(randomIds[0]!)) return;
		const taken = new Set(this.sent.values());
		const found = this.access.memory
			.getAfter(threadId, this.before.get(randomIds[0]!) ?? Infinity)
			.filter(message => message.isOutgoing && isSame(message))
			.map(({id}) => getNumber(id))
			.filter(number => !taken.has(number));
		if (found.length < randomIds.length) return;
		for (const [index, randomId] of randomIds.entries()) {
			this.noteSent(randomId, found[index]!);
		}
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
