import type {tl} from '@mtcute/core';
import type {Message, Thread, User} from '../../chat/types.js';
import {Journal} from './journal.js';
import {getNumber, toMessageId} from './message-parser.js';
import {toId, type Contact, type People} from './people.js';

/** A chat of the list, as Telegram keeps it */
type Chat = {
	readonly id: string;
	/** The last one that is known here */
	readonly lastMessageId: string | undefined;
	/** There is no message with a higher number, known here or not */
	readonly lastNumber: number;
	readonly lastActivity: Date;
	/** Numbers of messages: everything until there was read */
	readonly readByMe: number;
	readonly readByOthers: number;
	readonly unreadCount: number;
	readonly isMarkedUnread: boolean;
	readonly isPinned: boolean;
	readonly isArchived: boolean;
	/** Seconds since the epoch; missing when it is as all the others */
	readonly mutedUntil: number | undefined;
	/** When the list it comes from was asked for */
	readonly askedAt: number;
};

/** The three kinds of chats that Telegram can silence all together */
export type ChatGroup = 'people' | 'groups' | 'channels';

const getGroup = ({kind}: Contact): ChatGroup =>
	kind === 'channel' ? 'channels' : kind === 'group' ? 'groups' : 'people';

/** The archive is a folder with a number, and the others have none */
export const ARCHIVE = 1;

type ChatsOptions = {
	readonly people: People;
	readonly getMessage: (id: string) => Message | undefined;
	/** The latest message known here that is not after a number */
	readonly getLatest: (
		threadId: string,
		maxNumber: number,
	) => Message | undefined;
	/** How many messages of the others are known here, after one number */
	readonly countReceived: (
		threadId: string,
		after: number,
		until?: number,
	) => number;
};

/** The chats that were loaded, kept as they are now by what happens live. */
export class Chats {
	private readonly chats = new Map<string, Chat>();
	private readonly mutedGroups = new Map<
		ChatGroup,
		{until: number; askedAt: number}
	>();

	private readonly journal = new Journal<Chat>();
	private readonly options: ChatsOptions;

	constructor(options: ChatsOptions) {
		this.options = options;
	}

	/**
	 * Takes note of a chat as it comes in a list. Of two lists the one asked last
	 * counts, whichever comes first.
	 *
	 * @param askedAt - From `performance.now()`, before asking for the list
	 */
	public learn(dialog: tl.RawDialog, askedAt: number): string {
		const id = toId(dialog.peer);
		if ((this.chats.get(id)?.askedAt ?? 0) > askedAt) return id;
		const lastMessageId =
			dialog.topMessage === 0 ? undefined : toMessageId(id, dialog.topMessage);
		const lastMessage = this.options.getMessage(lastMessageId ?? '');
		const chat: Chat = {
			id,
			lastMessageId,
			lastNumber: dialog.topMessage,
			lastActivity: lastMessage?.timestamp ?? this.getLastActivity(id),
			readByMe: dialog.readInboxMaxId,
			readByOthers: dialog.readOutboxMaxId,
			unreadCount: dialog.unreadCount,
			isMarkedUnread: dialog.unreadMark === true,
			isPinned: dialog.pinned === true,
			isArchived: dialog.folderId === ARCHIVE,
			mutedUntil: dialog.notifySettings.muteUntil,
			askedAt,
		};
		this.chats.set(id, this.journal.replay(id, askedAt, chat) ?? chat);
		return id;
	}

	public has(id: string): boolean {
		return this.chats.has(id);
	}

	public getIds(): string[] {
		return [...this.chats.keys()];
	}

	/** Changes some things of a chat, if it is known. */
	public change(id: string, changes: Partial<Omit<Chat, 'id'>>): boolean {
		return this.update(id, chat => ({...chat, ...changes}));
	}

	/**
	 * Takes note of a message that has just arrived. One written by the user does
	 * not say that the others were read: Telegram has to know that too.
	 */
	public receive({id, threadId, timestamp, isOutgoing}: Message): void {
		const number = getNumber(id);
		this.update(threadId, chat => {
			if (number <= getNumber(chat.lastMessageId ?? '0')) return chat;
			const isToRead = !isOutgoing && number > chat.readByMe;
			return {
				...chat,
				lastMessageId: id,
				lastNumber: Math.max(chat.lastNumber, number),
				lastActivity: timestamp,
				unreadCount: chat.unreadCount + (isToRead ? 1 : 0),
			};
		});
	}

	/** Whether a message is the last one known of its chat */
	public isLast(id: string, messageId: string): boolean {
		return this.chats.get(id)?.lastMessageId === messageId;
	}

	/** Only what is still in the latest page can tell where the chat ends. */
	public noteLatest(
		id: string,
		latest: Message | undefined,
		askedAt: number,
	): void {
		const chat = this.chats.get(id);
		if (!chat || !latest || chat.askedAt > askedAt) return;
		// Another message may have arrived while the page was on its way
		const lastNumber = getNumber(latest.id);
		if (lastNumber < getNumber(chat.lastMessageId ?? '0')) return;

		this.chats.set(id, {
			...chat,
			lastMessageId: latest.id,
			lastActivity: latest.timestamp,
			lastNumber,
		});
	}

	/**
	 * Takes note that some messages were taken back: they are no longer to read,
	 * and before the last one there is another. The others to read may not be
	 * here: a chat has nothing left only when that is certain.
	 *
	 * @param received - Those that are known to be of the others
	 */
	public forget(
		id: string,
		messageIds: readonly string[],
		received: readonly string[],
	): void {
		const {getLatest, countReceived} = this.options;
		const before = this.chats.get(id);
		const gone = new Set(messageIds.map(one => getNumber(one)));
		const hadLast = ({lastMessageId}: Chat) =>
			messageIds.includes(lastMessageId ?? '');
		const change = (chat: Chat): Chat => {
			const {readByMe, unreadCount} = chat;
			const isNew = (number: number) => number > readByMe;
			let {lastNumber} = chat;
			while (gone.has(lastNumber)) lastNumber--;
			// Those to read cannot be more than the numbers that are left
			const left = [...gone].filter(one => isNew(one) && one < lastNumber);
			const wereToRead = received.filter(one => isNew(getNumber(one)));
			return {
				...chat,
				lastMessageId: hadLast(chat)
					? getLatest(id, Infinity)?.id
					: chat.lastMessageId,
				lastNumber,
				unreadCount: Math.min(
					unreadCount,
					Math.max(0, lastNumber - readByMe - left.length),
					Math.max(
						countReceived(id, readByMe),
						unreadCount - wereToRead.length,
					),
				),
			};
		};

		// A list that is as the chat was then does not know it yet
		const isBefore = (chat: Chat) =>
			hadLast(chat) ||
			(chat.lastMessageId === before?.lastMessageId &&
				chat.readByMe === before?.readByMe &&
				chat.unreadCount === before?.unreadCount);
		this.update(id, change, chat => (isBefore(chat) ? change(chat) : chat));
	}

	/**
	 * Takes note of what was read here, until a message. What comes after it is
	 * still to read, also if it was never loaded.
	 */
	public read(id: string, messageId: string): void {
		const {countReceived} = this.options;
		this.update(id, chat => {
			const readByMe = Math.max(chat.readByMe, getNumber(messageId));
			const left = Math.max(
				countReceived(id, readByMe),
				chat.unreadCount - countReceived(id, chat.readByMe, readByMe),
			);
			return {
				...chat,
				readByMe,
				isMarkedUnread: false,
				unreadCount:
					readByMe >= chat.lastNumber ? 0 : Math.min(chat.unreadCount, left),
			};
		});
	}

	/**
	 * Takes note of what was read on another device. It can be told after a list
	 * that already knows more, or after messages that came later.
	 */
	public readElsewhere(
		id: string,
		number: number,
		unreadCount: number,
	): boolean {
		return this.update(id, chat =>
			number < chat.readByMe
				? chat
				: {
						...chat,
						readByMe: number,
						unreadCount: Math.max(
							unreadCount,
							this.options.countReceived(id, number),
							// Even if every number just read was a message from someone
							// else, some of the ones in the list can still be after it
							number >= chat.lastNumber
								? 0
								: chat.unreadCount - (number - chat.readByMe),
						),
					},
		);
	}

	/** Takes note of until where the others have read. */
	public noteSeen(id: string, number: number): number {
		this.update(id, chat => ({
			...chat,
			readByOthers: Math.max(chat.readByOthers, number),
		}));
		return this.chats.get(id)?.readByOthers ?? number;
	}

	/** @param until - Seconds since the epoch */
	public muteGroup(
		group: ChatGroup,
		until = 0,
		askedAt = performance.now(),
	): void {
		if ((this.mutedGroups.get(group)?.askedAt ?? 0) > askedAt) return;
		this.mutedGroups.set(group, {until, askedAt});
	}

	public isMuted(id: string): boolean {
		const chat = this.chats.get(id);
		const contact = this.options.people.get(id);
		const until =
			chat?.mutedUntil ??
			(contact && this.mutedGroups.get(getGroup(contact))?.until) ??
			0;
		return until * 1000 > Date.now();
	}

	public isUnread(id: string): boolean {
		const chat = this.chats.get(id);
		return chat !== undefined && (chat.unreadCount > 0 || chat.isMarkedUnread);
	}

	public isMarkedUnread(id: string): boolean {
		return this.chats.get(id)?.isMarkedUnread === true;
	}

	/** Whether Telegram already knows that everything until a message was read */
	public isRead(id: string, messageId: string): boolean {
		const chat = this.chats.get(id);
		return (
			chat !== undefined &&
			!this.isUnread(id) &&
			this.options.countReceived(id, chat.readByMe, getNumber(messageId)) === 0
		);
	}

	public isPinned(id: string): boolean {
		return this.chats.get(id)?.isPinned === true;
	}

	public isArchived(id: string): boolean {
		return this.chats.get(id)?.isArchived === true;
	}

	/** When something last happened in a chat, to put the others around it. */
	public getLastActivity(id: string): Date {
		return this.chats.get(id)?.lastActivity ?? new Date(0);
	}

	/** What the screen shows of a chat, also if it is in no list yet. */
	public toThread(id: string): Thread {
		const {people, getMessage} = this.options;
		const contact = people.get(id);
		const chat = this.chats.get(id);
		const isAlone = contact && ['person', 'bot'].includes(contact.kind);
		const seen = isAlone ? this.getSeen(chat) : undefined;
		return {
			id,
			title: contact?.kind === 'self' ? 'Saved Messages' : people.getName(id),
			users: isAlone ? [toUser(contact)] : [],
			lastMessage: getMessage(chat?.lastMessageId ?? ''),
			lastActivity: chat?.lastActivity ?? new Date(0),
			unread: this.isUnread(id),
			isMarkedUnread: chat?.isMarkedUnread,
			muted: this.isMuted(id),
			isPinned: chat?.isPinned,
			isReadOnly: contact?.isReadOnly,
			isGroup: contact?.kind === 'group' || contact?.kind === 'channel',
			seenAt: seen?.timestamp,
			seenId: seen?.id,
		};
	}

	/**
	 * @param late - What to do on a list that was asked before, if it is not the
	 * same
	 */
	private update(
		id: string,
		change: (chat: Chat) => Chat,
		late = change,
	): boolean {
		this.journal.note(id, late);
		const chat = this.chats.get(id);
		if (!chat) return false;
		this.chats.set(id, change(chat));
		return true;
	}

	/** In a group nobody can tell who has read: only for a single person */
	private getSeen(chat: Chat | undefined): Message | undefined {
		if (!chat?.readByOthers) return undefined;
		return this.options.getLatest(chat.id, chat.readByOthers);
	}
}

export const toUser = ({id, name, username}: Contact): User => ({
	id,
	username: username ?? name,
	fullName: name,
});
