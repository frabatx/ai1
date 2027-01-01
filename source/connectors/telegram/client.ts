import {EventEmitter} from 'node:events';
import Long from 'long';
import type {tl, UpdatesManagerParams} from '@mtcute/core';
import type {BaseTelegramClient} from '@mtcute/core/client.js';
import {
	IncomingCall,
	type CallContext,
	type VideoCall,
} from '../../chat/video-call.js';
import type {
	ConnectionStatus,
	Connector,
	ConnectorEvents,
	Folder,
	PageOptions,
	ServiceReport,
	TextOptions,
} from '../../chat/connector.js';
import {UncertainSendError} from '../../chat/send-problem.js';
import type {
	Media,
	MediaFile,
	Message,
	MessagePage,
	Thread,
	ThreadPage,
	User,
} from '../../chat/types.js';
import {alreadyOpenedMessage} from '../../chat/view-once.js';
import type {MediaDownload} from '../../media/media-download.js';
import type {MediaToSend, MediaView} from '../../media/to-send.js';
import {createContextualLogger} from '../../utils/logger.js';
import {phonePeer, TelegramVideoCall} from './video-call.js';
import {ChatLists, loadChats} from './chat-lists.js';
import {toUser, type ChatGroup} from './chats.js';
import {TelegramConnection} from './connection.js';
import {downloadFile} from './downloads.js';
import {
	describeRefusal,
	explain,
	loginAgainMessage,
	TelegramError,
} from './errors.js';
import {loadHistory} from './history.js';
import {makeLibrary} from './library.js';
import {LiveUpdates} from './live-updates.js';
import {Memory, toChannel} from './memory.js';
import {getNumber, toOpened, wasOpened} from './message-parser.js';
import {isChannelId, toChannelId} from './people.js';
import {RequestGuard, RequestLimitError} from './request-guard.js';
import {
	askMessages,
	getChannel,
	getPeer,
	noteCount,
	type Access,
} from './requests.js';
import {searchChats, searchPeople} from './search.js';
import {MAX_ALBUM, Sender} from './sender.js';
import type {TelegramSession} from './session.js';
import {getBackgroundLimit, telegramSettings} from './settings.js';

/** How Telegram calls the kinds of chats that can be silenced all together */
const chatGroups: ReadonlyArray<[ChatGroup, tl.TypeInputNotifyPeer]> = [
	['people', {_: 'inputNotifyUsers'}],
	['groups', {_: 'inputNotifyChats'}],
	['channels', {_: 'inputNotifyBroadcasts'}],
];

type Parts = {
	readonly guard?: RequestGuard;
	/** For the tests, that must not connect to anything */
	readonly makeLibrary?: typeof makeLibrary;
	readonly maxOpeningMs?: number;
};

/** The chats of a Telegram account. */
export class TelegramClient
	// eslint-disable-next-line unicorn/prefer-event-target
	extends EventEmitter<ConnectorEvents>
	implements Connector
{
	public readonly settings = telegramSettings;
	public readonly maxMediaTogether = MAX_ALBUM;

	private readonly logger = createContextualLogger('TelegramClient');
	private readonly guard: RequestGuard;
	private readonly library: BaseTelegramClient;
	private readonly connection: TelegramConnection;
	private readonly access: Access;
	private readonly lists: ChatLists;
	private readonly live: LiveUpdates;
	private readonly sender: Sender;
	private readonly key: string;
	private ring: {id: string; call: IncomingCall} | undefined;
	private currentCall: TelegramVideoCall | undefined;
	private problem: string | undefined;

	constructor(
		{key, ...codes}: TelegramSession,
		{guard, makeLibrary: make = makeLibrary, maxOpeningMs}: Parts = {},
	) {
		super();
		this.key = key;
		this.guard =
			guard ??
			new RequestGuard({
				getBackgroundLimit,
				onLoginRequired: () => {
					this.handleLoginRequired();
				},
			});
		this.library = make(codes, {
			guard: this.guard,
			updates: {
				// What was missed while the app was closed comes with the lists
				catchUp: false,
				onChannelTooLong: (_, difference) => {
					this.handleTooMuchMissed(difference);
				},
			} satisfies UpdatesManagerParams,
			onDrop: reason => {
				this.connection.noteProblem(reason);
			},
			missed: {
				onChannel: channelId => {
					this.emit('incomplete', toChannelId(channelId));
				},
				onEverything: () => {
					for (const id of this.access.memory.chats.getIds()) {
						if (!isChannelId(id)) this.emit('incomplete', id);
					}
				},
			},
		});
		const memory = new Memory();
		this.connection = new TelegramConnection(
			this.library,
			{
				onStatus: (status, reason) => {
					if (status !== 'connected') {
						this.ring?.call.cancel();
						this.currentCall?.end();
					}

					this.emit('status', status, reason);
				},
				onUpdate: (update, peers) => {
					this.live.handle(update, peers);
					if (this.currentCall) this.currentCall.update(update);
					else if (update._ === 'updatePhoneCall')
						this.receiveCall(update.phoneCall);
				},
				onStart: async () => this.start(),
			},
			maxOpeningMs,
		);
		const {library, connection} = this;
		this.access = {library, connection, memory};
		this.lists = new ChatLists(this.access, () => this.emit('folders'));
		this.sender = new Sender(this.access);
		this.live = new LiveUpdates({
			memory,
			toThread: id => this.lists.toThread(id),
			emit: (name, ...values) => this.emit(name, ...(values as never)),
			onSent: (randomId, number) => {
				this.sender.noteSent(randomId, number);
			},
			onFolders: update => {
				void this.tryInBackground('read the folders again', async () =>
					this.lists.changeFolders(update),
				);
			},
		});
	}

	/** Those the user made are known once there is a connection */
	public get folders(): readonly Folder[] {
		return this.lists.folders;
	}

	public getUsername(): string | undefined {
		const {people} = this.access.memory;
		const contact = people.get(people.getSelfId() ?? '');
		return contact?.username ?? contact?.name;
	}

	/** Starts receiving what happens, with the key that was saved. */
	public async open(): Promise<void> {
		await this.library.importSession(this.key);
		const self = await this.library.storage.self.fetch();
		if (self) this.access.memory.people.noteSelf(String(self.userId));
		await this.connection.open();
	}

	/** To call when leaving: the live connection would keep the app open. */
	public async close(): Promise<void> {
		this.ring?.call.cancel();
		this.currentCall?.end();
		await this.connection.close();
	}

	public getStatus(): ConnectionStatus {
		return this.connection.getStatus();
	}

	public getProblem(): string | undefined {
		return this.problem;
	}

	public isLost(): boolean {
		return this.connection.isLost();
	}

	public async reconnect(): Promise<void> {
		await this.connection.reconnect();
	}

	/** Its requests stay under the limit for automatic ones. */
	public async runInBackground<T>(work: () => Promise<T>): Promise<T> {
		return this.guard.runInBackground(work);
	}

	public getReport(): ServiceReport[] {
		const {lastHour, background, total, pausedUntil} = this.guard.getUsage();
		const report: ServiceReport[] = [
			{
				text: `Requests to Telegram: ${lastHour} in the last hour (${background} automatic), ${total} since you opened the app`,
			},
			{text: 'Only the servers of Telegram written in the app are used'},
		];
		if (pausedUntil) {
			const time = pausedUntil.toLocaleTimeString([], {
				hour: '2-digit',
				minute: '2-digit',
			});
			report.push({
				text: `Telegram asked to slow down: automatic requests are paused until ${time}`,
				isWarning: true,
			});
		}

		return report;
	}

	public async getThreads(
		folder: string,
		options: PageOptions & {readonly isNextPage?: boolean},
	): Promise<ThreadPage> {
		return this.attempt('load the chats', async () =>
			this.lists.load(folder, options),
		);
	}

	public async searchThreads(query: string): Promise<Thread[]> {
		return this.attempt('search the chats', async () => {
			const ids = await searchChats(this.access, query);
			return ids.map(id => this.lists.toThread(id));
		});
	}

	public async searchPeople(query: string): Promise<Thread[]> {
		return this.attempt('search the people', async () =>
			searchPeople(this.access, query),
		);
	}

	public async openPerson(personId: string): Promise<Thread> {
		return this.attempt('open the chat with someone', async () => {
			if (!this.access.memory.chats.has(personId)) {
				await loadChats(this.access, [personId]);
			}

			return this.lists.toThread(personId);
		});
	}

	/** Telegram has no chats that wait for a yes. */
	public async acceptRequest(): Promise<void> {
		throw new Error('Telegram has no requests to accept');
	}

	public async getMessages(
		threadId: string,
		options: PageOptions & {readonly cursor?: string},
	): Promise<MessagePage> {
		return this.attempt('load the messages', async () => {
			const getSeenId = () => this.lists.toThread(threadId).seenId;
			const seenBefore = getSeenId();
			const page = await loadHistory(this.access, threadId, options);
			// Until when the other has read is known only with the message in hand
			if (getSeenId() !== seenBefore) this.live.tellThread(threadId);
			return page;
		});
	}

	public async getMessage(
		threadId: string,
		messageId: string,
	): Promise<Message | undefined> {
		return this.attempt('load a message', async () => {
			const messages = await askMessages(this.access, threadId, [messageId]);
			return messages.find(({id}) => id === messageId);
		});
	}

	/** On Telegram nothing is published apart from the chats. */
	public async getPost(): Promise<undefined> {
		return undefined;
	}

	public download({ref}: MediaFile): MediaDownload {
		return downloadFile(this.access, ref);
	}

	/** They come through the connection, and have no address on the web. */
	public getWebAddress(): undefined {
		return undefined;
	}

	public async markAsSeen(threadId: string, messageId: string): Promise<void> {
		const {library, memory} = this.access;
		const {chats} = memory;
		if (chats.isRead(threadId, messageId)) return;
		await this.attempt('mark as seen', async () => {
			const maxId = getNumber(messageId);
			if (isChannelId(threadId)) {
				const channel = await getChannel(this.access, threadId);
				await library.call({_: 'channels.readHistory', channel, maxId});
			} else {
				const peer = await getPeer(this.access, threadId);
				noteCount(
					this.access,
					await library.call({_: 'messages.readHistory', peer, maxId}),
				);
			}

			if (chats.isMarkedUnread(threadId)) {
				await this.setUnreadMark(threadId, false);
			}

			chats.read(threadId, messageId);
		});
	}

	/** Puts a chat back among those to read. The others are not told. */
	public async markAsUnread(threadId: string): Promise<void> {
		await this.attempt('mark a chat as unread', async () =>
			this.setUnreadMark(threadId, true),
		);
	}

	/** Tells who sent it that something was opened, or a voice message heard. */
	public async markAsOpened(
		threadId: string,
		messageId: string,
		isReplay: boolean,
	): Promise<void> {
		const {library, memory} = this.access;
		const message = memory.getMessage(messageId);
		if (message && wasOpened(message)) {
			// Perhaps from another device: who said yes here did not know it yet
			if (message.itemType === 'view_once') {
				throw new Error(alreadyOpenedMessage);
			}

			return;
		}

		// Telegram tells it once
		if (isReplay) return;
		await this.attempt('mark as opened', async () => {
			const id = [getNumber(messageId)];
			if (isChannelId(threadId)) {
				const channel = await getChannel(this.access, threadId);
				await library.call({_: 'channels.readMessageContents', channel, id});
			} else {
				noteCount(
					this.access,
					await library.call({_: 'messages.readMessageContents', id}),
				);
			}
		});
		memory.change(toChannel(threadId), [getNumber(messageId)], toOpened);
	}

	public getMentionUsers(
		users: readonly User[],
		authors: readonly Message[],
	): readonly User[] {
		const recent = authors.flatMap(({userId}) => {
			const contact = this.access.memory.people.get(userId);
			return contact &&
				!contact.isReadOnly &&
				(contact.kind === 'person' || contact.kind === 'bot')
				? [toUser(contact)]
				: [];
		});
		return [...users, ...recent];
	}

	public async sendText(
		threadId: string,
		text: string,
		options: TextOptions,
	): Promise<string> {
		return this.attemptToSend('send a message', async () =>
			this.sender.sendText(threadId, text, options),
		);
	}

	/** Only in a chat with a person something can be seen once. */
	public getMediaViews(
		threadId: string,
		_kind: Media['kind'],
	): readonly MediaView[] {
		const {people} = this.access.memory;
		return people.get(threadId)?.kind === 'person'
			? ['keep', 'once']
			: ['keep'];
	}

	public async sendMedia(
		threadId: string,
		media: readonly MediaToSend[],
		view: MediaView,
	): Promise<string[]> {
		return this.attemptToSend('send photos or videos', async () => {
			// Otherwise it would stay in the chat, or be refused after being uploaded
			if (
				media.some(
					({kind}) => !this.getMediaViews(threadId, kind).includes(view),
				)
			) {
				throw new Error('In this chat it cannot be sent this way');
			}

			return this.sender.sendMedia(threadId, media, view);
		});
	}

	public get incomingCall(): IncomingCall | undefined {
		return this.ring?.call;
	}

	public videoCall(threadId: string): VideoCall | undefined {
		if (this.access.memory.people.get(threadId)?.kind !== 'person')
			return undefined;
		return {
			kind: 'native',
			start: async context => this.startCall(threadId, context),
		};
	}

	public async sendReaction(
		threadId: string,
		messageId: string,
		emoji: string,
	): Promise<void> {
		await this.attempt('send a reaction', async () => {
			const answer = await this.library.call({
				_: 'messages.sendReaction',
				peer: await getPeer(this.access, threadId),
				msgId: getNumber(messageId),
				// Telegram knows them without the sign that asks for the coloured one
				reaction: [
					{_: 'reactionEmoji', emoticon: emoji.replaceAll('\uFE0F', '')},
				],
				addToRecent: true,
			});
			this.library.handleClientUpdate(answer, false);
		});
	}

	/** Takes back a message for everybody. */
	public async unsend(threadId: string, messageId: string): Promise<void> {
		const {library, memory} = this.access;
		if (memory.getMessage(messageId)?.isOutgoing !== true) {
			throw new Error('Only what you sent can be taken back');
		}

		await this.attempt('take back a message', async () => {
			const id = [getNumber(messageId)];
			if (isChannelId(threadId)) {
				const channel = await getChannel(this.access, threadId);
				noteCount(
					this.access,
					await library.call({_: 'channels.deleteMessages', channel, id}),
					threadId,
				);
			} else {
				noteCount(
					this.access,
					await library.call({
						_: 'messages.deleteMessages',
						revoke: true,
						id,
					}),
				);
			}

			this.live.remove(toChannel(threadId), id);
		});
	}

	private receiveCall(request: tl.TypePhoneCall): void {
		const id = request.id.toString();
		if (request._ !== 'phoneCallRequested') {
			if (this.ring?.id === id && request._ !== 'phoneCallWaiting')
				this.ring.call.cancel();
			return;
		}

		const remaining = request.date * 1000 + 45_000 - Date.now();
		const {people} = this.access.memory;
		const from = String(request.adminId);
		if (
			this.ring !== undefined ||
			remaining <= 0 ||
			from === people.getSelfId() ||
			String(request.participantId) !== people.getSelfId()
		)
			return;
		const call = new IncomingCall(
			{
				title: people.getName(from),
				video: Boolean(request.video),
				answer: async (context, video) =>
					this.startCall(from, context, {request, video}),
				decline: async () => {
					this.connection.assertUp();
					await this.library.call({
						_: 'phone.discardCall',
						peer: phonePeer(request),
						video: Boolean(request.video),
						duration: 0,
						connectionId: Long.ZERO,
						reason: {_: 'phoneCallDiscardReasonBusy'},
					});
				},
			},
			Math.min(remaining, 45_000),
		);
		this.ring = {id, call};
		call.signal.addEventListener(
			'abort',
			() => {
				if (this.ring?.call === call) this.ring = undefined;
			},
			{once: true},
		);
		this.emit('incoming', call);
	}

	private async startCall(
		threadId: string,
		context: CallContext,
		answer?: {request: tl.RawPhoneCallRequested; video: boolean},
	): Promise<void> {
		context.signal.throwIfAborted();
		if (this.currentCall !== undefined || (!answer && this.ring !== undefined))
			throw new Error('Already in a call');
		const call = new TelegramVideoCall(this.access, threadId, context, answer);
		this.currentCall = call;
		context.signal.addEventListener(
			'abort',
			() => {
				this.currentCall = undefined;
			},
			{once: true},
		);
		await call.start();
	}

	private async setUnreadMark(
		threadId: string,
		isMarkedUnread: boolean,
	): Promise<void> {
		await this.library.call({
			_: 'messages.markDialogUnread',
			unread: isMarkedUnread,
			peer: {
				_: 'inputDialogPeer',
				peer: await getPeer(this.access, threadId),
			},
		});
		this.access.memory.chats.change(threadId, {isMarkedUnread});
	}

	/** What the lists need, asked for only once: from then on it comes live. */
	private async start(): Promise<void> {
		const {people, chats} = this.access.memory;
		const parts = [
			async () => {
				const askedAt = performance.now();
				const users = await this.library.call({
					_: 'users.getUsers',
					id: [{_: 'inputUserSelf'}],
				});
				people.learn({users}, askedAt);
			},
			async () => this.lists.loadFolders(),
			...chatGroups.map(([group, peer]) => async () => {
				const askedAt = performance.now();
				const settings = await this.library.call({
					_: 'account.getNotifySettings',
					peer,
				});
				chats.muteGroup(group, settings.muteUntil, askedAt);
			}),
		];
		await Promise.all(
			parts.map(async part =>
				this.tryInBackground('ask for something at the beginning', part),
			),
		);
	}

	/** For what the chats can also be read without. */
	private async tryInBackground(
		what: string,
		work: () => Promise<void>,
	): Promise<void> {
		try {
			await this.guard.runInBackground(work);
		} catch (error) {
			this.log(what, error);
		}
	}

	/** So much happened in a channel that Telegram gives only the end of it. */
	private handleTooMuchMissed({
		dialog,
		...answer
	}: tl.updates.RawChannelDifferenceTooLong): void {
		this.live.learn(answer);
		const {memory} = this.access;
		// The library gives in order what happens, also while it asks for this
		const askedAt = performance.now();
		for (const id of memory.addDialogs(
			{...answer, dialogs: [dialog]},
			askedAt,
		)) {
			this.live.tellThread(id);
			this.emit('incomplete', id);
		}
	}

	private handleLoginRequired(): void {
		if (this.problem) return;
		this.problem = loginAgainMessage;
		this.emit('problem', loginAgainMessage);
		void this.connection.giveUp();
	}

	/** Does something that the user asked for, or says why it cannot. */
	private async attempt<T>(what: string, work: () => Promise<T>): Promise<T> {
		return this.attemptToSend(what, async () => {
			this.connection.assertUp();
			return work();
		});
	}

	/** Also without a connection: that something arrived can be known already. */
	private async attemptToSend<T>(
		what: string,
		work: () => Promise<T>,
	): Promise<T> {
		try {
			return await work();
		} catch (error) {
			const problem = explain(error);
			this.log(what, problem);
			throw problem;
		}
	}

	/** Without who and what: only the kind of problem. */
	private log(what: string, error: unknown): void {
		const problem = explain(error);
		if (problem instanceof RequestLimitError) {
			this.logger.info(`Did not ${what}: enough was asked for`);
			return;
		}

		// Of what may have been sent, what Telegram said the last time
		const refusal =
			problem instanceof UncertainSendError ? problem.cause : problem;
		const reason =
			refusal instanceof TelegramError ? ` (${describeRefusal(refusal)})` : '';
		this.logger.error(`Failed to ${what}${reason}`, problem);
	}
}
