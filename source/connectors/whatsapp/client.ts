import {Buffer} from 'node:buffer';
import {EventEmitter} from 'node:events';
import {Jimp} from 'jimp';
import {IncomingCall, type VideoCall} from '../../chat/video-call.js';
import type {
	ConnectionStatus,
	MessagePageOptions,
	Connector,
	ConnectorEvents,
	PageOptions,
	ServiceReport,
	TextOptions,
	TypingAction,
} from '../../chat/connector.js';
import {UncertainSendError} from '../../chat/send-problem.js';
import type {
	MediaFile,
	Message,
	MessagePage,
	Thread,
	ThreadPage,
	User,
} from '../../chat/types.js';
import {startDownload, type MediaDownload} from '../../media/media-download.js';
import type {Photo} from '../../media/photo.js';
import type {MediaToSend, MediaView} from '../../media/to-send.js';
import {createContextualLogger} from '../../utils/logger.js';
import {startVideoCall} from './video-call.js';
import {
	WhatsAppAccount,
	type AccountNews,
	type AccountOptions,
} from './account.js';
import {
	dropTexts,
	endTexts,
	mayHaveLeft,
	stoppedText,
	WhatsAppError,
} from './problems.js';
import {
	parseLiveEvent,
	isSafeId,
	type EndCode,
	type MethodName,
	type WorkerMethods,
} from './protocol.js';
import {getRetryDelay} from './retry-delay.js';
import {sharesTyping, whatsappSettings} from './settings.js';

/** How long opening the app waits for the connection before going on */
const OPEN_TIMEOUT_MS = 8000;
/** A process that lasts less than this has failed again */
const STABLE_AFTER_MS = 60_000;
/** Then it is not something that passes on its own */
const MAX_RESTARTS = 5;
/** What the others see of a photo before they load it */
const THUMBNAIL_SIDE = 96;

/** Reconnecting by hand can only help with these */
const TEMPORARY_ENDS = new Set<EndCode>(['replaced', 'not-saved', 'broken']);

async function makeThumbnail({preview}: Photo): Promise<Uint8Array> {
	const image = await Jimp.read(Buffer.from(preview));
	image.scaleToFit({w: THUMBNAIL_SIDE, h: THUMBNAIL_SIDE});
	return image.getBuffer('image/jpeg', {quality: 50});
}

/** The chats of a WhatsApp account: all the work is done by its own process. */
export class WhatsAppClient
	// eslint-disable-next-line unicorn/prefer-event-target
	extends EventEmitter<ConnectorEvents>
	implements Connector
{
	public readonly folders = [
		{id: 'chats', label: 'Chats'},
		{id: 'archived', label: 'Archived'},
	] as const;

	public readonly settings = whatsappSettings;

	private readonly logger = createContextualLogger('WhatsApp');
	private readonly account: WhatsAppAccount;
	private ring?: {offerId: number; call: IncomingCall};
	private status: ConnectionStatus = 'disconnected';
	private end: EndCode | undefined;
	/** The app has opened without it: what it shows is to be asked for again */
	private isLate = false;
	private isClosed = false;
	private startedAt = 0;
	private failures = 0;
	private restartTimer: NodeJS.Timeout | undefined;
	private reconnecting: Promise<void> | undefined;
	/** What may have been sent: a new process knows nothing of it */
	private readonly uncertain = new Set<string>();

	constructor(options?: AccountOptions) {
		super();
		this.account = new WhatsAppAccount(
			{
				onNews: news => {
					this.receive(news);
				},
				onGone: () => {
					this.ring?.call.cancel();
					this.planRestart();
				},
			},
			options,
		);
	}

	/** Each is a message of its own: only some of them could arrive */
	public get maxMediaTogether() {
		return 1;
	}

	public getUsername(): undefined {
		return undefined;
	}

	/**
	 * Does not wait for the network for long, nor for the phone: with a slow one it
	 * goes on later.
	 *
	 * @throws if nobody is linked, or can no longer be
	 */
	public async open({timeout = OPEN_TIMEOUT_MS} = {}): Promise<void> {
		this.setStatus('connecting');
		this.startedAt = Date.now();
		if (!(await this.account.open())) {
			throw new Error('Nobody is logged in to WhatsApp');
		}

		await this.waitWhileConnecting(timeout);
		if (this.end) {
			await this.close();
			throw new Error(endTexts[this.end]);
		}

		if (this.status !== 'connected') {
			this.isLate = true;
			this.setStatus('disconnected');
		}
	}

	public async close(): Promise<void> {
		this.ring?.call.cancel();
		this.isClosed = true;
		clearTimeout(this.restartTimer);
		try {
			await this.account.close();
		} catch (error) {
			// The place stays taken for as long as it is there
			this.logger.error('The process did not end', error);
		}
	}

	public getStatus(): ConnectionStatus {
		return this.status;
	}

	public getProblem(): string | undefined {
		return this.end && endTexts[this.end];
	}

	/** Never: it tries again on its own, or it is the user who has to do it */
	public isLost(): boolean {
		return false;
	}

	public async reconnect(): Promise<void> {
		this.reconnecting ??= this.openAgain();
		try {
			await this.reconnecting;
		} finally {
			this.reconnecting = undefined;
		}
	}

	/** Recent history checks are spaced out by the chat scheduler. */
	public async runInBackground<T>(work: () => Promise<T>): Promise<T> {
		return work();
	}

	public getReport(): ServiceReport[] {
		return [
			{
				text: 'WhatsApp runs in a process of its own, that cannot read your files and reaches only the servers of WhatsApp',
			},
			{
				text: 'Its messages are only in memory: the old ones come from your phone, when it is on and connected',
			},
		];
	}

	public async getThreads(
		folder: string,
		{limit, isNextPage = false}: PageOptions & {readonly isNextPage?: boolean},
	): Promise<ThreadPage> {
		return this.ask('getThreads', folder, {limit, isNextPage});
	}

	public async searchThreads(query: string): Promise<Thread[]> {
		return this.ask('searchThreads', query);
	}

	public async searchPeople(query: string): Promise<Thread[]> {
		return this.ask('searchPeople', query);
	}

	public async openPerson(personId: string): Promise<Thread> {
		return this.ask('openPerson', personId);
	}

	public async acceptRequest(): Promise<void> {
		throw new Error('WhatsApp has no requests to accept');
	}

	public get incomingCall(): IncomingCall | undefined {
		return this.ring?.call;
	}

	public videoCall(threadId: string): VideoCall | undefined {
		if (
			this.isClosed ||
			this.status !== 'connected' ||
			threadId.endsWith('@g.us')
		)
			return undefined;
		return {
			kind: 'native',
			start: async context =>
				startVideoCall(this.account.getProcess(), threadId, context),
		};
	}

	public async updateTyping(
		threadId: string,
		action: TypingAction,
	): Promise<boolean> {
		if (this.isClosed || this.status !== 'connected') return false;
		if (action !== 'subscribe' && !sharesTyping()) return false;
		return this.ask('updateTyping', threadId, action);
	}

	public async markAsSeen(threadId: string, messageId: string): Promise<void> {
		await this.ask('markAsSeen', threadId, messageId);
	}

	public async markAsUnread(threadId: string): Promise<void> {
		await this.ask('markAsUnread', threadId);
	}

	public async getMessages(
		threadId: string,
		options: MessagePageOptions,
	): Promise<MessagePage> {
		return this.ask('getMessages', threadId, options);
	}

	public async getMessage(
		threadId: string,
		messageId: string,
	): Promise<Message | undefined> {
		return this.ask('getMessage', threadId, messageId);
	}

	public async getPost(): Promise<undefined> {
		return undefined;
	}

	public async markAsOpened(
		threadId: string,
		messageId: string,
	): Promise<void> {
		await this.ask('markAsOpened', threadId, messageId);
	}

	public download({ref}: MediaFile): MediaDownload {
		return startDownload(signal =>
			this.account.getProcess().download(ref, signal),
		);
	}

	/** It is locked: only the app can open it */
	public getWebAddress(): undefined {
		return undefined;
	}

	public getMentionUsers(
		users: readonly User[],
		authors: readonly Message[],
	): readonly User[] {
		const recent = authors.map(({userId, username}) => ({
			id: userId,
			username,
			fullName: username,
		}));
		return [...users, ...recent].filter(
			({username}) =>
				username !== 'Unknown number' && !username.endsWith(' (old number)'),
		);
	}

	public async sendText(
		threadId: string,
		text: string,
		{sendingId, replyTo, mentions}: TextOptions,
	): Promise<string> {
		const options = {
			sendingId,
			replyToId: replyTo?.id,
			...(mentions?.length && {mentions}),
		};
		return this.sendOnce('The message', sendingId, async () =>
			this.ask('sendText', threadId, text, options),
		);
	}

	public getMediaViews(): readonly MediaView[] {
		return ['keep', 'once'];
	}

	public async sendMedia(
		threadId: string,
		[media, ...others]: readonly MediaToSend[],
		view: MediaView,
	): Promise<string[]> {
		if (!media) return [];
		if (others.length > 0) throw new Error('One photo or video at a time');

		const {sendingId} = media;
		if (media.kind === 'video') {
			const id = await this.sendOnce('The video', sendingId, async () =>
				this.ask('sendMedia', threadId, media, view),
			);
			return [id];
		}

		const {preview, ...photo} = media;
		// The others see it at once, and what disappears must not be seen before
		const thumbnail = view === 'keep' ? await makeThumbnail(media) : undefined;
		const outgoing = {...photo, thumbnail};
		const id = await this.sendOnce('The photo', sendingId, async () =>
			this.ask('sendMedia', threadId, outgoing, view),
		);
		return [id];
	}

	public async sendReaction(
		threadId: string,
		messageId: string,
		emoji: string,
	): Promise<void> {
		await this.ask('sendReaction', threadId, messageId, emoji);
	}

	public async unsend(threadId: string, messageId: string): Promise<void> {
		await this.ask('unsend', threadId, messageId);
	}

	/** @param what - what is being sent, such as "The photo" */
	private async sendOnce(
		what: string,
		sendingId: string,
		send: () => Promise<string>,
	): Promise<string> {
		try {
			const id = await send();
			this.uncertain.delete(sendingId);
			return id;
		} catch (error) {
			// What goes wrong now says nothing of the time before
			if (mayHaveLeft(error)) this.uncertain.add(sendingId);
			if (!this.uncertain.has(sendingId)) throw error;
			throw new UncertainSendError(what, {cause: error});
		}
	}

	private async ask<Name extends MethodName>(
		method: Name,
		...values: Parameters<WorkerMethods[Name]>
	): Promise<Awaited<ReturnType<WorkerMethods[Name]>>> {
		try {
			return await this.account.getProcess().call(method, ...values);
		} catch (error) {
			const reason = error instanceof WhatsAppError ? error.reason : 'unknown';
			this.logger.error(`${method} did not work: ${reason}`);
			throw error;
		}
	}

	private receive(news: AccountNews): void {
		switch (news.type) {
			case 'incoming': {
				if (this.isClosed) return;
				const {offerId, video, title} = news;
				const worker = this.account.getProcess();
				this.ring?.call.cancel();
				const call = new IncomingCall({
					title: title || 'Unknown number',
					video,
					answer: async (context, withVideo) =>
						startVideoCall(worker, {offerId, video: withVideo}, context),
					async decline() {
						worker.decline(offerId);
					},
				});
				this.ring = {offerId, call};
				call.signal.addEventListener(
					'abort',
					() => {
						if (this.ring?.call === call) this.ring = undefined;
					},
					{once: true},
				);
				this.emit('incoming', call);
				return;
			}

			case 'withdraw': {
				if (this.ring?.offerId === news.offerId) this.ring.call.cancel();
				return;
			}

			case 'status': {
				this.setStatus(news.status, news.reason && dropTexts[news.reason]);
				return;
			}

			case 'over': {
				this.finish(news.reason);
				return;
			}

			case 'live': {
				const event = parseLiveEvent(news.name, news.value);
				if (event) {
					// Each name goes with its own value
					this.emit(event.name, event.value as never);
				} else {
					this.logger.error(`An unexpected ${news.name} came`);
					// The contents failed validation. Only use a checked chat id
					// to request a fresh page through the ordinary recovery path.
					const {value} = news;
					if (
						(news.name === 'message' || news.name === 'change') &&
						value &&
						typeof value === 'object' &&
						'threadId' in value &&
						typeof value.threadId === 'string' &&
						isSafeId(value.threadId)
					) {
						this.emit('incomplete', value.threadId);
					}
				}

				return;
			}

			case 'code': {
				// WhatsApp wants this computer to be linked again
				this.finish('logged-out');
				return;
			}

			default:
			// The others are only for who is logging in
		}
	}

	/** Stops until the user does something about it. */
	private finish(end: EndCode): void {
		if (this.end) return;
		this.end = end;
		clearTimeout(this.restartTimer);
		this.logger.error(`It does not open again on its own: ${end}`);
		this.setStatus('error');
		if (!this.isClosed) this.emit('problem', endTexts[end]);
	}

	private async openAgain(): Promise<void> {
		const {end} = this;
		if (this.isClosed) return;
		if (!end) {
			if (this.status !== 'connected') await this.ask('reconnect');
			return;
		}

		if (!TEMPORARY_ENDS.has(end)) throw new Error(endTexts[end]);

		await this.account.close();
		if (this.isClosed) return;
		this.end = undefined;
		this.failures = 0;
		this.startedAt = Date.now();
		this.setStatus('connecting');
		try {
			if (!(await this.account.open())) this.finish('logged-out');
		} catch (error) {
			this.finish(end);
			throw error;
		}
	}

	private planRestart(): void {
		if (this.isClosed || this.end) return;

		const hasLasted = Date.now() - this.startedAt > STABLE_AFTER_MS;
		this.failures = hasLasted ? 1 : this.failures + 1;
		if (this.failures > MAX_RESTARTS) {
			this.finish('broken');
			return;
		}

		this.setStatus('disconnected', stoppedText);
		clearTimeout(this.restartTimer);
		this.restartTimer = setTimeout(async () => {
			this.startedAt = Date.now();
			this.setStatus('connecting');
			try {
				await this.account.restart();
			} catch (error) {
				this.logger.error('The process did not start again', error);
				this.planRestart();
			}
		}, getRetryDelay(this.failures));
		// It must not keep the app open
		this.restartTimer.unref();
	}

	private setStatus(newStatus: ConnectionStatus, reason?: string): void {
		if (newStatus !== 'connected') this.ring?.call.cancel();
		if (newStatus === 'connected') this.isLate = false;
		const isStillOpening = this.isLate && newStatus === 'connecting';
		const status = isStillOpening ? 'disconnected' : newStatus;
		if (status === this.status && !reason) return;
		this.status = status;
		this.logger.info(`Connection: ${status}`);
		this.emit('status', status, reason);
	}

	private async waitWhileConnecting(timeout: number): Promise<void> {
		if (this.status !== 'connecting') return;
		await new Promise<void>(resolve => {
			const finish = () => {
				clearTimeout(timer);
				this.off('status', finish);
				resolve();
			};

			const timer = setTimeout(finish, timeout);
			this.on('status', finish);
		});
	}
}
