import {
	toNumber,
	WAMessageStatus as Status,
	WAMessageStubType as Stub,
	type proto,
	type WAMessage,
	type WAMessageKey,
} from 'baileys';
import {getMessagePreviewText} from '../../../chat/thread-utils.js';
import type {
	Message,
	Reaction,
	RepliedToMessage,
	Thread,
} from '../../../chat/types.js';
import {isSafeId, limits, type LiveEvent} from '../protocol.js';
import {
	historyAddress,
	isChatJid,
	isGroupJid,
	isHiddenJid,
	isPhoneJid,
	normalizeJid,
} from './jid.js';
import {
	getContextInfo,
	getDownloadable,
	parseContent,
	type Content,
} from './message-parser.js';
import type {ContactInfo, Merge, People} from './people.js';
import type {Maybe} from './maybe.js';
import {makeRef, toName, splitName, type MessageKey} from './message-key.js';
import {MessageNotes} from './message-notes.js';
import {
	savedChats,
	type Anchor,
	type LastMessage,
	type Missed,
	type SavedChat,
} from './saved-chats.js';
import {emptyViewOnce, protect, unwrap} from './unwrap.js';

export type StoredMessage = {
	raw: WAMessage;
	content: Content;
	readonly id: string;
	readonly fromMe: boolean;
	readonly senderId: string;
	readonly time: number;
	/** In microseconds. The phone can settle ties after an interruption. */
	order: number;
	/** Whether it is something someone wrote, and not that they joined */
	readonly isWritten: boolean;
	/** Whether it was already there when it came here */
	readonly isPast: boolean;
	readonly reactions: Map<string, string>;
	readonly readers: Set<string>;
	readonly expiresAt: number | undefined;
	/** Always, for what is not to read */
	isRead: boolean;
	isEdited: boolean;
	/** View-once media, or a voice that was heard */
	isOpened: boolean;
};

/**
 * What is to read and is known only by how many there are: it comes before all
 * the messages that are known
 */
type Unread = {
	/** How many at most: it can be known that there are, and not which */
	readonly count: number;
	/** Those until then were read, in milliseconds */
	readonly after: number;
};

export type Chat = {
	readonly id: string;
	readonly isGroup: boolean;
	/** How the last message that came called it */
	address: string;
	messages: StoredMessage[];
	last?: LastMessage;
	/** A delivery can replace the saved preview before its body has arrived. */
	restoredSent?: LastMessage;
	/** What is to read and is not in memory, by id */
	missed: Map<string, Missed>;
	unread: Unread;
	isMarkedUnread: boolean;
	mutedUntil: number;
	pinnedAt: number;
	isArchived: boolean;
	timer?: readonly [seconds: number, since: number];
	/** The last one the others have seen */
	seen?: Pick<StoredMessage, 'id' | 'time' | 'order'>;
	/** Whether the phone can give us nothing older on this page */
	isWhole: boolean;
	/** Where the phone got to, also with messages that are not shown */
	reached?: Anchor;
	/** The next delivery can have a gap before it, even in a full chat. */
	wasInterrupted?: boolean;
	/** Check back from the new deliveries to the last one before the break. */
	recheck?: {readonly before: Anchor; readonly through: Anchor | undefined};
	/** Goes up each time the user does something there */
	usedAt: number;
	/** Whether the phone, just linked, has said how many were to read */
	isCounted: boolean;
	/** Only of a group */
	subject?: string;
	members?: Map<string, {isAdmin: boolean}>;
	isAnnouncement: boolean;
	hasLeft: boolean;
	/** The head of a community, which is not a chat */
	isCommunity: boolean;
};

/** What the phone says of a chat, where something is missing if it is as before */
type ChatUpdate = {
	readonly archived?: Maybe<boolean>;
	readonly pinned?: Maybe<number>;
	readonly muteEndTime?: unknown;
	readonly unreadCount?: Maybe<number>;
	readonly ephemeralExpiration?: Maybe<number>;
	readonly ephemeralSettingTimestamp?: unknown;
};

export type GroupInfo = {
	readonly id?: string;
	readonly subject?: string;
	readonly announce?: boolean;
	readonly isCommunity?: boolean;
	readonly ephemeralDuration?: number;
	readonly participants?: ReadonlyArray<
		ContactInfo & {
			readonly id: string;
			readonly admin?: Maybe<string>;
		}
	>;
};

const toLast = ({raw, id, fromMe, time, expiresAt}: StoredMessage) => ({
	id,
	fromMe,
	participant: raw.key.participant ?? undefined,
	time,
	expiresAt,
});

/** The message itself can be let go, also when it was the last one seen. */
const toSeen = ({id, time, order}: StoredMessage) => ({id, time, order});

/** Where a message comes from: only the first two are news */
export type Origin = 'live' | 'queue' | 'history' | 'own';

/** Someone took a message back: whose it was, or who did if it is not known */
type Removal = {readonly fromMe?: boolean; readonly by?: WAMessageKey};

/** Something that was told of a message before it came here */
type Early = {
	readonly key: WAMessageKey;
	readonly update?: Partial<WAMessage>;
	readonly receipt?: proto.IUserReceipt;
};

type Emit = (event: LiveEvent) => void;

const SECOND = 1000;
/** `setTimeout` cannot wait for longer */
const MAX_WAIT_MS = 24 * 60 * 60_000;
const FOREVER = Infinity;
/** In all the chats together: the older ones come again from the phone */
const MAX_MESSAGES = 5000;
/** Not to do it at every message */
const MESSAGES_LEFT = 4000;
/**
 * How many are left in a chat, then only what the list shows. With more chats
 * than that, the phone is asked for the last message of some of them
 */
const LEFT_IN_CHAT = [50, 1, 0];
/** In each chat, to tell who wrote them: beyond that it is known how many */
const MAX_MISSED = 100;
const nothingUnread: Unread = {count: 0, after: 0};

const toMs = (seconds: unknown): number =>
	(toNumber(seconds as number) || 0) * SECOND;

/** Whether the user has heard or opened something that others sent. */
const isPlayed = (
	fromMe: boolean,
	status: Maybe<proto.WebMessageInfo.Status>,
): boolean => !fromMe && status === Status.PLAYED;

const addUnread = (...all: readonly Unread[]): Unread => {
	const some = all.filter(({count}) => count > 0);
	return some.length === 0
		? nothingUnread
		: {
				count: some.reduce((sum, {count}) => sum + count, 0),
				after: Math.min(...some.map(({after}) => after)),
			};
};

/** Those to read, as they are known once they are not in memory */
const getMissed = (messages: readonly StoredMessage[]): Missed[] =>
	messages
		.filter(({isRead}) => !isRead)
		.map(({raw, id, time, order, expiresAt}) => ({
			id,
			participant: raw.key.participant ?? undefined,
			remoteJid: raw.key.remoteJid ?? undefined,
			time,
			order,
			expiresAt,
		}));

/** From the oldest: only the latest ones are kept by id. */
function splitMissed(all: readonly Missed[]): [Missed[], Unread] {
	const sorted = [...all].sort((a, b) => a.order - b.order);
	const [oldest] = sorted;
	const count = Math.max(sorted.length - MAX_MISSED, 0);
	return [
		sorted.slice(count),
		oldest && count > 0 ? {count, after: oldest.time - 1} : nothingUnread,
	];
}

/** The id of a message has that of its chat before: together they have to fit */
export const isShortId = (id: string): boolean =>
	isSafeId(id) && id.length < limits.id / 2;

/** Keep the earlier target across another interruption or a manual check. */
export function startCheck(chat: Chat, before: Anchor, through?: Anchor): void {
	const prior = chat.recheck;
	if (
		prior &&
		(!prior.through || (through && prior.through.time <= through.time))
	) {
		through = prior.through;
	}

	chat.recheck = {before, through};
}

/**
 * The chats, only in memory: nothing else in the app knows what WhatsApp says
 * of them. Everything that comes ends up here, and from here goes to the screen.
 */
export class ChatStore {
	private readonly people: People;
	private readonly emit: Emit;
	private readonly onDirty: (isUrgent: boolean) => void;
	private readonly chats = new Map<string, Chat>();
	/** The screen can still have a draft or a search result without a chat. */
	private readonly reserved = new Set<string>();
	/** A live alert can appear before the screen loads a row for the chat. */
	private readonly listed = new Set<string>();
	/** Last description sent in a list or with a message. */
	private readonly told = new WeakMap<Chat, string>();
	private readonly namesToRefresh = new Set<string>();
	private readonly shownAuthors = new WeakMap<
		StoredMessage,
		{author: string; name: string; quoted?: string; quotedName?: string}
	>();

	private unarchives = false;
	/** Goes up for what comes now, and down for what comes from the past */
	private newest = 0;
	private oldest = 0;
	private uses = 0;
	/** What was opened stays so, also if it comes again: by id, it is of others */
	private readonly opened: MessageNotes<true>;
	/** When the only copy that said so is no longer here. */
	private readonly viewOnce: MessageNotes<string>;
	/** What was taken back does not come again: by id */
	private readonly removed: MessageNotes<Removal>;
	/** What to do with a message once it comes: by name */
	private readonly early: MessageNotes<Early>;
	private expiry: NodeJS.Timeout | undefined;
	private isDirty = false;

	/**
	 * @param onDirty - there is something to keep on the disk: at once, if it is
	 * who a chat is with
	 */
	constructor(
		people: People,
		emit: Emit,
		onDirty: (isUrgent: boolean) => void,
	) {
		this.people = people;
		this.emit = emit;
		this.onDirty = onDirty;
		const findId = (chatId: string) => this.people.findId(chatId) ?? chatId;
		this.opened = new MessageNotes(findId);
		this.viewOnce = new MessageNotes(findId);
		this.removed = new MessageNotes(findId);
		this.early = new MessageNotes(findId);
	}

	// What is kept on the disk

	public restore(text: string): void {
		for (const saved of savedChats.parse(JSON.parse(text || '[]'))) {
			const {formerIds, jids, formerPhone, ...chatOnly} = saved;
			const {id, isMarkedUnread = false, ...others} = chatOnly;
			const {unread, missed = [], ...rest} = others;
			const [count, after] = unread ?? [0, 0];
			if (!isGroupJid(id)) {
				this.people.restore({id, formerIds, jids, formerPhone});
				if (!rest.last) this.reserved.add(id);
			}

			const chat: Chat = {
				...this.makeChat(id),
				wasInterrupted: true,
				...rest,
				restoredSent:
					rest.last?.fromMe && !rest.last.isGone ? rest.last : undefined,
				unread: {count, after},
				isMarkedUnread,
			};
			// From the latest: what comes from now on is after them
			for (const one of missed.toReversed()) {
				const {remoteJid = chat.address, time} = one;
				const order = this.getOrder(time, true);
				chat.missed.set(one.id, {...one, remoteJid, order});
			}

			this.chats.set(id, chat);
			// While the app was closed
			this.dropExpired(chat);
		}

		this.planExpiry();
	}

	/** @returns what to keep, if it is not as the last time */
	public takeChanges(): string | undefined {
		if (!this.isDirty) return undefined;
		this.isDirty = false;
		const saved: SavedChat[] = [];
		const chats = [...this.chats.values()];
		for (const id of this.reserved) {
			// A chat deleted on the phone keeps only who it was with
			if (!this.chats.has(id)) chats.push(this.makeChat(id));
		}

		for (const chat of chats) {
			const {id, address, last, timer} = chat;
			// Of those never written to, only the ones the screen can have
			if (!last && chat.usedAt === 0 && !this.reserved.has(id)) continue;
			const [missed, before] = splitMissed([
				...chat.missed.values(),
				...getMissed(chat.messages),
			]);
			const {count, after} = addUnread(chat.unread, before);
			const {formerIds, jids, formerPhone} = this.people.getKnown(id);
			saved.push({
				id,
				formerIds: formerIds && [...formerIds],
				jids: [...jids],
				formerPhone,
				address,
				last,
				missed:
					missed.length > 0
						? missed.map(({order, remoteJid, ...one}) => ({
								...one,
								remoteJid: remoteJid === address ? undefined : remoteJid,
							}))
						: undefined,
				unread: count > 0 ? [count, after] : undefined,
				isMarkedUnread: chat.isMarkedUnread || undefined,
				timer: timer && [...timer],
			});
		}

		return JSON.stringify(saved);
	}

	/** What was taken could not be kept: it goes with the next change. */
	public giveBack(): void {
		this.isDirty = true;
	}

	// The chats

	/** The latest ones first, after those the user keeps above. */
	public list(folder: string): Chat[] {
		const isArchive = folder === 'archived';
		return [...this.chats.values()]
			.filter(
				chat =>
					chat.last && !chat.isCommunity && this.isArchived(chat) === isArchive,
			)
			.sort((a, b) => b.pinnedAt - a.pinnedAt || b.last!.time - a.last!.time);
	}

	/** @param chatId - any that was given to the screen */
	public lookUp(chatId: string): Chat | undefined {
		return this.chats.get(this.people.findId(chatId) ?? chatId);
	}

	/** The chat that WhatsApp calls this way today: it can be of someone else. */
	public findByJid(jid: Maybe<string>): Chat | undefined {
		return this.chats.get(this.people.getId(jid));
	}

	/**
	 * The chat with someone, also if nothing was ever written there.
	 *
	 * @returns nothing when it is not clear who that is
	 */
	public openPerson(personId: string): Chat | undefined {
		const id = this.people.recognize(personId);
		return id && isChatJid(id) ? this.getChatOf(id) : undefined;
	}

	/**
	 * Who to write to: the person, and not who took over their number. Nothing
	 * else decides it.
	 *
	 * @returns nothing when it is not clear who that is
	 */
	public getRecipient(chat: Chat): string | undefined {
		return chat.isGroup ? chat.id : this.people.getJids(chat.id)[0];
	}

	/** How the phone calls a chat, as far as it is known. */
	public getAddress(chat: Chat): string {
		if (chat.isGroup) return chat.id;
		const jids = this.people.getJids(chat.id);
		const isKnown = jids.length === 0 || jids.includes(chat.address);
		return isKnown ? chat.address : jids[0]!;
	}

	public getHistoryAlias(chat: Chat): string | undefined {
		return this.people.getHistoryAlias(chat.id, this.getAddress(chat));
	}

	/** Whether an old message can be of a chat, also if its number passed. */
	public canBeOf(chat: Chat, jid: Maybe<string>): boolean {
		return chat.isGroup
			? chat.id === normalizeJid(jid)
			: this.people.wasCalled(chat.id, jid);
	}

	/** Whether a message that came from there can be answered there. */
	public isStillOf(chat: Chat, jid: Maybe<string>): boolean {
		const known = normalizeJid(jid);
		const isPerson = isPhoneJid(known) || isHiddenJid(known);
		return !isPerson || this.people.getJids(chat.id).includes(known);
	}

	public findMessage(
		chat: Chat,
		{id, fromMe}: MessageKey,
	): StoredMessage | undefined {
		// For every message that comes, among thousands: only what it takes
		const isMine = fromMe === true;
		return chat.messages.find(
			message => message.id === id && message.fromMe === isMine,
		);
	}

	/** A recovered message can come after one we already had in that second. */
	public placeBefore(chat: Chat, earlier: Anchor, later: Anchor): void {
		const first = this.findMessage(chat, earlier);
		const second = this.findMessage(chat, later);
		if (
			!first ||
			!second ||
			first.order <= second.order ||
			first.time !== earlier.time ||
			second.time !== earlier.time ||
			this.isLast(chat, first)
		)
			return;

		// Reuse the same microsecond slots. Messages outside this range
		// keep their places.
		const {messages} = chat;
		const start = messages.indexOf(second);
		const end = messages.indexOf(first);
		const orders = messages.slice(start, end + 1).map(message => message.order);
		messages.splice(end, 1);
		messages.splice(start, 0, first);
		for (const [index, order] of orders.entries()) {
			const stored = messages[start + index]!;
			stored.order = order;
			if (stored.fromMe && chat.seen?.id === stored.id)
				chat.seen = toSeen(stored);
		}
	}

	/** @param name - as `toName` calls it */
	public findNamed(chat: Chat, name: string): StoredMessage | undefined {
		return chat.messages.find(message => toName(message) === name);
	}

	/**
	 * How the screen calls a message. For WhatsApp the id is unique only in its
	 * chat, and who writes chooses it: it could be the one of another chat.
	 */
	public toShownId(chat: Chat, key: MessageKey): string {
		return `${chat.id}${toName(key)}`;
	}

	/** @param shownId - as the screen calls it: of another chat it finds nothing */
	public findShown(chat: Chat, shownId: string): StoredMessage | undefined {
		const [chatId, name] = splitName(shownId);
		// It can have been given before it was known who the chat is with
		const isHere = this.lookUp(chatId) === chat;
		return isHere ? this.findNamed(chat, name) : undefined;
	}

	public search(query: string): Chat[] {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		if (words.length === 0) return [];
		return [...this.list('chats'), ...this.list('archived')].filter(chat => {
			const title = this.getTitle(chat).toLowerCase();
			return words.every(word => title.includes(word));
		});
	}

	public toThread(chat: Chat): Thread {
		if (!chat.last && !chat.isGroup && !this.reserved.has(chat.id)) {
			this.reserved.add(chat.id);
			this.markDirty(true);
		}

		this.listed.add(chat.id);
		return this.describeForScreen(chat);
	}

	public toMessage(chat: Chat, stored: StoredMessage): Message {
		const message = this.renderMessage(chat, stored);
		this.shownAuthors.set(stored, {
			author: message.userId,
			name: message.username,
			quoted: message.repliedTo?.userId,
			quotedName: message.repliedTo?.username,
		});
		return message;
	}

	// What comes from WhatsApp

	/**
	 * @param known - the chat they are of, when it is not to be found out: the
	 * number they came with can be of someone else in the meantime
	 * @returns the chats where something was added
	 */
	public addMessages(
		messages: readonly WAMessage[],
		origin: Origin,
		known?: Chat,
	): Set<string> {
		const changed = new Set<string>();
		// The one that took its place, or a new one if it was deleted
		const chat =
			known && this.getChatOf(this.people.findId(known.id) ?? known.id);
		for (const raw of messages) {
			const changedChat = this.addMessage(raw, origin, chat);
			if (changedChat) changed.add(changedChat.id);
		}

		this.letGo(origin);
		this.planExpiry();
		return changed;
	}

	/** A page from before the interruption cannot vouch for later deliveries. */
	public interrupt(): void {
		for (const chat of this.chats.values()) chat.wasInterrupted = true;
	}

	/** The user is looking at this chat, or doing something there. */
	public noteUse(chat: Chat): void {
		const isNew = !chat.last && chat.usedAt === 0;
		chat.usedAt = ++this.uses;
		if (isNew) this.markDirty(true);
	}

	/**
	 * What the phone knows of a chat, when this computer is linked: its messages
	 * are already here.
	 */
	public addHistoryOf(conversation: proto.IConversation): void {
		const jid = normalizeJid(conversation.id);
		if (!isChatJid(jid)) return;

		const {unreadCount, markedAsUnread, name, displayName} = conversation;
		const other = conversation.lidJid ?? conversation.accountLid;
		this.people.link(other ?? jid, conversation.pnJid ?? jid);
		const chat = this.getChatOf(this.getId(jid, other, 'history'));
		if (chat.isGroup) chat.subject ??= name ?? displayName ?? undefined;
		this.applyUpdate(chat, conversation);

		// It comes in pieces, and something can have been read in the meantime
		if (chat.isCounted) return;
		chat.isCounted = true;
		chat.isMarkedUnread = markedAsUnread === true;
		// Those to read are the last ones, but they may not all be here
		const past = chat.messages
			.filter(stored => stored.isPast && this.isToRead(stored))
			.reverse();
		const count = unreadCount ?? 0;
		for (const [index, stored] of past.entries())
			stored.isRead = index >= count;
		chat.unread = {count: Math.max(count - past.length, 0), after: 0};
		this.change(chat);
	}

	/** Something changed about a message: its text, or who has read it. */
	public updateMessage(
		key: WAMessageKey,
		update: Partial<WAMessage>,
		chat = this.findChatOf(key),
	): void {
		if (!chat) return;
		const isRemoval =
			update.message === null || update.messageStubType === Stub.REVOKE;
		const stored = this.findMessage(chat, key);
		if (isRemoval) {
			this.takeBack(chat, key);
			return;
		}

		if (key.isViewOnce === true || unwrap({key, ...update}).isViewOnce) {
			const sender = this.getSender(chat, key);
			if (!stored) this.viewOnce.add(chat.id, toName(key), sender, sender);
			else if (
				this.people.isSame(stored.senderId, sender) &&
				!unwrap(stored.raw).isViewOnce
			) {
				this.protect(chat, stored);
				this.tellChange(chat, stored);
			}
		}

		if (stored) this.update(chat, stored, {key, update});
		else this.updateMissing(chat, key, update);
	}

	/** Someone, in a group, has read a message; or the user has, elsewhere. */
	public addReader(key: WAMessageKey, receipt: proto.IUserReceipt): void {
		const chat = this.findChatOf(key);
		if (!chat || !toNumber(receipt.readTimestamp)) return;
		const stored = this.findMessage(chat, key);
		if (this.people.isMe(receipt.userJid)) {
			if (stored) this.setReadElsewhere(chat, stored);
			else this.updateMissing(chat, key, {status: Status.READ});
		} else if (stored) {
			this.noteReader(chat, stored, receipt);
		} else if (key.fromMe) {
			const from = `reader ${receipt.userJid}`;
			this.early.add(chat.id, toName(key), {key, receipt}, from);
		}
	}

	public react(key: WAMessageKey, {text, key: from}: proto.IReaction): void {
		const chat = this.findChatOf(key);
		const stored = chat && this.findQuoted(chat, key);
		if (!chat || !stored || !from) return;

		const senderId = this.getSender(chat, from);
		const emoji = (text ?? '').slice(0, limits.emoji);
		const before = stored.reactions.get(senderId);
		if (emoji === (before ?? '')) return;

		if (emoji) stored.reactions.set(senderId, emoji);
		else stored.reactions.delete(senderId);
		// The screen can only add one: any other change is of the whole message
		if (before === undefined) {
			this.emit({
				type: 'live',
				name: 'reaction',
				value: {
					threadId: chat.id,
					messageId: this.toShownId(chat, stored),
					senderId,
					emoji,
				},
			});
		} else {
			this.tellChange(chat, stored);
		}
	}

	/** The user deleted some messages on the phone, only for themselves. */
	public forget(keys: readonly WAMessageKey[]): void {
		for (const key of keys) {
			const chat = this.findChatOf(key);
			const stored = chat && this.findMessage(chat, key);
			if (chat && stored) this.remove(chat, [stored]);
			else if (chat) this.loseMissing(chat, key);
		}
	}

	/** The user emptied a chat on the phone. */
	public empty(chat: Chat): void {
		chat.recheck = undefined;
		chat.restoredSent = undefined;
		chat.wasInterrupted = false;
		for (const {id} of chat.missed.values()) {
			this.noteRemoved(chat, {id, fromMe: false});
		}

		chat.missed.clear();
		chat.unread = nothingUnread;
		this.remove(chat, chat.messages);
		this.loseLast(chat);
	}

	/** What the phone changed of a chat: pinned, muted, archived or read. */
	public updateChat(update: ChatUpdate & {readonly id?: Maybe<string>}): void {
		const jid = normalizeJid(update.id);
		if (isChatJid(jid)) this.applyUpdate(this.getChat(jid), update);
	}

	/** The phone says that a chat was read until now. */
	public readAll(jid: string): void {
		const chat = this.findByJid(jid);
		if (chat) this.setReadElsewhere(chat);
	}

	public setUnarchives(value: boolean): void {
		this.unarchives = value;
	}

	public removeChat(chat: Chat): void {
		// The phone can still be sending what it was asked for before
		for (const {id} of chat.missed.values()) {
			this.noteRemoved(chat, {id, fromMe: false});
		}

		for (const stored of chat.messages) this.noteRemoved(chat, stored);
		if (chat.last) this.noteRemoved(chat, chat.last);
		this.chats.delete(chat.id);
		if (!chat.isGroup) this.reserved.add(chat.id);
		this.markDirty();
		if (this.listed.delete(chat.id)) {
			this.emit({type: 'live', name: 'incomplete', value: chat.id});
		}
	}

	/** @param isAll - whether the user is in no other group */
	public updateGroups(groups: readonly GroupInfo[], isAll = false): void {
		const known = new Set<string>();
		for (const group of groups) {
			const jid = normalizeJid(group.id);
			if (!isGroupJid(jid)) continue;
			known.add(jid);
			const chat = this.getChat(jid);
			chat.subject = group.subject ?? chat.subject;
			chat.isAnnouncement = group.announce ?? chat.isAnnouncement;
			chat.isCommunity = group.isCommunity ?? chat.isCommunity;
			if (group.ephemeralDuration !== undefined) {
				chat.timer = group.ephemeralDuration
					? [group.ephemeralDuration, chat.timer?.[1] ?? 0]
					: undefined;
			}

			if (group.participants) {
				chat.members = new Map();
				for (const participant of group.participants) {
					const {id, lid, admin} = participant;
					this.people.learn(participant);
					const memberId = this.getId(id, lid);
					if (isSafeId(memberId))
						chat.members.set(memberId, {isAdmin: Boolean(admin)});
				}

				chat.hasLeft = false;
			}

			this.change(chat, true, group.participants !== undefined);
		}

		if (!isAll) return;
		for (const chat of this.chats.values()) {
			if (!chat.isGroup || known.has(chat.id)) continue;
			chat.hasLeft = true;
			this.change(chat);
		}
	}

	public updateMembers(
		groupId: string,
		members: ReadonlyArray<ContactInfo & {readonly id: string}>,
		action: string,
	): void {
		const chat = this.chats.get(normalizeJid(groupId));
		if (!chat) return;
		chat.members ??= new Map();
		for (const member of members) {
			this.people.learn(member);
			const id = this.getId(member.id, member.lid);
			if (!isSafeId(id)) continue;
			const isMe = this.people.isMe(member.id);
			if (action === 'remove') {
				chat.members.delete(id);
				if (isMe) chat.hasLeft = true;
			} else {
				const isAdmin =
					action === 'promote' ||
					(action !== 'demote' && chat.members.get(id)?.isAdmin === true);
				chat.members.set(id, {isAdmin});
				if (isMe) chat.hasLeft = false;
			}
		}

		this.change(chat, true, true);
	}

	/** Something of these chats, or a name, may not be as it was told. */
	public tell(ids: Iterable<string>): void {
		for (const id of ids) {
			const chat = this.chats.get(id);
			if (chat) this.change(chat, false);
		}
	}

	/** How to reach someone changed: it is kept with their chat. */
	public noteReach(personId: string): void {
		if (this.chats.has(personId) || this.reserved.has(personId)) {
			this.markDirty(true);
		}
	}

	/** A contact, a profile or the link between two ids may arrive after the
	 * messages. Refresh the labels already shown, once per batch of contacts. */
	public refreshName(personId: string): void {
		if (this.namesToRefresh.size === 0)
			queueMicrotask(() => {
				const changed = new Set(this.namesToRefresh);
				this.namesToRefresh.clear();
				const matches = (id: string, before?: string) => {
					const current = this.people.findId(id) ?? id;
					return (
						changed.has(current) &&
						(current !== id || this.getName(current) !== before)
					);
				};

				for (const chat of this.chats.values()) {
					if (!chat.isGroup && changed.has(chat.id)) this.change(chat, false);
					if (chat.members && [...chat.members.keys()].some(id => matches(id)))
						this.change(chat, false, true);
					for (const stored of chat.messages) {
						const seen = this.shownAuthors.get(stored);
						if (
							seen &&
							(matches(seen.author, seen.name) ||
								(seen.quoted && matches(seen.quoted, seen.quotedName)))
						) {
							this.tellChange(chat, stored);
						}
					}
				}
			});
		this.namesToRefresh.add(personId);
	}

	/** Two chats turned out to be with the same person. */
	public merge({kept, dropped}: Merge): void {
		if (this.reserved.delete(dropped)) this.reserved.add(kept);
		const other = this.chats.get(dropped);
		if (!other) return;

		this.chats.delete(dropped);
		this.markDirty(true);
		const chat = this.chats.get(kept);
		if (!chat) {
			// Nothing was there: it only takes the other name
			this.chats.set(kept, {...other, id: kept});
			if (this.listed.delete(dropped)) {
				this.emit({type: 'live', name: 'incomplete', value: kept});
			}

			return;
		}

		const messages = new Map(
			chat.messages.map(stored => [toName(stored), stored]),
		);
		for (const stored of other.messages) {
			const name = toName(stored);
			const known = messages.get(name);
			messages.set(name, known ? this.join(chat, known, stored) : stored);
		}

		chat.messages = [...messages.values()]
			// Taken back from only one of the two
			.filter(stored => !this.wasRemoved(chat, stored))
			.sort((a, b) => a.order - b.order);
		for (const {id, fromMe, isOpened} of chat.messages) {
			if (fromMe) continue;
			if (isOpened || this.wasOpened(chat, id)) this.setOpened(chat, id);
		}

		if (other.last && other.last.time > (chat.last?.time ?? 0)) {
			chat.last = other.last;
			chat.address = other.address;
		}

		chat.restoredSent ??= other.restoredSent;
		chat.missed = new Map(
			[...chat.missed, ...other.missed].filter(([id, {participant}]) => {
				const key = {id, fromMe: false};
				const senderId = this.getSender(chat, {participant}, 'history');
				return (
					!messages.has(toName(key)) &&
					!this.wasRemoved(chat, {...key, senderId})
				);
			}),
		);
		chat.unread = addUnread(chat.unread, other.unread);
		chat.isMarkedUnread ||= other.isMarkedUnread;
		chat.timer ??= other.timer;
		if ((other.seen?.order ?? 0) > (chat.seen?.order ?? 0)) {
			chat.seen = other.seen;
		}

		const {last} = chat;
		if (last && !this.findMessage(chat, last)) {
			const senderId = this.getSender(chat, last, 'history');
			if (this.wasRemoved(chat, {...last, senderId})) this.loseLast(chat);
		}

		// Each had only a part of what is before
		chat.isWhole = false;
		chat.reached = undefined;
		if (other.wasInterrupted) chat.wasInterrupted = true;
		if (other.recheck && chat.last) {
			startCheck(chat, chat.last, other.recheck.through);
		}

		chat.usedAt = Math.max(chat.usedAt, other.usedAt);
		chat.pinnedAt = Math.max(chat.pinnedAt, other.pinnedAt);
		chat.mutedUntil = Math.max(chat.mutedUntil, other.mutedUntil);
		chat.isArchived &&= other.isArchived;
		this.listed.delete(dropped);
		this.emit({type: 'live', name: 'incomplete', value: kept});
	}

	// What the user does

	/** Those that were not read yet until one of them, as WhatsApp calls them. */
	public getUnread(
		chat: Chat,
		until: StoredMessage,
		onlyHistory: boolean,
	): WAMessageKey[] {
		const missed = [...chat.missed.values()]
			.filter(({order}) => !onlyHistory && order <= until.order)
			.sort((a, b) => a.order - b.order)
			.map(({id, remoteJid, participant}) => ({
				id,
				remoteJid,
				participant,
				fromMe: false,
			}));
		const here = chat.messages.filter(
			({isRead, order, isPast}) =>
				!isRead && order <= until.order && (!onlyHistory || isPast),
		);
		return [...missed, ...here.map(({raw}) => raw.key)];
	}

	/** @param until - the last one that was seen, or none for all of them */
	public setRead(
		chat: Chat,
		until?: Pick<StoredMessage, 'order'>,
		told?: ReadonlySet<string>,
	): void {
		if (!this.isUnread(chat)) return;
		const isBefore = ({id, order}: Pick<StoredMessage, 'id' | 'order'>) =>
			told ? told.has(id) : !until || order <= until.order;
		for (const stored of chat.messages) {
			if (isBefore(stored)) stored.isRead = true;
		}

		for (const missed of chat.missed.values()) {
			if (isBefore(missed)) chat.missed.delete(missed.id);
		}

		chat.unread = nothingUnread;
		this.change(chat);
	}

	/** The phone has nothing older than what was asked for. */
	public setWhole(chat: Chat): void {
		chat.isWhole = true;
		if (this.isMissing(chat)) return;
		if (chat.unread.count === 0 && chat.missed.size === 0) return;
		// The answer says nothing about a hole between two known messages.
		const first = chat.messages[0]?.time ?? Infinity;
		for (const [id, missed] of chat.missed) {
			if (missed.time < first) chat.missed.delete(id);
		}

		chat.unread = nothingUnread;
		this.change(chat);
	}

	/** A reply can point at a missing original. Its text and author are
	 * supplied by the other person, so only the phone can confirm the send. */
	public missingOwnReply(
		chat: Chat,
		stored: StoredMessage,
	): string | undefined {
		if (stored.fromMe || chat.isGroup || !stored.isWritten) return undefined;
		const context = getContextInfo(stored.raw);
		const id = context?.stanzaId;
		if (
			!id ||
			!isShortId(id) ||
			!context.quotedMessage ||
			!this.people.isMe(context.participant) ||
			(context.remoteJid &&
				(!this.canBeOf(chat, context.remoteJid) ||
					!this.isStillOf(chat, context.remoteJid)))
		)
			return undefined;

		const key = {id, fromMe: true};
		if (
			this.findMessage(chat, key) !== undefined ||
			this.wasRemoved(chat, {...key, senderId: this.people.getOwnId()})
		)
			return undefined;
		return id;
	}

	/** Whether the last message is still to be asked for. */
	public isMissing(chat: Chat): boolean {
		const {last} = chat;
		return Boolean(last && !last.isGone && !this.findMessage(chat, last));
	}

	public setMarkedUnread(chat: Chat, isMarked: boolean): void {
		chat.isMarkedUnread = isMarked;
		this.change(chat);
	}

	/**
	 * A voice was heard, or view-once media opened: that does not open again.
	 *
	 * @param id - of something that others sent
	 */
	public setOpened(chat: Chat, id: string): void {
		this.opened.add(chat.id, id, true);
		const stored = this.findMessage(chat, {id});
		if (stored) this.closeOpened(chat, stored);
	}

	public wasOpened(chat: Chat, id: string): boolean {
		return this.opened.get(chat.id, id).length > 0;
	}

	public close(): void {
		clearTimeout(this.expiry);
	}

	/** Forgets the oldest messages, first of the chats used the longest ago. */
	private letGo(origin: Origin): void {
		const chats = [...this.chats.values()];
		let count = chats.reduce((sum, {messages}) => sum + messages.length, 0);
		if (count <= MAX_MESSAGES) return;

		chats.sort(
			(a, b) =>
				a.usedAt - b.usedAt || (a.last?.time ?? 0) - (b.last?.time ?? 0),
		);
		// Going back in a chat would never end, if what comes went away at once
		const isGoingBack = origin === 'history' && this.uses > 0;
		if (isGoingBack) chats.pop();
		for (const left of LEFT_IN_CHAT) {
			for (const chat of chats) {
				if (count <= MESSAGES_LEFT) return;
				count -= this.shorten(chat, left);
			}
		}
	}

	/** @returns how many messages are no longer in memory */
	private shorten(chat: Chat, left: number): number {
		const count = Math.max(chat.messages.length - left, 0);
		if (count === 0) return 0;
		const dropped = chat.messages.slice(0, count);
		for (const stored of dropped) {
			if (unwrap(stored.raw).isViewOnce) {
				this.viewOnce.add(chat.id, toName(stored), stored.senderId);
			}
		}

		chat.messages = chat.messages.slice(count);
		const [missed, before] = splitMissed([
			...chat.missed.values(),
			...getMissed(dropped),
		]);
		chat.missed = new Map(missed.map(one => [one.id, one]));
		chat.unread = addUnread(chat.unread, before);
		// The phone has them, and is asked again
		chat.isWhole = false;
		chat.reached = undefined;
		return count;
	}

	private isArchived(chat: Chat): boolean {
		// With this setting of the phone, whoever writes brings the chat back
		return chat.isArchived && !(this.unarchives && this.isUnread(chat));
	}

	private isUnread({messages, missed, unread}: Chat): boolean {
		return (
			unread.count > 0 ||
			missed.size > 0 ||
			messages.some(({isRead}) => !isRead)
		);
	}

	private isToRead({
		fromMe,
		isWritten,
	}: Pick<StoredMessage, 'fromMe' | 'isWritten'>): boolean {
		return !fromMe && isWritten;
	}

	/** On the phone, or on another computer. */
	private setReadElsewhere(
		chat: Chat,
		until?: Pick<StoredMessage, 'order'>,
	): void {
		this.setRead(chat, until);
		if (this.isUnread(chat) || !chat.isMarkedUnread) return;
		chat.isMarkedUnread = false;
		this.change(chat);
	}

	private update(
		chat: Chat,
		stored: StoredMessage,
		{key, update = {}}: Early,
	): void {
		const edited = update.message?.editedMessage?.message;
		if (edited) {
			if (this.isAuthor(chat, stored, key)) this.edit(chat, stored, edited);
		} else if (update.message && !stored.raw.message) {
			this.replace(chat, stored, {...stored.raw, ...update});
		}

		const status = update.status ?? 0;
		if (status < Status.READ) return;
		if (isPlayed(stored.fromMe, status) && !stored.isOpened) {
			// On the phone: here it is no longer to open, or to listen to
			this.setOpened(chat, stored.id);
			this.tellChange(chat, stored);
		}

		if (stored.fromMe) this.setSeen(chat, stored);
		else this.setReadElsewhere(chat, stored);
	}

	/**
	 * Something is told of a message that is not here: if it is to read, or the
	 * last one, it is known. The rest waits for it to come.
	 */
	private updateMissing(
		chat: Chat,
		key: WAMessageKey,
		update: Partial<WAMessage>,
	): void {
		const id = key.id ?? '';
		const fromMe = key.fromMe === true;
		const status = update.status ?? 0;
		const isRead = status >= Status.READ;
		if (isPlayed(fromMe, status)) this.setOpened(chat, id);
		if (isRead && !fromMe) {
			const missed = chat.missed.get(id);
			if (missed ?? this.isLast(chat, key)) this.setReadElsewhere(chat, missed);
		}

		const isEdit = Boolean(update.message?.editedMessage?.message);
		if (isEdit || (isRead && fromMe)) {
			const from = `${isEdit ? 'text' : 'seen'} ${this.getSender(chat, key)}`;
			this.early.add(chat.id, toName(key), {key, update}, from);
		}

		// It can be on the screen, from before this process started
		if (isEdit) this.emit({type: 'live', name: 'incomplete', value: chat.id});
	}

	/** Does what was told of a message before it came. */
	private catchUp(chatId: string, key: MessageKey): void {
		const chat = this.lookUp(chatId);
		const stored = chat && this.findMessage(chat, key);
		if (!stored) return;
		const early = this.early.get(chatId, toName(key));
		this.early.delete(chatId, toName(key));
		for (const one of early) {
			if (one.receipt) this.noteReader(chat, stored, one.receipt);
			else this.update(chat, stored, one);
		}
	}

	private noteReader(
		chat: Chat,
		stored: StoredMessage,
		{userJid}: proto.IUserReceipt,
	): void {
		if (!chat.isGroup || !stored.fromMe) return;
		stored.readers.add(this.people.getId(userJid));
		// As on the phone: only once all of them have
		const others = [...(chat.members?.keys() ?? [])].filter(
			member => !this.people.isMe(member),
		);
		const isSeen =
			others.length > 0 && others.every(id => stored.readers.has(id));
		if (isSeen) this.setSeen(chat, stored);
	}

	/**
	 * Someone takes a message back.
	 *
	 * @param by - it has the id of the message, but it says who takes it back and
	 * not who wrote it: who runs a group can do it for the others
	 */
	private takeBack(chat: Chat, by: WAMessageKey): void {
		const id = by.id ?? '';
		const isMine = by.fromMe === true;
		const here = [isMine, !isMine]
			.map(fromMe => this.findMessage(chat, {id, fromMe}))
			.filter(stored => stored !== undefined);
		const stored = here.find(one => this.canRemove(chat, one, by));
		if (stored) {
			this.remove(chat, [stored]);
			return;
		}

		// Whose it was is known if it comes
		const from = `by ${this.getSender(chat, by)}`;
		this.removed.add(chat.id, id, {by}, from);
		const missed = chat.missed.get(id);
		const last = chat.last?.id === id ? chat.last : undefined;
		const sent = chat.restoredSent?.id === id ? chat.restoredSent : undefined;
		const known = missed ? {...missed, fromMe: false} : (last ?? sent);
		if (known) {
			const senderId = this.getSender(chat, known);
			if (this.canRemove(chat, {senderId}, by)) this.loseMissing(chat, known);
		}

		// It can be on the screen, from before this process started
		if (here.length === 0) {
			this.emit({type: 'live', name: 'incomplete', value: chat.id});
		}
	}

	private noteRemoved(chat: Chat, {id, fromMe}: MessageKey): void {
		const isMine = fromMe === true;
		if (isMine && chat.restoredSent?.id === id) chat.restoredSent = undefined;
		this.removed.add(chat.id, id ?? '', {fromMe: isMine}, toName({fromMe}));
	}

	private wasRemoved(
		chat: Chat,
		{id, fromMe, senderId}: Pick<StoredMessage, 'id' | 'fromMe' | 'senderId'>,
	): boolean {
		return this.removed
			.get(chat.id, id)
			.some(({by, fromMe: isMine}) =>
				by ? this.canRemove(chat, {senderId}, by) : isMine === fromMe,
			);
	}

	private isLast({last}: Chat, {id, fromMe}: MessageKey): boolean {
		return last?.id === id && last?.fromMe === (fromMe === true);
	}

	/** A message that is not here is gone. */
	private loseMissing(chat: Chat, key: MessageKey): void {
		this.noteRemoved(chat, key);
		const wasToRead = !key.fromMe && chat.missed.delete(key.id ?? '');
		if (this.isLast(chat, key)) this.loseLast(chat);
		else if (wasToRead) this.change(chat);
	}

	/** The last message is gone, and it never came here. */
	private loseLast(chat: Chat): void {
		const {last} = chat;
		if (!last || last.isGone) return;
		this.noteRemoved(chat, last);
		chat.last = {...last, isGone: true};
		if (!last.fromMe) chat.missed.delete(last.id);
		this.change(chat);
	}

	/** Some disappear on their own, also those that are not here. */
	private dropExpired(chat: Chat): void {
		const now = Date.now();
		const isOver = ({expiresAt = Infinity}: {readonly expiresAt?: number}) =>
			expiresAt <= now;
		const expired = chat.messages.filter(stored => isOver(stored));
		if (expired.length > 0) this.remove(chat, expired);
		for (const missed of chat.missed.values()) {
			if (isOver(missed)) this.loseMissing(chat, {...missed, fromMe: false});
		}

		if (chat.last && isOver(chat.last)) this.loseLast(chat);
	}

	private applyUpdate(chat: Chat, update: ChatUpdate): void {
		const wasArchived = this.isArchived(chat);
		if (typeof update.archived === 'boolean') chat.isArchived = update.archived;
		if ('pinned' in update) chat.pinnedAt = update.pinned ?? 0;
		if ('muteEndTime' in update) {
			const end = toNumber(update.muteEndTime as number) || 0;
			chat.mutedUntil = end < 0 ? FOREVER : end;
		}

		// Put among those to read by hand
		if (update.unreadCount === -1) chat.isMarkedUnread = true;
		if (update.ephemeralExpiration !== undefined) {
			const since = toNumber(update.ephemeralSettingTimestamp as number) || 0;
			chat.timer = update.ephemeralExpiration
				? [update.ephemeralExpiration, since]
				: undefined;
		}

		this.change(chat);
		// It is in another list now
		if (this.listed.has(chat.id) && wasArchived !== this.isArchived(chat)) {
			this.emit({type: 'live', name: 'incomplete', value: chat.id});
		}
	}

	private closeOpened(chat: Chat, stored: StoredMessage): void {
		stored.isOpened = true;
		if (!unwrap(stored.raw).isViewOnce) return;
		// Not even by mistake: here there is no longer a way to get it
		const message = emptyViewOnce(unwrap(stored.raw).content);
		stored.raw = {...stored.raw, message};
		stored.content = this.parse(chat, stored.raw, stored.content);
	}

	/** The same message came twice: what was done with one is of both. */
	private join(
		chat: Chat,
		first: StoredMessage,
		second: StoredMessage,
	): StoredMessage {
		const [kept, other] = first.raw.message ? [first, second] : [second, first];
		const isOnce = unwrap(other.raw).isViewOnce;
		if (isOnce && !unwrap(kept.raw).isViewOnce) this.protect(chat, kept);
		kept.isOpened ||= other.isOpened;
		kept.isRead ||= other.isRead;
		for (const [id, emoji] of other.reactions) kept.reactions.set(id, emoji);
		for (const reader of other.readers) kept.readers.add(reader);
		return kept;
	}

	/** It turned out later that it is to view once. */
	private protect(chat: Chat, stored: StoredMessage): void {
		stored.raw = protect(stored.raw);
		stored.content = this.parse(chat, stored.raw, stored.content);
		if (stored.isOpened) this.closeOpened(chat, stored);
	}

	private markDirty(isUrgent = false): void {
		this.isDirty = true;
		this.onDirty(isUrgent);
	}

	private makeChat(id: string): Chat {
		return {
			id,
			isGroup: isGroupJid(id),
			address: id,
			messages: [],
			missed: new Map(),
			unread: nothingUnread,
			isMarkedUnread: false,
			mutedUntil: 0,
			pinnedAt: 0,
			isArchived: false,
			isWhole: false,
			usedAt: 0,
			isCounted: false,
			isAnnouncement: false,
			hasLeft: false,
			isCommunity: false,
		};
	}

	private getChat(jid: string): Chat {
		return this.getChatOf(this.people.getId(jid));
	}

	private getChatOf(id: string): Chat {
		const known = this.chats.get(id);
		if (known) return known;
		const chat = this.makeChat(id);
		this.chats.set(id, chat);
		return chat;
	}

	/** Some older group messages have the participant only on the envelope.
	 * That hint is for display only. Edits and deletions still require the key. */
	private getDisplayAuthor(chat: Chat, {senderId, raw}: StoredMessage): string {
		if (chat.isGroup && (!senderId || senderId === chat.id)) {
			const hint = normalizeJid(raw.participant);
			if (isHiddenJid(hint) || isPhoneJid(hint))
				return this.people.getPastId(hint);
		}

		return this.people.findId(senderId) ?? senderId;
	}

	private renderMessage(chat: Chat, stored: StoredMessage): Message {
		const {raw, content, fromMe, time, order} = stored;
		const author = this.getDisplayAuthor(chat, stored);
		const reactions: Reaction[] = [...stored.reactions]
			.filter(([sender]) => isSafeId(sender))
			.slice(0, 2000)
			.map(([sender, emoji]) => ({senderId: sender, emoji}));
		return {
			...this.parse(chat, raw, content),
			id: this.toShownId(chat, stored),
			threadId: chat.id,
			timestamp: new Date(time),
			microseconds: order,
			// A group notice can come without a participant. Give it the same
			// display identity as an absent participant, without granting authorship.
			userId: isSafeId(author) ? author : chat.id,
			username: this.getName(author),
			isOutgoing: fromMe,
			isService: !stored.isWritten || undefined,
			reactions: reactions.length > 0 ? reactions : undefined,
			repliedTo: this.getRepliedTo(chat, raw),
			isEdited: stored.isEdited || undefined,
			...(stored.isOpened && content.itemType === 'view_once'
				? {openCount: 1, isOver: true, media: undefined}
				: {}),
			...(content.itemType === 'voice' && !fromMe && !stored.isOpened
				? {isUnheard: true}
				: {}),
		};
	}

	private getName(personId: string): string {
		return this.people.getName(personId).slice(0, limits.name);
	}

	private getTitle(chat: Chat): string {
		if (!chat.isGroup) return this.getName(chat.id);
		const name = chat.subject ?? (chat.hasLeft ? 'A group you left' : 'Group');
		return name.slice(0, limits.name);
	}

	private describe(chat: Chat): Thread {
		const {id, isGroup, last, messages, members, seen} = chat;
		const latest = messages.at(-1);
		const me = [...(members ?? [])].find(([member]) =>
			this.people.isMe(member),
		);
		const ids = isGroup
			? [
					...new Set(
						[...(members?.keys() ?? [])].map(
							member => this.people.findId(member) ?? member,
						),
					),
				].filter(member => !this.people.isMe(member))
			: [id];
		return {
			id,
			title: this.getTitle(chat),
			users: ids.slice(0, 2000).map(userId => {
				const name = this.getName(userId);
				return {id: userId, username: name, fullName: name};
			}),
			lastMessage: latest && this.renderMessage(chat, latest),
			lastActivity: new Date(last?.time ?? 0),
			unread: chat.isMarkedUnread || this.isUnread(chat),
			isMarkedUnread: chat.isMarkedUnread || undefined,
			muted: chat.mutedUntil > Date.now(),
			isPinned: chat.pinnedAt > 0 || undefined,
			isReadOnly:
				chat.hasLeft || (chat.isAnnouncement && !me?.[1].isAdmin) || undefined,
			isGroup: isGroup || undefined,
			seenAt: seen && new Date(seen.time),
			seenId: seen && this.toShownId(chat, {id: seen.id, fromMe: true}),
		};
	}

	private describeForScreen(chat: Chat): Thread {
		const thread = this.describe(chat);
		this.told.set(chat, this.getSignature(thread));
		return thread;
	}

	private getSignature({lastActivity, users, seenAt, ...rest}: Thread): string {
		const {lastMessage, seenId, ...thread} = rest;
		return JSON.stringify([thread, lastMessage?.id]);
	}

	/** Takes note of a change, and tells it if the screen knows the chat. */
	private change(chat: Chat, isKept = true, membersChanged = false): void {
		if (isKept) this.markDirty();
		const before = this.told.get(chat);
		if (before === undefined) return;

		const thread = this.describe(chat);
		const now = this.getSignature(thread);
		if (now === before && !membersChanged) return;
		this.told.set(chat, now);
		this.emit({type: 'live', name: 'thread', value: thread});
	}

	private findChatOf(key: WAMessageKey): Chat | undefined {
		// A removal or a receipt can come before the first message of the chat.
		const id = this.getChatId(key);
		return isChatJid(id) && isShortId(id) ? this.getChatOf(id) : undefined;
	}

	/**
	 * Who something is of, from the ways it calls them. What is new says who has a
	 * number today, what is old only who wrote it.
	 */
	private getId(
		jid: Maybe<string>,
		other?: Maybe<string>,
		origin?: Origin,
	): string {
		const first = normalizeJid(jid);
		if (isGroupJid(first)) return first;
		const jids = [first, normalizeJid(other)];
		const hidden = jids.find(value => isHiddenJid(value));
		const isPast = origin === 'history';
		// An update, receipt or group can be about a former owner.
		if (origin === 'live' || origin === 'queue') {
			const phone = jids.find(value => isPhoneJid(value));
			this.people.link(hidden, phone, origin === 'live');
		}

		// The number can pass to someone else, the other id cannot
		if (hidden) return this.people.getId(hidden);
		return isPast ? this.people.getPastId(jid) : this.people.getId(jid);
	}

	/** What is written to a list of people is in the chat of who wrote it. */
	private getChatId(
		{
			remoteJid,
			remoteJidAlt,
			participant,
			participantAlt,
			fromMe,
		}: WAMessageKey,
		origin?: Origin,
	): string {
		const isList =
			remoteJid?.endsWith('@broadcast') === true &&
			remoteJid !== 'status@broadcast' &&
			!fromMe;
		return isList
			? this.getId(participant, participantAlt, origin)
			: this.getId(remoteJid, remoteJidAlt, origin);
	}

	private getSender(
		{id, isGroup}: Chat,
		{
			fromMe,
			participant,
			participantAlt,
		}: Pick<WAMessageKey, 'fromMe' | 'participant' | 'participantAlt'>,
		origin?: Origin,
	): string {
		if (fromMe) return this.people.getOwnId();
		// There is only one other person
		if (!isGroup) return id;
		return this.getId(participant ?? id, participantAlt, origin);
	}

	private addMessage(
		raw: WAMessage,
		origin: Origin,
		hint?: Chat,
	): Chat | undefined {
		const {key} = raw;
		const id = key.id ?? '';
		const isPast = origin === 'history';
		const isHere = hint && (!isPast || this.canBeOf(hint, historyAddress(key)));
		const chatId = isHere ? hint.id : this.getChatId(key, origin);
		if (!isChatJid(chatId) || !isShortId(id) || !isShortId(chatId)) {
			return undefined;
		}

		const fromMe = key.fromMe === true;
		const chat = this.getChatOf(chatId);
		const senderId = this.getSender(chat, key, origin);
		if (raw.pushName && !fromMe) {
			this.people.setOwnName(senderId, raw.pushName);
		}

		const known = this.findMessage(chat, {id, fromMe});
		if (known) {
			// Not from someone else, who would write in the place of another
			const isMissing =
				known.raw.messageStubType === Stub.CIPHERTEXT || !known.raw.message;
			const isAuthor = this.people.isSame(known.senderId, senderId);
			if (!isAuthor) return chat;
			if (isPlayed(fromMe, raw.status) && !known.isOpened) {
				this.update(chat, known, {key, update: {status: raw.status}});
			}

			if (isMissing && raw.message) {
				this.replace(chat, known, raw);
			} else if (unwrap(raw).isViewOnce && !unwrap(known.raw).isViewOnce) {
				this.protect(chat, known);
				this.tellChange(chat, known);
			}

			return chat;
		}

		if (this.wasRemoved(chat, {id, fromMe, senderId})) return undefined;
		const wasOnce = this.viewOnce
			.get(chat.id, toName(key))
			.some(sender => this.people.isSame(senderId, sender));
		if (wasOnce) raw = protect(raw);
		const content = this.parse(chat, raw);
		const time = toMs(raw.messageTimestamp);
		const expiration = getContextInfo(raw)?.expiration ?? raw.ephemeralDuration;
		const expiresAt = expiration ? time + expiration * SECOND : undefined;
		if (!content || (expiresAt && expiresAt < Date.now())) return undefined;

		const type = raw.messageStubType ?? 0;
		const isWritten = type === 0 || type === Stub.CIPHERTEXT;
		const isToRead = this.isToRead({fromMe, isWritten});
		// After a restart a delivery may restore the last preview. Only an
		// exact match in a chat with nothing left to read is a known replay.
		const wasRead =
			!isPast &&
			isToRead &&
			this.isLast(chat, key) &&
			chat.last?.time === time &&
			!chat.last.isGone &&
			chat.last.participant === (key.participant ?? undefined) &&
			!this.isUnread(chat);
		const missed = isToRead ? this.takeMissed(chat, id, senderId) : undefined;
		// It was already known that there was one more
		const isOneMore =
			isPast &&
			isToRead &&
			!missed &&
			chat.unread.count > 0 &&
			time > chat.unread.after;
		if (isOneMore) this.takeUnread(chat);
		const stored: StoredMessage = {
			raw,
			content,
			id,
			fromMe,
			senderId,
			time,
			order:
				missed?.time === time
					? missed.order
					: this.getOrder(time, isPast, this.isLast(chat, key)),
			isWritten,
			isPast,
			isRead: !isToRead || wasRead || (isPast && !missed && !isOneMore),
			reactions: new Map(),
			readers: new Set(),
			expiresAt,
			isEdited: Boolean(raw.message?.editedMessage),
			isOpened:
				!fromMe && (isPlayed(fromMe, raw.status) || this.wasOpened(chat, id)),
		};
		for (const {text, key: from} of raw.reactions ?? []) {
			if (text && from) {
				const emoji = text.slice(0, limits.emoji);
				stored.reactions.set(this.getSender(chat, from, origin), emoji);
			}
		}

		const previous = chat.last;
		const check =
			origin === 'queue' ||
			chat.recheck !== undefined ||
			(chat.wasInterrupted && previous !== undefined);
		this.insert(chat, stored);
		if (fromMe && chat.restoredSent?.id === id) chat.restoredSent = undefined;
		if (stored.isOpened) this.setOpened(chat, id);
		this.noteLatest(chat, stored);
		// A local reply adds nothing to the range the phone is checking.
		// Keep its request valid. A new delivery can still extend the gap.
		if (!isPast && !(origin === 'own' && chat.recheck)) {
			chat.wasInterrupted = false;
			if (check && chat.last && !chat.last.isGone) {
				startCheck(chat, chat.last, previous ?? toLast(stored));
				if (chat.usedAt > 0) {
					this.emit({type: 'live', name: 'incomplete', value: chat.id});
				}
			}
		}

		if (wasRead) {
			this.change(chat, false);
		} else if (origin === 'live' || origin === 'queue') {
			// Even before the list loads, the screen needs later changes to the
			// chat (a title, a mute or a read on another device).
			const {title, isGroup, muted} = this.describeForScreen(chat);
			this.emit({
				type: 'live',
				name: 'message',
				value: {
					...this.toMessage(chat, stored),
					threadInfo: {title, isGroup, muted},
				},
			});
		}

		const catchUp = () => {
			this.catchUp(chat.id, {id, fromMe});
		};

		// Who sent it from here gets its id first
		if (origin === 'own') setImmediate(catchUp);
		else catchUp();
		return chat;
	}

	/** Of those of the same second, what comes from the past is before. */
	private getOrder(time: number, isPast: boolean, isLast = false): number {
		const middle = time * 1000 + 500_000;
		// The last one on the disk follows all those still to read from then.
		if (isPast && isLast) return middle;
		return middle + (isPast ? --this.oldest : ++this.newest);
	}

	/** One of those to read has come: from now on it is with the others. */
	private takeMissed(
		chat: Chat,
		id: string,
		senderId: string,
	): Missed | undefined {
		const missed = chat.missed.get(id);
		if (!missed) return undefined;
		const {participant} = missed;
		const sender = this.getSender(chat, {participant}, 'history');
		// In a group someone else could choose the same id
		if (!this.people.isSame(sender, senderId)) return undefined;
		chat.missed.delete(id);
		return missed;
	}

	/** One of those known only by how many they are has come. */
	private takeUnread(chat: Chat): void {
		const {count, after} = chat.unread;
		chat.unread = count > 1 ? {count: count - 1, after} : nothingUnread;
	}

	private insert(chat: Chat, stored: StoredMessage): void {
		const {messages} = chat;
		const isOldest = stored.order < (messages[0]?.order ?? 0);
		let index = isOldest ? 0 : messages.length;
		while (index > 0 && messages[index - 1]!.order > stored.order) index--;
		messages.splice(index, 0, stored);
	}

	private noteLatest(chat: Chat, stored: StoredMessage): void {
		const {raw, fromMe, time, order, isPast} = stored;
		const isSeen = fromMe && !chat.isGroup && (raw.status ?? 0) >= Status.READ;
		if (isSeen && order > (chat.seen?.order ?? 0)) chat.seen = toSeen(stored);
		// The past comes from the newest: one of the same second is before it
		const {last} = chat;
		const isLatest = isPast
			? time > (last?.time ?? 0) || this.isLast(chat, stored)
			: time >= (last?.time ?? 0);
		if (isLatest) {
			chat.last = toLast(stored);
			if (!chat.isGroup) chat.address = normalizeJid(raw.key.remoteJid);
			// What was written to a list comes from there
			if (!isChatJid(chat.address)) chat.address = chat.id;
		}

		// Who it is with is kept as soon as there is a chat
		this.markDirty(!last);
	}

	private parse(chat: Chat, raw: WAMessage): Content | undefined;
	private parse(chat: Chat, raw: WAMessage, known: Content): Content;
	private parse(
		chat: Chat,
		raw: WAMessage,
		known?: Content,
	): Content | undefined {
		// Again each time: the names in it can have changed
		return (
			parseContent(raw, {
				getName: jid => this.people.getNameOf(jid),
				makeRef: part =>
					makeRef(
						chat.id,
						raw.key,
						part === 'file' && unwrap(raw).isViewOnce ? 'once' : part,
					),
			}) ?? known
		);
	}

	private getRepliedTo(
		chat: Chat,
		raw: WAMessage,
	): RepliedToMessage | undefined {
		const {stanzaId, participant, quotedMessage} = getContextInfo(raw) ?? {};
		if (!stanzaId || !isShortId(stanzaId) || !quotedMessage) return undefined;

		// Who answers sends its text too, and could change it
		const fromMe = this.people.isMe(participant);
		const known = this.findQuoted(chat, {id: stanzaId, fromMe});
		const userId = known
			? this.getDisplayAuthor(chat, known)
			: this.people.getPastId(participant);
		const quoted: WAMessage = {
			key: {remoteJid: chat.id, id: stanzaId, participant},
			message: quotedMessage,
		};
		const content = this.parse(chat, known?.raw ?? quoted);
		if (!content || !isSafeId(userId)) return undefined;
		return {
			id: this.toShownId(chat, known ?? {id: stanzaId, fromMe}),
			userId,
			username: this.getName(userId),
			text: getMessagePreviewText(content as Message).slice(0, limits.text),
			itemType: content.itemType,
		};
	}

	/** What someone talks about: whose it is, they could say wrong. */
	private findQuoted(chat: Chat, key: MessageKey): StoredMessage | undefined {
		return (
			this.findMessage(chat, key) ??
			this.findMessage(chat, {id: key.id, fromMe: !key.fromMe})
		);
	}

	/** Only who wrote it can correct it. */
	private isAuthor(
		chat: Chat,
		{senderId}: Pick<StoredMessage, 'senderId'>,
		key: WAMessageKey,
	): boolean {
		return this.people.isSame(senderId, this.getSender(chat, key));
	}

	private canRemove(
		chat: Chat,
		stored: Pick<StoredMessage, 'senderId'>,
		key: WAMessageKey,
	): boolean {
		if (this.isAuthor(chat, stored, key)) return true;
		return chat.members?.get(this.getSender(chat, key))?.isAdmin === true;
	}

	private edit(
		chat: Chat,
		stored: StoredMessage,
		edited: proto.IMessage,
	): void {
		// What is to view once stays so, whatever comes in its place
		if (unwrap(stored.raw).isViewOnce) return;
		const original = getDownloadable(stored.raw);
		const changed = getDownloadable({...stored.raw, message: edited});
		if (original && 'caption' in original.node) {
			// The photo is the same: only what is written with it changes
			const {node} = changed ?? {};
			const caption =
				node && 'caption' in node
					? node.caption
					: (edited.extendedTextMessage?.text ?? edited.conversation);
			original.node.caption = caption;
			stored.isEdited = true;
			this.tellChange(chat, stored);
			return;
		}

		stored.isEdited = true;
		this.replace(chat, stored, {...stored.raw, message: edited});
	}

	private replace(chat: Chat, stored: StoredMessage, raw: WAMessage): void {
		const {key, messageTimestamp} = stored.raw;
		const isOnce = unwrap(stored.raw).isViewOnce || unwrap(raw).isViewOnce;
		const next = {...raw, key, messageTimestamp, messageStubType: undefined};
		const safe = isOnce ? protect(next) : next;
		const content = this.parse(chat, safe);
		if (!content) return;
		stored.raw = safe;
		stored.content = content;
		if (stored.isOpened) this.closeOpened(chat, stored);
		this.tellChange(chat, stored);
	}

	private remove(chat: Chat, removed: readonly StoredMessage[]): void {
		for (const stored of removed) this.noteRemoved(chat, stored);
		const gone = new Set(removed);
		chat.messages = chat.messages.filter(message => !gone.has(message));
		this.emit({
			type: 'live',
			name: 'removal',
			value: {
				threadId: chat.id,
				messageIds: removed.map(stored => this.toShownId(chat, stored)),
			},
		});
		const {last} = chat;
		if (last && removed.some(stored => this.isLast(chat, stored))) {
			const latest = chat.messages.at(-1);
			chat.last = latest ? toLast(latest) : {...last, isGone: true};
		}

		// It can have been the only one to read
		this.change(chat);
	}

	private tellChange(chat: Chat, stored: StoredMessage): void {
		this.emit({
			type: 'live',
			name: 'change',
			value: this.toMessage(chat, stored),
		});
	}

	private setSeen(chat: Chat, stored: StoredMessage): void {
		if (stored.order <= (chat.seen?.order ?? 0)) return;
		chat.seen = toSeen(stored);
		this.emit({
			type: 'live',
			name: 'seen',
			value: {
				threadId: chat.id,
				messageId: this.toShownId(chat, stored),
			},
		});
	}

	/** Messages that disappear do it here too, also while they are on screen. */
	private planExpiry(): void {
		clearTimeout(this.expiry);
		let next = Infinity;
		for (const {messages, missed, last} of this.chats.values()) {
			for (const {expiresAt = Infinity} of messages) {
				next = Math.min(next, expiresAt);
			}

			for (const {expiresAt = Infinity} of missed.values()) {
				next = Math.min(next, expiresAt);
			}

			if (last && !last.isGone) next = Math.min(next, last.expiresAt ?? next);
		}

		if (next === Infinity) return;
		const wait = Math.min(Math.max(next - Date.now(), 0) + SECOND, MAX_WAIT_MS);
		this.expiry = setTimeout(() => {
			for (const chat of this.chats.values()) this.dropExpired(chat);
			this.planExpiry();
		}, wait);
		this.expiry.unref();
	}
}
