import {
	toNumber,
	WAMessageStatus as Status,
	WAMessageStubType as Stub,
	type proto,
	type WAMessage,
	type WAMessageKey,
} from 'baileys';
import zod from 'zod';
import {getMessagePreviewText} from '../../../chat/thread-utils.js';
import type {
	Message,
	Reaction,
	RepliedToMessage,
	Thread,
} from '../../../chat/types.js';
import {isSafeId, limits, type LiveEvent} from '../protocol.js';
import {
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
	type FilePart,
} from './message-parser.js';
import type {Merge, People} from './people.js';
import type {Maybe} from './maybe.js';
import {emptyViewOnce, unwrap} from './unwrap.js';

/** How WhatsApp calls a message, for when it has to be named again */
const anchor = zod.object({
	id: zod.string(),
	fromMe: zod.boolean(),
	participant: zod.string().optional(),
	/** In milliseconds */
	time: zod.number(),
});
export type Anchor = zod.infer<typeof anchor>;

/**
 * What is kept of a chat when the app closes: which one, and until when. No
 * names and no texts: those come again from WhatsApp and from the phone.
 */
const savedChats = zod.array(
	zod.object({
		id: zod.string(),
		/** How to reach who it is with, or none if nobody knows it anymore */
		jids: zod.array(zod.string()),
		address: zod.string(),
		last: anchor,
		lastIncoming: zod.number(),
		readUntil: zod.number(),
		isMarkedUnread: zod.boolean().optional(),
		/** For how many seconds messages stay, and since when */
		timer: zod.tuple([zod.number(), zod.number()]).optional(),
	}),
);

export type StoredMessage = {
	raw: WAMessage;
	content: Content;
	readonly id: string;
	readonly fromMe: boolean;
	readonly senderId: string;
	readonly time: number;
	/** In microseconds, for those of the same second */
	readonly order: number;
	/** Whether it is something someone wrote, and not that they joined */
	readonly isWritten: boolean;
	readonly reactions: Map<string, string>;
	readonly readers: Set<string>;
	readonly expiresAt: number | undefined;
	isEdited: boolean;
	/** View-once media, or a voice that was heard */
	isOpened: boolean;
};

export type Chat = {
	readonly id: string;
	readonly isGroup: boolean;
	/** How the last message that came called it */
	address: string;
	messages: StoredMessage[];
	last?: Anchor;
	/** When the others last wrote, and until when it was read */
	lastIncoming: number;
	readUntil: number;
	isMarkedUnread: boolean;
	mutedUntil: number;
	pinnedAt: number;
	isArchived: boolean;
	timer?: readonly [seconds: number, since: number];
	seenAt?: number;
	/** Whether the phone has nothing older */
	isWhole: boolean;
	/** Only of a group */
	subject?: string;
	members?: Map<string, {isAdmin: boolean}>;
	isAnnouncement: boolean;
	hasLeft: boolean;
	/** The head of a community, which is not a chat */
	isCommunity: boolean;
};

export type GroupInfo = {
	readonly id?: string;
	readonly subject?: string;
	readonly announce?: boolean;
	readonly isCommunity?: boolean;
	readonly ephemeralDuration?: number;
	readonly participants?: ReadonlyArray<{
		readonly id: string;
		readonly lid?: string;
		readonly phoneNumber?: string;
		readonly admin?: Maybe<string>;
	}>;
};

/** Where a message comes from: only the first two are news */
export type Origin = 'live' | 'queue' | 'history' | 'own';

type Emit = (event: LiveEvent) => void;

const SECOND = 1000;
const SEPARATOR = '/';
/** `setTimeout` cannot wait for longer */
const MAX_WAIT_MS = 24 * 60 * 60_000;
const FOREVER = Infinity;

const toMs = (seconds: unknown): number =>
	(toNumber(seconds as number) || 0) * SECOND;

/** Whether the user has heard or opened something that others sent. */
const isPlayed = (
	fromMe: boolean,
	status: Maybe<proto.WebMessageInfo.Status>,
): boolean => !fromMe && status === Status.PLAYED;

/** The id of a message has that of its chat before: together they have to fit */
const isShortId = (id: string): boolean =>
	isSafeId(id) && id.length < limits.id / 2;

/** To find something in memory: only this process has to understand it. */
export const makeRef = (chatId: string, id: string, part: FilePart): string =>
	JSON.stringify([chatId, id, part]);

export function readRef(ref: string): [string, string, FilePart] | undefined {
	const {data} = zod
		.tuple([zod.string(), zod.string(), zod.enum(['file', 'still'])])
		.safeParse(JSON.parse(ref));
	return data;
}

/**
 * The chats, only in memory: nothing else in the app knows what WhatsApp says
 * of them. Everything that comes ends up here, and from here goes to the screen.
 */
export class ChatStore {
	private readonly people: People;
	private readonly emit: Emit;
	private readonly chats = new Map<string, Chat>();
	/** What was said of each chat the last time, to say only what changes */
	private readonly told = new Map<string, string>();
	private unarchives = false;
	/** Goes up for what comes now, and down for what comes from the past */
	private newest = 0;
	private oldest = 0;
	private expiry: NodeJS.Timeout | undefined;
	private isDirty = false;

	constructor(people: People, emit: Emit) {
		this.people = people;
		this.emit = emit;
	}

	// What is kept on the disk

	public restore(text: string): void {
		for (const saved of savedChats.parse(JSON.parse(text || '[]'))) {
			const {id, jids, isMarkedUnread = false, ...rest} = saved;
			if (!isGroupJid(id)) this.people.restore(id, jids);
			this.chats.set(id, {...this.makeChat(id), ...rest, isMarkedUnread});
		}
	}

	/** @returns what to keep, if it is not as the last time */
	public takeChanges(): string | undefined {
		if (!this.isDirty) return undefined;
		this.isDirty = false;
		const saved: zod.infer<typeof savedChats> = [];
		for (const chat of this.chats.values()) {
			const {id, address, last, lastIncoming, readUntil, timer} = chat;
			if (!last) continue;
			saved.push({
				id,
				jids: chat.isGroup ? [] : this.people.getJids(id),
				address,
				last,
				lastIncoming,
				readUntil,
				isMarkedUnread: chat.isMarkedUnread || undefined,
				timer: timer && [...timer],
			});
		}

		return JSON.stringify(saved);
	}

	/** To be told again, if it could not be kept. */
	public markDirty(): void {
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
		return this.chats.get(chatId) ?? this.chats.get(this.toPersonId(chatId));
	}

	/** The chat that WhatsApp calls this way now: it can be of someone else. */
	public findByJid(jid: Maybe<string>): Chat | undefined {
		return this.chats.get(this.people.getId(jid));
	}

	/** The chat with someone, also if nothing was ever written there. */
	public openPerson(personId: string): Chat {
		const id = this.toPersonId(personId);
		if (!isChatJid(id)) throw new Error('This is not a person');
		return this.getChatOf(id);
	}

	/**
	 * Who to write to: the person, and not who took over their number.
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

	/** Whether a message that came from there can be answered there. */
	public isStillOf(chat: Chat, jid: Maybe<string>): boolean {
		const known = normalizeJid(jid);
		const isPerson = isPhoneJid(known) || isHiddenJid(known);
		return !isPerson || this.people.getJids(chat.id).includes(known);
	}

	/** @param id - as WhatsApp calls it */
	public findMessage(chat: Chat, id: string): StoredMessage | undefined {
		return chat.messages.find(message => message.id === id);
	}

	/**
	 * How the screen calls a message. For WhatsApp the id is unique only in its
	 * chat, and who writes chooses it: it could be the one of another chat.
	 */
	public toShownId(chat: Chat, id: string): string {
		return `${chat.id}${SEPARATOR}${id}`;
	}

	/** @param shownId - as the screen calls it: of another chat it finds nothing */
	public findShown(chat: Chat, shownId: string): StoredMessage | undefined {
		const end = shownId.indexOf(SEPARATOR);
		// It can have been given before it was known who the chat is with
		const isHere = end > 0 && this.lookUp(shownId.slice(0, end)) === chat;
		return isHere ? this.findMessage(chat, shownId.slice(end + 1)) : undefined;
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
		const thread = this.describe(chat);
		this.told.set(chat.id, this.getSignature(thread));
		return thread;
	}

	public toMessage(chat: Chat, stored: StoredMessage): Message {
		const {raw, content, id, fromMe, senderId, time, order} = stored;
		const reactions: Reaction[] = [...stored.reactions].map(
			([sender, emoji]) => ({senderId: sender, emoji}),
		);
		return {
			...this.parse(chat, raw, content),
			id: this.toShownId(chat, id),
			threadId: chat.id,
			timestamp: new Date(time),
			microseconds: order,
			userId: senderId,
			username: this.getName(senderId),
			isOutgoing: fromMe,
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

	// What comes from WhatsApp

	/** @returns the chats where something was added */
	public addMessages(
		messages: readonly WAMessage[],
		origin: Origin,
	): Set<string> {
		const changed = new Set<string>();
		for (const raw of messages) {
			const chat = this.addMessage(raw, origin);
			if (chat) changed.add(chat.id);
		}

		this.planExpiry();
		return changed;
	}

	/** What the phone knows of its chats, when this computer is linked. */
	public addHistoryOf(
		conversation: proto.IConversation,
		messages: readonly WAMessage[],
	): void {
		const jid = normalizeJid(conversation.id);
		if (!isChatJid(jid)) return;

		const {unreadCount, markedAsUnread, name, displayName} = conversation;
		this.people.link(
			conversation.lidJid ?? conversation.accountLid ?? jid,
			conversation.pnJid ?? jid,
		);
		const chat = this.getChat(jid);
		if (chat.isGroup) chat.subject ??= name ?? displayName ?? undefined;
		this.updateChat(conversation);

		// Those to read are the last ones, but they may not all be here
		const written = messages.filter(({key}) => !key.fromMe);
		const times = written
			.map(({messageTimestamp}) => toMs(messageTimestamp))
			.sort((a, b) => b - a);
		const unread = unreadCount ?? 0;
		if (unread > 0 && times.length > 0) {
			const first = times[Math.min(unread, times.length) - 1]!;
			chat.readUntil = Math.min(chat.readUntil, first - 1);
		} else {
			chat.readUntil = Math.max(chat.readUntil, times[0] ?? 0);
		}

		chat.isMarkedUnread = markedAsUnread === true;
		this.change(chat);
	}

	/** Something changed about a message: its text, or who has read it. */
	public updateMessage(key: WAMessageKey, update: Partial<WAMessage>): void {
		const isRemoved =
			update.message === null || update.messageStubType === Stub.REVOKE;
		const edited = update.message?.editedMessage?.message;
		const chat = this.findChatOf(key);
		const stored = chat && this.findMessage(chat, key.id ?? '');
		if (!chat) return;
		if (!stored) {
			// It can be on the screen, from before this process started
			if (isRemoved || edited) {
				this.emit({type: 'live', name: 'incomplete', value: chat.id});
			}

			return;
		}

		if (isRemoved) {
			if (this.canRemove(chat, stored, key)) this.remove(chat, [stored]);
		} else if (edited) {
			if (this.isAuthor(stored, key)) this.edit(chat, stored, edited);
		} else if (update.message && !stored.raw.message) {
			this.replace(chat, stored, {...stored.raw, ...update});
		}

		const status = update.status ?? 0;
		if (status < Status.READ) return;
		if (isPlayed(stored.fromMe, status) && !stored.isOpened) {
			// On the phone: here it is no longer to open, or to listen to
			this.setOpened(chat, stored);
			this.tellChange(chat, stored);
		}

		if (stored.fromMe) this.setSeen(chat, stored);
		else this.setRead(chat, stored.time);
	}

	/** Someone, in a group, has read a message; or the user has, elsewhere. */
	public addReader(
		key: WAMessageKey,
		{userJid, readTimestamp}: proto.IUserReceipt,
	): void {
		const chat = this.findChatOf(key);
		const stored = chat && this.findMessage(chat, key.id ?? '');
		if (!chat || !stored || !toNumber(readTimestamp)) return;
		if (this.people.isMe(userJid)) {
			this.setRead(chat, stored.time);
			return;
		}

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

	public react(key: WAMessageKey, {text, key: from}: proto.IReaction): void {
		const chat = this.findChatOf(key);
		const stored = chat && this.findMessage(chat, key.id ?? '');
		if (!chat || !stored || !from) return;

		const senderId = this.getSender(from);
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
					messageId: this.toShownId(chat, stored.id),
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
			const stored = chat && this.findMessage(chat, key.id ?? '');
			if (chat && stored) this.remove(chat, [stored]);
		}
	}

	/** The user emptied a chat on the phone. */
	public empty(jid: string): void {
		const chat = this.findByJid(jid);
		if (chat) this.remove(chat, chat.messages);
	}

	/** What the phone changed of a chat: pinned, muted, archived or read. */
	public updateChat(update: {
		readonly id?: Maybe<string>;
		readonly archived?: Maybe<boolean>;
		readonly pinned?: Maybe<number>;
		readonly muteEndTime?: unknown;
		readonly unreadCount?: Maybe<number>;
		readonly ephemeralExpiration?: Maybe<number>;
		readonly ephemeralSettingTimestamp?: unknown;
	}): void {
		const jid = normalizeJid(update.id);
		if (!isChatJid(jid)) return;

		const chat = this.getChat(jid);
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
		if (this.told.has(chat.id) && wasArchived !== this.isArchived(chat)) {
			this.emit({type: 'live', name: 'incomplete', value: chat.id});
		}
	}

	/** The phone says that a chat was read until now. */
	public readAll(jid: string): void {
		const chat = this.findByJid(jid);
		if (chat) this.setRead(chat, chat.lastIncoming);
	}

	public setUnarchives(value: boolean): void {
		this.unarchives = value;
	}

	public removeChat(chat: Chat): void {
		this.chats.delete(chat.id);
		this.isDirty = true;
		if (this.told.delete(chat.id)) {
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
				for (const {id, lid, phoneNumber, admin} of group.participants) {
					this.people.learn({id, lid, phoneNumber});
					chat.members.set(this.people.getId(id), {isAdmin: Boolean(admin)});
				}

				chat.hasLeft = false;
			}

			this.change(chat);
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
		members: ReadonlyArray<{readonly id: string}>,
		action: string,
	): void {
		const chat = this.chats.get(normalizeJid(groupId));
		if (!chat) return;
		chat.members ??= new Map();
		for (const member of members) {
			const id = this.people.getId(member.id);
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

		this.change(chat);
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
		if (this.chats.has(personId)) this.isDirty = true;
	}

	/** Two chats turned out to be with the same person. */
	public merge({kept, dropped}: Merge): void {
		const other = this.chats.get(dropped);
		if (!other) return;

		this.chats.delete(dropped);
		this.isDirty = true;
		const chat = this.chats.get(kept);
		if (!chat) {
			// Nothing was there: it only takes the other name
			this.chats.set(kept, {...other, id: kept});
			if (this.told.delete(dropped)) {
				this.emit({type: 'live', name: 'incomplete', value: kept});
			}

			return;
		}

		const ids = new Set(chat.messages.map(({id}) => id));
		chat.messages = [
			...chat.messages,
			...other.messages.filter(({id}) => !ids.has(id)),
		].sort((a, b) => a.order - b.order);
		if (other.last && other.last.time > (chat.last?.time ?? 0)) {
			chat.last = other.last;
			chat.address = other.address;
		}

		chat.lastIncoming = Math.max(chat.lastIncoming, other.lastIncoming);
		chat.readUntil = Math.min(
			...[chat, other]
				.filter(({lastIncoming}) => lastIncoming > 0)
				.map(({readUntil}) => readUntil),
			chat.lastIncoming,
		);
		chat.pinnedAt = Math.max(chat.pinnedAt, other.pinnedAt);
		chat.mutedUntil = Math.max(chat.mutedUntil, other.mutedUntil);
		chat.isArchived &&= other.isArchived;
		this.told.delete(dropped);
		this.emit({type: 'live', name: 'incomplete', value: kept});
	}

	// What the user does

	/** Those that were not read yet, until one of them. */
	public getUnread(chat: Chat, until: StoredMessage): StoredMessage[] {
		return chat.messages.filter(
			({fromMe, isWritten, time, order}) =>
				!fromMe && isWritten && time > chat.readUntil && order <= until.order,
		);
	}

	public setRead(chat: Chat, time: number): void {
		// Something newer is still to read
		if (time < chat.lastIncoming && time <= chat.readUntil) return;
		chat.readUntil = Math.max(chat.readUntil, time);
		if (chat.readUntil >= chat.lastIncoming) chat.isMarkedUnread = false;
		this.change(chat);
	}

	public setMarkedUnread(chat: Chat, isMarked: boolean): void {
		chat.isMarkedUnread = isMarked;
		this.change(chat);
	}

	/** A voice was heard, or view-once media opened: that does not open again. */
	public setOpened(chat: Chat, stored: StoredMessage): void {
		stored.isOpened = true;
		if (stored.content.itemType !== 'view_once') return;
		// Not even by mistake: here there is no longer a way to get it
		const message = emptyViewOnce(unwrap(stored.raw).content);
		stored.raw = {...stored.raw, message};
		stored.content = this.parse(chat, stored.raw, stored.content);
	}

	public close(): void {
		clearTimeout(this.expiry);
	}

	private isArchived(chat: Chat): boolean {
		// With this setting of the phone, whoever writes brings the chat back
		return (
			chat.isArchived &&
			!(this.unarchives && chat.lastIncoming > chat.readUntil)
		);
	}

	private makeChat(id: string): Chat {
		return {
			id,
			isGroup: isGroupJid(id),
			address: id,
			messages: [],
			lastIncoming: 0,
			readUntil: 0,
			isMarkedUnread: false,
			mutedUntil: 0,
			pinnedAt: 0,
			isArchived: false,
			isWhole: false,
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

	private toPersonId(id: string): string {
		return this.people.findId(id) ?? this.people.getId(id);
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
		const {id, isGroup, last, messages, members} = chat;
		const latest = messages.at(-1);
		const me = [...(members ?? [])].find(([member]) =>
			this.people.isMe(member),
		);
		const ids = isGroup
			? [...(members?.keys() ?? [])].filter(member => !this.people.isMe(member))
			: [id];
		return {
			id,
			title: this.getTitle(chat),
			users: ids.slice(0, 2000).map(userId => {
				const name = this.getName(userId);
				return {id: userId, username: name, fullName: name};
			}),
			lastMessage: latest && this.toMessage(chat, latest),
			lastActivity: new Date(last?.time ?? 0),
			unread: chat.isMarkedUnread || chat.lastIncoming > chat.readUntil,
			isMarkedUnread: chat.isMarkedUnread || undefined,
			muted: chat.mutedUntil > Date.now(),
			isPinned: chat.pinnedAt > 0 || undefined,
			isReadOnly:
				chat.hasLeft || (chat.isAnnouncement && !me?.[1].isAdmin) || undefined,
			isGroup: isGroup || undefined,
			seenAt: chat.seenAt === undefined ? undefined : new Date(chat.seenAt),
		};
	}

	private getSignature({lastActivity, users, seenAt, ...rest}: Thread): string {
		const {lastMessage, ...thread} = rest;
		return JSON.stringify([thread, lastMessage?.id]);
	}

	/** Takes note of a change, and tells it if the screen knows the chat. */
	private change(chat: Chat, isKept = true): void {
		if (isKept) this.isDirty = true;
		const before = this.told.get(chat.id);
		if (before === undefined) return;

		const thread = this.describe(chat);
		const now = this.getSignature(thread);
		if (now === before) return;
		this.told.set(chat.id, now);
		this.emit({type: 'live', name: 'thread', value: thread});
	}

	private findChatOf(key: WAMessageKey): Chat | undefined {
		return this.findByJid(this.getChatJid(key));
	}

	/** What is written to a list of people is in the chat of who wrote it. */
	private getChatJid({
		remoteJid,
		remoteJidAlt,
		participant,
		participantAlt,
		fromMe,
	}: WAMessageKey): string {
		const isList =
			remoteJid?.endsWith('@broadcast') === true &&
			remoteJid !== 'status@broadcast' &&
			!fromMe;
		const jid = normalizeJid(isList ? participant : remoteJid);
		const other = normalizeJid(isList ? participantAlt : remoteJidAlt);
		if (other && !isGroupJid(jid)) {
			this.people.link(jid, other);
			this.people.link(other, jid);
			// The number can pass to someone else, the other id cannot
			if (other.endsWith('@lid')) return other;
		}

		return jid;
	}

	private getSender({
		remoteJid,
		participant,
		participantAlt,
		fromMe,
	}: WAMessageKey): string {
		if (fromMe) return this.people.getOwnId();
		if (participant && participantAlt) {
			this.people.link(participant, participantAlt);
			this.people.link(participantAlt, participant);
		}

		return this.people.getId(participant ?? remoteJid);
	}

	private addMessage(raw: WAMessage, origin: Origin): Chat | undefined {
		const {key} = raw;
		const id = key.id ?? '';
		const jid = this.getChatJid(key);
		if (!isChatJid(jid) || !isShortId(id) || !isShortId(jid)) return undefined;

		const fromMe = key.fromMe === true;
		const senderId = this.getSender({...key, remoteJid: jid});
		if (raw.pushName && !fromMe) {
			this.people.setOwnName(senderId, raw.pushName);
		}

		const chat = this.getChat(jid);
		const known = this.findMessage(chat, id);
		if (known) {
			// Not from someone else, who would write in the place of another
			const isMissing =
				known.raw.messageStubType === Stub.CIPHERTEXT || !known.raw.message;
			if (isMissing && raw.message && known.senderId === senderId) {
				this.replace(chat, known, raw);
			}

			return chat;
		}

		const content = this.parse(chat, raw);
		const time = toMs(raw.messageTimestamp);
		const expiration = getContextInfo(raw)?.expiration ?? raw.ephemeralDuration;
		const expiresAt = expiration ? time + expiration * SECOND : undefined;
		if (!content || (expiresAt && expiresAt < Date.now())) return undefined;

		const isPast = origin === 'history';
		const position = isPast ? --this.oldest : ++this.newest;
		const type = raw.messageStubType ?? 0;
		const stored: StoredMessage = {
			raw,
			content,
			id,
			fromMe,
			senderId,
			time,
			order: time * 1000 + 500_000 + position,
			isWritten: type === 0 || type === Stub.CIPHERTEXT,
			reactions: new Map(),
			readers: new Set(),
			expiresAt,
			isEdited: Boolean(raw.message?.editedMessage),
			isOpened: isPlayed(fromMe, raw.status),
		};
		for (const {text, key: from} of raw.reactions ?? []) {
			if (text && from) {
				const emoji = text.slice(0, limits.emoji);
				stored.reactions.set(this.getSender(from), emoji);
			}
		}

		if (stored.isOpened) this.setOpened(chat, stored);
		this.insert(chat, stored);
		this.noteLatest(chat, stored, origin);
		if (origin === 'live' || origin === 'queue') {
			this.emit({
				type: 'live',
				name: 'message',
				value: this.toMessage(chat, stored),
			});
			// The screen has already put it in the list
			if (this.told.has(chat.id)) {
				this.told.set(chat.id, this.getSignature(this.describe(chat)));
			}
		}

		return chat;
	}

	private insert(chat: Chat, stored: StoredMessage): void {
		const {messages} = chat;
		let index = messages.length;
		while (index > 0 && messages[index - 1]!.order > stored.order) index--;
		messages.splice(index, 0, stored);
	}

	private noteLatest(chat: Chat, stored: StoredMessage, origin: Origin): void {
		const {raw, id, fromMe, time, isWritten} = stored;
		const status = raw.status ?? 0;
		if (fromMe && !chat.isGroup && status >= Status.READ) {
			chat.seenAt = Math.max(chat.seenAt ?? 0, time);
		}

		if (time >= (chat.last?.time ?? 0)) {
			const {participant} = raw.key;
			chat.last = {id, fromMe, participant: participant ?? undefined, time};
			if (!chat.isGroup) chat.address = normalizeJid(raw.key.remoteJid);
			// What was written to a list comes from there
			if (!isChatJid(chat.address)) chat.address = chat.id;
		}

		if (fromMe) {
			// Who writes has read what was there
			if (origin !== 'history') {
				chat.readUntil = Math.max(chat.readUntil, time);
				chat.isMarkedUnread = false;
			}
		} else if (isWritten) {
			chat.lastIncoming = Math.max(chat.lastIncoming, time);
			// Two can come in the same second, one read and the other not
			if (origin === 'live' && time <= chat.readUntil) {
				chat.readUntil = time - 1;
			}
		}

		this.isDirty = true;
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
				makeRef: part => makeRef(chat.id, raw.key.id ?? '', part),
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
		const known = this.findMessage(chat, stanzaId);
		const userId = known?.senderId ?? this.people.getId(participant);
		const quoted: WAMessage = {
			key: {remoteJid: chat.id, id: stanzaId, participant},
			message: quotedMessage,
		};
		const content = this.parse(chat, known?.raw ?? quoted);
		if (!content || !isSafeId(userId)) return undefined;
		return {
			id: this.toShownId(chat, stanzaId),
			userId,
			username: this.getName(userId),
			text: getMessagePreviewText(content as Message).slice(0, limits.text),
			itemType: content.itemType,
		};
	}

	/** Only who wrote it can correct it. */
	private isAuthor({senderId}: StoredMessage, key: WAMessageKey): boolean {
		return (
			senderId === this.getSender({...key, remoteJid: this.getChatJid(key)})
		);
	}

	private canRemove(
		chat: Chat,
		stored: StoredMessage,
		key: WAMessageKey,
	): boolean {
		if (this.isAuthor(stored, key)) return true;
		const sender = this.getSender({...key, remoteJid: this.getChatJid(key)});
		return chat.members?.get(sender)?.isAdmin === true;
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
		const next = {...raw, key, messageTimestamp, messageStubType: undefined};
		const content = this.parse(chat, next);
		if (!content) return;
		stored.raw = next;
		stored.content = content;
		this.tellChange(chat, stored);
	}

	private remove(chat: Chat, removed: readonly StoredMessage[]): void {
		const gone = new Set(removed);
		chat.messages = chat.messages.filter(message => !gone.has(message));
		this.emit({
			type: 'live',
			name: 'removal',
			value: {
				threadId: chat.id,
				messageIds: removed.map(({id}) => this.toShownId(chat, id)),
			},
		});
		if (this.told.has(chat.id)) {
			this.told.set(chat.id, this.getSignature(this.describe(chat)));
		}
	}

	private tellChange(chat: Chat, stored: StoredMessage): void {
		this.emit({
			type: 'live',
			name: 'change',
			value: this.toMessage(chat, stored),
		});
	}

	private setSeen(chat: Chat, stored: StoredMessage): void {
		if (stored.time <= (chat.seenAt ?? 0)) return;
		chat.seenAt = stored.time;
		this.emit({
			type: 'live',
			name: 'seen',
			value: {
				threadId: chat.id,
				messageId: this.toShownId(chat, stored.id),
			},
		});
	}

	/** Messages that disappear do it here too, also while they are on screen. */
	private planExpiry(): void {
		clearTimeout(this.expiry);
		let next = Infinity;
		for (const {messages} of this.chats.values()) {
			for (const {expiresAt = Infinity} of messages) {
				next = Math.min(next, expiresAt);
			}
		}

		if (next === Infinity) return;
		const wait = Math.min(Math.max(next - Date.now(), 0) + SECOND, MAX_WAIT_MS);
		this.expiry = setTimeout(() => {
			const now = Date.now();
			for (const chat of this.chats.values()) {
				const expired = chat.messages.filter(
					({expiresAt = Infinity}) => expiresAt <= now,
				);
				if (expired.length > 0) this.remove(chat, expired);
			}

			this.planExpiry();
		}, wait);
		this.expiry.unref();
	}
}
