import {createHash} from 'node:crypto';
import {
	ALL_WA_PATCH_NAMES,
	DisconnectReason,
	generateMessageIDV2,
	generateWAMessageFromContent,
	proto,
	WAMessageStatus,
	type BaileysEventMap,
	type WAMessage,
	type WAMessageKey,
} from 'baileys';
import type {
	MessagePageOptions,
	TypingAction,
} from '../../../chat/connector.js';
import type {MessagePage, Thread, ThreadPage} from '../../../chat/types.js';
import type {MediaView} from '../../../media/to-send.js';
import {isOffline} from '../../../utils/error-text.js';
import {isUntrustedServerError} from '../../secure-connections.js';
import {
	limits,
	type AccountChange,
	type DropCode,
	type EndCode,
	type OutgoingMedia,
	type SavedAccount,
	type WorkerMessage,
	type WorkerMethods,
} from '../protocol.js';
import {getRetryDelay} from '../retry-delay.js';
import {ChatStore, type Chat, type StoredMessage} from './chat-store.js';
import {History} from './history.js';
import {isGroupJid, isHiddenJid, isPhoneJid, normalizeJid} from './jid.js';
import {Keys} from './keys.js';
import {getLatestVersion, openSocket, type Socket} from './library.js';
import {downloadMedia, makeMediaMessage} from './media.js';
import {readRef} from './message-key.js';
import {getDownloadable, getStill} from './message-parser.js';
import {Outbox, type Sending} from './outbox.js';
import {People, type ContactSource} from './people.js';
import {getStatusCode, inTime, Problem} from './problem.js';
import {getQuotable, unwrap} from './unwrap.js';

/** What it says without being asked */
export type EngineNews = Extract<
	WorkerMessage,
	{type: 'status' | 'over' | 'code' | 'linked' | 'settled' | 'live'}
>;

export type EngineOptions = {
	/** Missing to link this computer for the first time */
	readonly account?: SavedAccount;
	/** Over once it is on the disk */
	readonly save: (change: AccountChange) => Promise<void>;
	readonly tell: (news: EngineNews) => void;
	readonly onSocket?: (
		socket: Socket,
		name: (caller: string) => string,
	) => void;
	readonly open?: typeof openSocket;
	readonly getVersion?: typeof getLatestVersion;
};

/** Not at every message, but soon: what is not there would not be asked for */
const SAVE_CHATS_AFTER_MS = 2000;
/** How long the first list waits for the names of chats and groups */
const NAMES_TIMEOUT_MS = 8000;
/** How long the phone can take to send its chats to a computer just linked */
const FIRST_CHATS_TIMEOUT_MS = 60_000;
/** And how long after the first ones, if it does not say it is over */
const LAST_CHATS_TIMEOUT_MS = 15_000;
const UPLOAD_AGAIN_TIMEOUT_MS = 20_000;
/** Then it may have been sent: before the app stops waiting for an answer */
const SEND_TIMEOUT_MS = 25_000;
/** For what was said last to leave, also when the network is gone */
const CLOSE_TIMEOUT_MS = 1000;
/** A connection that lasts less than this has failed again */
const STABLE_AFTER_MS = 60_000;
const CHECK_EVERY_MS = 10_000;
const SLEEP_GAP_MS = 30_000;
// Longer than even the longest scheduled retry in getRetryDelay.
const STALLED_MS = 150_000;
const MAX_FOUND = 50;

/** What WhatsApp says when it does not want this computer anymore */
const ends: Readonly<Record<number, EndCode>> = {
	[DisconnectReason.loggedOut]: 'logged-out',
	[DisconnectReason.forbidden]: 'banned',
	[DisconnectReason.connectionReplaced]: 'replaced',
	[DisconnectReason.multideviceMismatch]: 'logged-out',
};
const RESTART = Number(DisconnectReason.restartRequired);
const OUTDATED = 405;
const RESTRICTED = 463;
/** With these nobody knows how it ended: it may have been sent */
const UNSURE = new Set([
	DisconnectReason.loggedOut,
	DisconnectReason.timedOut,
	DisconnectReason.connectionClosed,
	DisconnectReason.connectionReplaced,
	409,
]);

const {HistorySyncType} = proto.HistorySync;
const {ProtocolMessage} = proto.Message;

/** The reason is inside the error the library makes */
const getCause = (error: unknown): unknown =>
	(error as {data?: unknown} | undefined)?.data ?? error;

function getDrop(error: unknown): DropCode {
	const cause = getCause(error);
	if (isUntrustedServerError(cause)) return 'blocked';
	return isOffline(cause) ? 'offline' : 'interrupted';
}

function toSendProblem(error: unknown): Problem {
	if (error instanceof Problem) return error;
	const code = getStatusCode(error) ?? 0;
	if (code === RESTRICTED) return new Problem('restricted', {cause: error});
	const isRefused = code >= 400 && code < 500 && !UNSURE.has(code);
	return new Problem(isRefused ? 'refused' : 'uncertain', {cause: error});
}

/**
 * The id a message leaves with: the same every time it is tried again, so that
 * who has already received it sees it once. It has nothing of the chat, which can
 * turn out to be the same as another one in the meantime.
 */
function makeMessageId(sendingId: string): string {
	const hash = createHash('sha256').update(sendingId).digest('hex');
	// As the library makes them
	return `3EB0${hash.slice(0, 18).toUpperCase()}`;
}

/** What leaves, once it is ready */
type Outgoing = {
	readonly content: proto.IMessage;
	readonly quoted?: StoredMessage;
};

const wait = async (ms: number) =>
	new Promise<void>(resolve => {
		setTimeout(resolve, ms).unref();
	});

/**
 * Everything the app can do with WhatsApp: it joins the library, which talks to
 * its servers, and the chats, which are in memory.
 */
export class Engine implements WorkerMethods {
	private readonly options: EngineOptions;
	private readonly keys: Keys;
	private readonly people: People;
	private readonly store: ChatStore;
	private readonly history: History;
	private readonly isNew: boolean;
	private socket: Socket;
	private isConnected = false;
	private isClosed = false;
	private connectedAt = 0;
	private lastCheck = Date.now();
	private lastStatus = this.lastCheck;
	private watch?: NodeJS.Timeout;
	private resetting?: Promise<void>;
	private updatingVersion = false;
	private failures = 0;
	private hasAskedVersion = false;
	/** The chats already given, for the next page of each list */
	private readonly given = new Map<string, Set<string>>();
	private readonly outbox: Outbox;
	/** Until what the phone knows of the chats has been read all over again */
	private isCatchingUp = true;
	private hasNames: Promise<void> | undefined;
	/** What is being opened: a second time would be told too */
	private readonly opening = new Set<string>();
	/** Deleted on the phone, maybe before something new came */
	private readonly deleted = new Set<string>();
	private saveTimer: NodeJS.Timeout | undefined;
	private settleTimer: NodeJS.Timeout | undefined;
	private isSettled = false;

	constructor(options: EngineOptions) {
		this.options = options;
		const {account, save, tell} = options;
		this.isNew = account === undefined;
		this.keys = new Keys(account, save, (hidden, phone) => {
			this.people.link(hidden, phone);
		});
		this.people = new People({
			onMerge: merge => {
				this.store.merge(merge);
			},
			onChange: id => {
				this.store.noteReach(id);
				this.store.refreshName(id);
			},
			onName: id => {
				this.store.refreshName(id);
			},
		});
		this.store = new ChatStore(this.people, tell, isUrgent => {
			this.planSave(isUrgent);
		});
		this.history = new History(
			this.store,
			{
				isConnected: () => this.isConnected,
				askOlder: async (before, time, count) =>
					this.socket.fetchMessageHistory(count, before, time),
				askAgain: async keys => this.askAgain(keys),
			},
			chatId => {
				tell({type: 'live', name: 'incomplete', value: chatId});
			},
		);
		const findId = ({id}: Chat) => this.people.findId(id) ?? id;
		this.outbox = new Outbox(
			// Also once it is no longer there
			(first, second) => findId(first) === findId(second),
		);
		this.store.restore(account?.chats ?? '');
		// What the library found out last may not be with the chats
		this.keys.tellLinks();
		this.learnOwn();
		this.socket = this.makeSocket();
	}

	/** Goes on trying on its own until `finish`. */
	public start(): void {
		if (!this.isNew && !this.watch) {
			this.watch = setInterval(() => {
				void this.checkConnectionHealth();
			}, CHECK_EVERY_MS);
			this.watch.unref();
		}

		// How it goes is told by the events
		this.socket.connect().catch(() => undefined);
	}

	/** By hand: skip the delay, without interrupting an active connection. */
	public async reconnect(): Promise<void> {
		if (this.isClosed || this.isConnected || this.updatingVersion) return;
		if (this.resetting) return this.resetting;
		this.start();
	}

	/** A suspended Mac can wake with a socket that still looks open. */
	public async checkConnectionHealth(now = Date.now()): Promise<void> {
		const slept =
			now - Math.max(this.lastCheck, this.lastStatus) > SLEEP_GAP_MS;
		this.lastCheck = now;
		if (this.isNew || this.isClosed || this.updatingVersion || this.resetting)
			return;
		if (!slept && (this.isConnected || now - this.lastStatus < STALLED_MS))
			return;

		this.resetting = this.resetConnection();
		try {
			await this.resetting;
		} finally {
			this.lastStatus = Math.max(this.lastStatus, now);
			this.resetting = undefined;
		}
	}

	// The chats

	public async getThreads(
		folder: string,
		{limit, isNextPage}: {limit: number; isNextPage: boolean},
	): Promise<ThreadPage> {
		if (this.isConnected) {
			await Promise.race([this.hasNames, wait(NAMES_TIMEOUT_MS)]);
		}

		const given = isNextPage ? this.given.get(folder) : undefined;
		const left = this.store
			.list(folder)
			.filter(({id}) => given?.has(id) !== true);
		const page = left.slice(0, limit);
		for (const {id} of await this.history.loadLast(page)) {
			const chat = this.deleted.delete(id) && this.store.lookUp(id);
			if (chat) this.removeChat(chat);
		}

		// A chat can have been deleted, reopened or joined to another meanwhile.
		const current = new Set(page.map(({id}) => this.store.lookUp(id)));
		const threads = [...current]
			.filter(chat => chat !== undefined)
			.filter(chat => chat.last)
			.map(chat => this.store.toThread(chat));
		this.given.set(
			folder,
			new Set([...(given ?? []), ...threads.map(({id}) => id)]),
		);
		return {threads, hasMore: left.length > page.length};
	}

	public async searchThreads(query: string): Promise<Thread[]> {
		return this.store
			.search(query)
			.slice(0, MAX_FOUND)
			.map(chat => this.store.toThread(chat));
	}

	public async searchPeople(query: string): Promise<Thread[]> {
		return this.people
			.search(query)
			.slice(0, MAX_FOUND)
			.map(id => this.store.toThread(this.getPerson(id)));
	}

	public async openPerson(personId: string): Promise<Thread> {
		return this.store.toThread(this.getPerson(personId));
	}

	public callTarget(
		threadId: string,
	): {socket: Socket; address: string} | undefined {
		if (!this.isConnected || this.isClosed) return undefined;
		const chat = this.store.lookUp(threadId);
		if (!chat || chat.hasLeft || chat.isGroup) return undefined;
		const address = this.store.getRecipient(chat);
		if (
			!address ||
			this.people.isMe(address) ||
			(!isHiddenJid(address) && !isPhoneJid(address))
		)
			return undefined;
		return {socket: this.socket, address};
	}

	/** Only the current owner can receive presence, just as for a message. */
	public async updateTyping(
		threadId: string,
		action: TypingAction,
	): Promise<boolean> {
		if (!this.isConnected || this.isClosed) return false;
		const chat = this.store.lookUp(threadId);
		if (!chat || chat.hasLeft) return false;
		const address = this.store.getRecipient(chat);
		if (!address || this.people.isMe(address)) return false;

		if (action === 'subscribe') await this.socket.presenceSubscribe(address);
		else
			await this.socket.sendPresenceUpdate(
				action === 'start' ? 'composing' : 'paused',
				address,
			);
		return true;
	}

	public async markAsSeen(threadId: string, messageId: string): Promise<void> {
		const message = this.getStored(this.getChat(threadId), messageId);
		const told = new Set<string>();
		for (;;) {
			// Only older pages can add more. A new message can have an earlier time.
			const chat = this.getChat(threadId);
			const unread = this.store
				.getUnread(chat, message, told.size > 0)
				.filter(({id}) => !told.has(id ?? ''));
			if (unread.length === 0) break;
			this.checkConnection();
			// eslint-disable-next-line no-await-in-loop -- until there are no others
			await this.socket.readMessages(this.toReceiptKeys(chat, unread));
			for (const {id} of unread) told.add(id ?? '');
		}

		// At once: the others know it, also if what comes next goes wrong
		const chat = this.getChat(threadId);
		this.store.setRead(chat, message, told);
		if (!chat.isMarkedUnread) return;
		this.checkConnection();
		await this.markRead(chat, true, message.raw.key, message.time);
		this.store.setMarkedUnread(this.getChat(threadId), false);
	}

	public async markAsUnread(threadId: string): Promise<void> {
		const chat = this.getChat(threadId);
		this.checkConnection();
		const {last} = chat;
		if (last) await this.markRead(chat, false, last, last.time);
		this.store.setMarkedUnread(this.getChat(threadId), true);
	}

	public async getMessages(
		threadId: string,
		options: MessagePageOptions,
	): Promise<MessagePage> {
		// From now on it is the one in use, and keeps what comes
		this.getChat(threadId);
		const {messages, cursor, isIncomplete, wasChecked} =
			await this.history.getPage(threadId, options);
		const chat = this.getChat(threadId);
		return {
			messages: messages.map(stored => this.store.toMessage(chat, stored)),
			cursor,
			...(wasChecked ? {wasChecked} : {}),
			...(isIncomplete ? {isIncomplete} : {}),
		};
	}

	public async getMessage(threadId: string, messageId: string) {
		const chat = this.getChat(threadId);
		const stored = this.store.findShown(chat, messageId);
		return stored && this.store.toMessage(chat, stored);
	}

	public async markAsOpened(
		threadId: string,
		messageId: string,
	): Promise<void> {
		const chat = this.getChat(threadId);
		const stored = this.getStored(chat, messageId);
		if (stored.isOpened) {
			// A voice can be heard again, and who sent it already knows
			if (stored.content.itemType !== 'view_once') return;
			throw new Problem('gone');
		}

		this.checkConnection();
		const {id} = stored;
		if (this.opening.has(id)) throw new Problem('gone');
		this.opening.add(id);
		try {
			// For WhatsApp it is the same for what is seen once and for a voice
			await this.socket.sendReceipts(
				this.toReceiptKeys(chat, [stored.raw.key]),
				'played',
			);
			// The chat can be another one, and what is in memory too
			this.store.setOpened(this.getChat(threadId), id);
		} finally {
			this.opening.delete(id);
		}
	}

	/** The pieces of a photo, a video or a file, as they come. */
	public async *download(ref: string): AsyncGenerator<Uint8Array> {
		const [chatId, name, part] = readRef(ref) ?? [];
		if (!chatId || !name) throw new Problem('gone');

		const stored = this.store.findNamed(this.getChat(chatId), name);
		if (!stored) throw new Problem('gone');
		const {raw, content} = stored;
		const canOpen = content.itemType === 'view_once' && content.media;
		if (part === 'once' ? !canOpen : unwrap(raw).isViewOnce) {
			throw new Problem('gone');
		}

		const still = part === 'still' ? getStill(raw) : undefined;
		if (still) {
			yield still;
			return;
		}

		const media = getDownloadable(raw);
		if (!media) throw new Problem('gone');
		yield* downloadMedia(media.node, media.type, async () => {
			this.checkConnection();
			await Promise.race([
				this.socket.updateMediaMessage(raw),
				wait(UPLOAD_AGAIN_TIMEOUT_MS),
			]);
		});
	}

	// Sending

	public async sendText(
		threadId: string,
		text: string,
		{
			sendingId,
			replyToId,
			mentions = [],
		}: Parameters<WorkerMethods['sendText']>[2],
	): Promise<string> {
		return this.sendOnce(threadId, sendingId, async () => {
			const chat = this.getChat(threadId);
			const mentioned = new Set<string>();
			let from = 0;
			let written = '';
			for (const {userId, offset, length} of mentions) {
				const same = (id: string) => this.people.isSame(userId, id);
				const member = chat.isGroup
					? [...(chat.members?.keys() ?? [])].some(id => same(id)) ||
						chat.messages.some(message => same(message.senderId))
					: same(chat.id);
				const [jid] = this.people.getJids(userId);
				if (
					!member ||
					!jid ||
					this.people.isMe(jid) ||
					offset < from ||
					text[offset] !== '@' ||
					length < 2 ||
					offset + length > text.length
				)
					throw new Problem('refused');
				mentioned.add(jid);
				written += text.slice(from, offset) + '@' + jid.split('@')[0]!;
				from = offset + length;
			}

			return {
				content: {
					extendedTextMessage: {
						text: written + text.slice(from),
						...(mentioned.size > 0 && {
							contextInfo: {mentionedJid: [...mentioned]},
						}),
					},
				},
				quoted:
					replyToId === undefined ? undefined : this.getStored(chat, replyToId),
			};
		});
	}

	public async sendMedia(
		threadId: string,
		media: OutgoingMedia,
		view: MediaView,
	): Promise<string> {
		return this.sendOnce(threadId, media.sendingId, async () => {
			this.checkConnection();
			const servers = await this.getMediaServers();
			const isOnce = view === 'once';
			return {content: await makeMediaMessage(media, {isOnce, servers})};
		});
	}

	public async sendReaction(
		threadId: string,
		messageId: string,
		emoji: string,
	): Promise<void> {
		const chat = this.getChat(threadId);
		const stored = this.getStored(chat, messageId);
		await this.relay(chat, generateMessageIDV2(), {
			reactionMessage: {
				key: this.toKey(chat, stored),
				text: emoji,
				senderTimestampMs: Date.now(),
			},
		});
		this.store.react(stored.raw.key, {text: emoji, key: {fromMe: true}});
	}

	public async unsend(threadId: string, messageId: string): Promise<void> {
		const chat = this.getChat(threadId);
		const stored = this.getStored(chat, messageId);
		const key = this.toKey(chat, stored);
		await this.relay(
			chat,
			generateMessageIDV2(),
			{protocolMessage: {key, type: ProtocolMessage.Type.REVOKE}},
			{edit: '7'},
		);
		this.store.forget([stored.raw.key]);
	}

	// The end

	public async logOut(): Promise<void> {
		this.checkConnection();
		this.isClosed = true;
		await this.socket.logout();
		await this.close();
	}

	public async finish(): Promise<void> {
		this.isClosed = true;
		clearTimeout(this.settleTimer);
		await this.saveChats();
		await this.close();
	}

	private async close(): Promise<void> {
		clearInterval(this.watch);
		this.store.close();
		await Promise.race([this.socket.destroy(), wait(CLOSE_TIMEOUT_MS)]);
	}

	/** The chat where the user is doing something. */
	private getChat(threadId: string): Chat {
		const isPerson = isPhoneJid(threadId) || isHiddenJid(threadId);
		const chat =
			this.store.lookUp(threadId) ??
			// Someone nobody has written to yet
			(isPerson ? this.getPerson(threadId) : undefined);
		if (!chat) throw new Problem('gone');
		this.store.noteUse(chat);
		return chat;
	}

	/** @throws rather than taking someone for who has their number now */
	private getPerson(personId: string): Chat {
		const chat = this.store.openPerson(personId);
		if (!chat) throw new Problem('unclear');
		return chat;
	}

	private getStored(chat: Chat, messageId: string): StoredMessage {
		const stored = this.store.findShown(chat, messageId);
		if (!stored) throw new Problem('gone');
		return stored;
	}

	private checkConnection(): void {
		if (!this.isConnected) throw new Problem('not-connected');
	}

	/** @throws rather than writing to someone else */
	private getRecipient(chat: Chat): string {
		const recipient = this.store.getRecipient(chat);
		if (recipient === undefined) throw new Problem('unclear');
		return recipient;
	}

	/** How to name a message to the others in a chat. */
	private toKey(chat: Chat, {raw: {key}}: StoredMessage): WAMessageKey {
		const {id, fromMe, participant} = key;
		// The same chat, also if it was called in another way
		return {remoteJid: this.getRecipient(chat), id, fromMe, participant};
	}

	/** The receipts go where each message came from, if it is still theirs. */
	private toReceiptKeys(
		chat: Chat,
		keys: readonly WAMessageKey[],
	): WAMessageKey[] {
		return keys.map(key =>
			this.store.isStillOf(chat, key.remoteJid)
				? key
				: {...key, remoteJid: this.getRecipient(chat)},
		);
	}

	/** @param key - of the last message this is about */
	private async markRead(
		chat: Chat,
		isRead: boolean,
		{id, fromMe, participant}: WAMessageKey,
		time: number,
	): Promise<void> {
		const remoteJid = this.store.getAddress(chat);
		await this.socket.chatModify(
			{
				markRead: isRead,
				lastMessages: [
					{
						key: {remoteJid, id, fromMe, participant},
						messageTimestamp: Math.floor(time / 1000),
					},
				],
			},
			remoteJid,
		);
	}

	private async getMediaServers() {
		try {
			return await this.socket.refreshMediaConn(false);
		} catch (error) {
			// Nothing has left yet
			throw new Problem('not-told', {cause: error});
		}
	}

	/**
	 * Sends something, unless it is already there from the time before.
	 *
	 * @param prepare - what has to be done before it leaves
	 * @returns how the screen calls it
	 */
	private async sendOnce(
		threadId: string,
		sendingId: string,
		prepare: () => Promise<Outgoing>,
	): Promise<string> {
		const key = {id: makeMessageId(sendingId), fromMe: true};
		const chat = this.getChat(threadId);
		const isThere = () =>
			this.store.findMessage(this.getChat(threadId), key) !== undefined;
		try {
			const outgoing = isThere() ? undefined : await prepare();
			// It can turn out to be there while it gets ready
			if (outgoing && !isThere()) {
				await this.send(this.getChat(threadId), key.id, outgoing);
			}
		} catch (error) {
			// A confirmation can arrive even while another upload fails.
			const current = this.store.lookUp(threadId);
			if (current && this.store.findMessage(current, key)) {
				return this.store.toShownId(current, key);
			}

			// What goes wrong now says nothing of the time before
			if (!this.outbox.get(chat, key.id)?.isUncertain) throw error;
			throw new Problem('uncertain', {cause: error});
		}

		return this.store.toShownId(this.getChat(threadId), key);
	}

	private async send(
		chat: Chat,
		id: string,
		{content, quoted}: Outgoing,
	): Promise<void> {
		const address = this.getRecipient(chat);
		const {me} = this.keys.state.creds;
		// Who is called by the hidden number has to find mine too in an answer
		const isHidden =
			isHiddenJid(address) || quoted?.raw.key.participant?.endsWith('@lid');
		const message = generateWAMessageFromContent(address, content, {
			messageId: id,
			userJid: (isHidden ? me?.lid : undefined) ?? me?.id ?? '',
			// Never before what it answers to, whatever this clock says
			timestamp: new Date(Math.max(Date.now(), chat.last?.time ?? 0)),
			ephemeralExpiration: chat.timer?.[0],
			quoted: quoted && {
				...quoted.raw,
				key: this.toKey(chat, quoted),
				message: getQuotable(quoted.raw),
			},
		});
		const sending = this.outbox.add(chat, message);
		const wasUncertain = sending.isUncertain;
		sending.isUncertain = false;
		const leaving = this.relay(chat, id, message.message!);
		// Also after nobody waits for it anymore: it may just be slow
		leaving.then(
			() => {
				this.confirm(sending);
			},
			() => undefined,
		);
		try {
			await inTime(
				Promise.race([leaving, sending.confirmed]),
				SEND_TIMEOUT_MS,
				'uncertain',
			);
		} catch (error) {
			sending.isUncertain =
				wasUncertain ||
				(error instanceof Problem && error.code === 'uncertain');
			if (!sending.isUncertain) this.outbox.delete(sending);
			throw error;
		}

		this.outbox.delete(sending);
		this.store.tell(this.store.addMessages([message], 'own', chat));
	}

	/** Over once the servers of WhatsApp have it. */
	private async relay(
		chat: Chat,
		messageId: string,
		message: proto.IMessage,
		additionalAttributes?: Record<string, string>,
	): Promise<void> {
		const recipient = this.getRecipient(chat);
		this.checkConnection();
		const options = {
			messageId,
			additionalAttributes,
			// Missing in the types of the library
			awaitServerAck: true,
		};
		try {
			await this.socket.relayMessage(recipient, message, options);
		} catch (error) {
			throw toSendProblem(error);
		}
	}

	private async askAgain(keys: WAMessageKey[]): Promise<string> {
		const type = proto.Message.PeerDataOperationRequestType;
		return this.socket.sendPeerDataOperationMessage({
			placeholderMessageResendRequest: keys.map(messageKey => ({messageKey})),
			peerDataOperationRequestType: type.PLACEHOLDER_MESSAGE_RESEND,
		});
	}

	// The connection

	private async resetConnection(): Promise<void> {
		const {socket} = this;
		// Keep the same socket object, keys, messages and event listeners.
		// disconnect cancels the library's pending retry before connect restarts it.
		if (this.isConnected) {
			this.store.interrupt();
			this.options.tell({type: 'status', status: 'connecting'});
		}

		this.isConnected = false;
		try {
			await socket.disconnect();
		} catch {
			// A connection already lost can also fail to close.
		}

		if (!this.isClosed && !this.updatingVersion && socket === this.socket)
			this.start();
	}

	private makeSocket(
		version?: Parameters<typeof openSocket>[0]['version'],
	): Socket {
		const {open = openSocket} = this.options;
		const socket = open({
			auth: this.keys.state,
			getMessage: async key => this.findSent(key),
			reconnect: ({statusCode}) => this.planReconnection(statusCode),
			version,
		});
		this.listen(socket.ev);
		this.options.onSocket?.(socket, caller => this.people.getNameOf(caller));
		return socket;
	}

	/** For who could not open a message, and asks for it once more. */
	private findSent(key: WAMessageKey): proto.IMessage | undefined {
		const chat = this.store.findByJid(key.remoteJid);
		if (!chat) return undefined;
		const stored = this.store.findMessage(chat, key);
		const sending = key.fromMe
			? this.outbox.get(chat, key.id ?? '')
			: undefined;
		return (stored?.raw ?? sending?.message)?.message ?? undefined;
	}

	/** @returns after how long, or `false` for never again */
	private planReconnection(statusCode = 0): number | false {
		if (this.isClosed) return false;
		// It is how it goes on once the phone has said yes
		if (statusCode === RESTART) return 0;
		if (statusCode === OUTDATED && !this.hasAskedVersion) {
			this.hasAskedVersion = true;
			this.updatingVersion = true;
			void this.updateVersion();
			return false;
		}

		const end = statusCode === OUTDATED ? 'outdated' : ends[statusCode];
		if (!end) {
			// Opening and dropping at once, over and over, is not a new start
			const hasLasted = Date.now() - this.connectedAt > STABLE_AFTER_MS;
			this.failures = this.connectedAt && hasLasted ? 1 : this.failures + 1;
			this.connectedAt = 0;
			return getRetryDelay(this.failures);
		}

		this.isClosed = true;
		clearInterval(this.watch);
		this.options.tell({type: 'over', reason: end});
		return false;
	}

	/** WhatsApp wants to be told a newer version than the one of the library. */
	private async updateVersion(): Promise<void> {
		const {getVersion = getLatestVersion, tell} = this.options;
		const version = await getVersion();
		if (this.isClosed) return;
		if (!version) {
			this.isClosed = true;
			clearInterval(this.watch);
			tell({type: 'over', reason: 'outdated'});
			return;
		}

		await this.socket.destroy();
		if (this.isClosed) return;
		this.socket = this.makeSocket(version);
		this.updatingVersion = false;
		this.start();
	}

	private updateConnection({
		connection,
		lastDisconnect,
		qr,
		isNewLogin,
	}: BaileysEventMap['connection.update']): void {
		const {tell} = this.options;
		if (qr) tell({type: 'code', text: qr});
		if (isNewLogin) tell({type: 'linked'});
		if (!connection || this.isClosed) return;
		this.lastStatus = Date.now();

		if (this.isConnected && connection !== 'open') this.store.interrupt();
		this.isConnected = connection === 'open';
		if (connection === 'open') {
			this.connectedAt = Date.now();
			this.learnOwn();
			this.hasNames ??= this.catchUp();
			if (this.isNew) this.planSettled(FIRST_CHATS_TIMEOUT_MS);
			tell({type: 'status', status: 'connected'});
		} else if (connection === 'connecting') {
			tell({type: 'status', status: 'connecting'});
		} else {
			// It is how the login goes on, and not a problem
			const {error} = lastDisconnect ?? {};
			if (getStatusCode(error) === RESTART) return;
			tell({type: 'status', status: 'disconnected', reason: getDrop(error)});
		}
	}

	private learnOwn(): void {
		const {me, accountSettings} = this.keys.state.creds;
		this.people.setOwn(me?.id, me?.lid);
		this.store.setUnarchives(accountSettings?.unarchiveChats);
	}

	/**
	 * Reads what the phone knows of chats, contacts and groups: none of it is on
	 * the disk. Once for each time the app is opened, then changes come on their own.
	 */
	private async catchUp(): Promise<void> {
		const {socket} = this;
		const getGroups = async () => {
			const groups = await socket.groupFetchAllParticipating();
			this.store.updateGroups(Object.values(groups), true);
		};

		// When it is just linked the library does it, after the first chats
		const getChats = async () =>
			this.isNew || socket.resyncAppState(ALL_WA_PATCH_NAMES, false);
		const results = await Promise.allSettled([getGroups(), getChats()]);
		// What it has read is told only now
		socket.ev.flush();
		const hasFailed = results.some(({status}) => status === 'rejected');
		// The next time it connects
		if (hasFailed) this.hasNames = undefined;
		else this.isCatchingUp = this.isNew;
	}

	private listen(events: Socket['ev']): void {
		events.on('connection.update', update => {
			this.updateConnection(update);
		});
		events.on('creds.update', () => {
			// The library has already written them over the ones it was given
			this.learnOwn();
			// Without its place on the disk the app stops on its own
			this.keys.saveCredentials().catch(() => undefined);
		});
		events.on('messaging-history.set', history => {
			this.addHistory(history);
		});
		events.on('messaging-history.status', ({syncType, status}) => {
			const isLast =
				syncType === HistorySyncType.RECENT && status === 'complete';
			if (isLast) this.settle();
		});
		events.on('presence.update', ({id, presences}) => {
			if (!this.isConnected || this.isClosed || events !== this.socket.ev)
				return;
			const jid = normalizeJid(id);
			const group = isGroupJid(jid);
			const threadId = group ? jid : this.people.knownId(jid);
			if (!threadId || !this.store.lookUp(threadId)) return;
			for (const [participant, presence] of Object.entries(presences)) {
				const from = normalizeJid(participant);
				if ((!isPhoneJid(from) && !isHiddenJid(from)) || this.people.isMe(from))
					continue;
				const known = this.people.knownId(from);
				if (!group && known !== threadId) continue;
				this.options.tell({
					type: 'live',
					name: 'typing',
					value: {
						threadId,
						userId: known ?? from,
						username: known && this.people.getName(known).slice(0, limits.name),
						isTyping: presence.lastKnownPresence === 'composing',
					},
				});
			}
		});
		events.on('messages.upsert', ({messages, type, requestId}) => {
			if (!requestId) {
				this.addNew(messages, type === 'append');
				return;
			}

			// Baileys can recover an incoming message before it even tells us
			// about the placeholder. Only our own requests are old messages.
			const recovered = this.history.receiveAgain(requestId, messages);
			if (recovered.length > 0) this.addNew(recovered, true);
		});
		events.on('messages.update', updates => {
			for (const {key, update} of updates) {
				const isThere = (update.status ?? 0) >= WAMessageStatus.SERVER_ACK;
				const sentTo = isThere ? this.confirmSent(key) : undefined;
				this.store.updateMessage(key, update, sentTo);
			}
		});
		events.on('messages.reaction', reactions => {
			for (const {key, reaction} of reactions) this.store.react(key, reaction);
		});
		events.on('message-receipt.update', receipts => {
			for (const {key, receipt} of receipts) {
				this.confirmSent(key);
				this.store.addReader(key, receipt);
			}
		});
		events.on('messages.delete', deleted => {
			if ('keys' in deleted) this.store.forget(deleted.keys);
			else if (!this.isCatchingUp) this.empty(deleted.jid);
		});
		this.listenToChats(events);
	}

	private listenToChats(events: Socket['ev']): void {
		const update = (chats: BaileysEventMap['chats.update']) => {
			for (const chat of chats) {
				this.store.updateChat(chat);
				// What it says of the past can be older than what is here
				const isRead = chat.unreadCount === 0 && !this.isCatchingUp;
				if (isRead && chat.id) this.store.readAll(chat.id);
			}
		};

		events.on('chats.upsert', update);
		events.on('chats.update', update);
		events.on('chats.delete', ids => {
			for (const id of ids) {
				const chat = this.store.findByJid(id);
				if (this.isCatchingUp) this.deleted.add(this.people.getId(id));
				else if (chat) this.removeChat(chat);
			}
		});
		events.on('contacts.upsert', contacts => {
			this.learn(contacts, 'upsert');
		});
		events.on('contacts.update', contacts => {
			this.learn(contacts, 'update');
		});
		events.on('lid-mapping.update', ({lid, pn}) => {
			this.people.link(lid, pn);
		});
		events.on('groups.upsert', groups => {
			this.store.updateGroups(groups);
		});
		events.on('groups.update', groups => {
			this.store.updateGroups(groups);
		});
		events.on('group-participants.update', ({id, participants, action}) => {
			this.store.updateMembers(id, participants, action);
		});
	}

	private removeChat(chat: Chat): void {
		this.history.cancel(chat);
		this.store.removeChat(chat);
	}

	/** The user emptied a chat on the phone. */
	private empty(jid: string): void {
		const chat = this.store.findByJid(jid);
		if (!chat) return;
		this.history.cancel(chat);
		this.store.empty(chat);
	}

	private learn(
		contacts: BaileysEventMap['contacts.update'],
		source: ContactSource,
	): void {
		const changed = contacts.map(contact => this.people.learn(contact, source));
		this.store.tell(changed.filter(id => id !== undefined));
	}

	private addNew(messages: readonly WAMessage[], isQueue: boolean): void {
		const origin = isQueue ? 'queue' : 'live';
		// They were waiting for this computer, and one was deleted before them
		for (const id of this.store.addMessages(messages, origin)) {
			this.deleted.delete(id);
		}
	}

	private addHistory({
		chats,
		contacts,
		messages,
		lidPnMappings = [],
		syncType,
		peerDataRequestSessionId: id,
	}: BaileysEventMap['messaging-history.set']): void {
		for (const {lid, pn} of lidPnMappings) this.people.link(lid, pn);
		this.learn(contacts, 'history');
		if (syncType === HistorySyncType.ON_DEMAND) {
			this.history.receiveOlder({id, chats, messages});
			return;
		}

		const changed = this.store.addMessages(messages, 'history');
		for (const chat of chats) this.store.addHistoryOf(chat);
		if (!this.isNew) {
			// A delayed sync can fill the middle without changing the preview.
			this.store.tell(changed);
			for (const value of changed) {
				if (this.store.lookUp(value)?.usedAt) {
					this.options.tell({type: 'live', name: 'incomplete', value});
				}
			}
		}

		if (chats.length > 0) this.planSettled(LAST_CHATS_TIMEOUT_MS);
	}

	/** Something is there, says who has it: it can be known before the answer. */
	private confirmSent(key: WAMessageKey): Chat | undefined {
		const chat = key.fromMe ? this.store.findByJid(key.remoteJid) : undefined;
		const sending =
			// The number it was sent to can have passed to someone else
			this.outbox.getNamed(key) ??
			(chat && this.outbox.get(chat, key.id ?? ''));
		if (!sending) return undefined;
		this.confirm(sending);
		return this.store.lookUp(sending.chat.id);
	}

	private confirm(sending: Sending): void {
		// Who is still waiting for it goes on from here
		sending.setConfirmed();
		if (!sending.isUncertain) return;
		sending.isUncertain = false;
		this.outbox.delete(sending);
		// The screen does not have it: it comes as from the phone
		this.store.addMessages([sending.message], 'live', sending.chat);
	}

	// What is kept on the disk

	private planSave(isUrgent: boolean): void {
		if (isUrgent) {
			// All together, if many are found out at once
			queueMicrotask(() => {
				void this.saveChats();
			});
			return;
		}

		this.saveTimer ??= setTimeout(() => {
			void this.saveChats();
		}, SAVE_CHATS_AFTER_MS);
	}

	private async saveChats(): Promise<void> {
		clearTimeout(this.saveTimer);
		this.saveTimer = undefined;
		const chats = this.store.takeChanges();
		if (chats === undefined) return;
		try {
			await this.options.save({chats});
		} catch {
			// With the next change
			this.store.giveBack();
		}
	}

	/** The first chats have come, unless others come in the meantime. */
	private planSettled(timeout: number): void {
		if (!this.isNew || this.isSettled) return;
		clearTimeout(this.settleTimer);
		this.settleTimer = setTimeout(() => {
			this.settle();
		}, timeout);
	}

	private settle(): void {
		if (!this.isNew || this.isSettled) return;
		this.isSettled = true;
		clearTimeout(this.settleTimer);
		this.options.tell({type: 'settled'});
	}
}
