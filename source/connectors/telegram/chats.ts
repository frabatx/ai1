import type {tl} from '@mtcute/core';
import type {Message, Thread, User} from '../../chat/types.js';
import {Journal} from './journal.js';
import {getNumber, toMessageId} from './message-parser.js';
import {toId, type Contact, type People} from './people.js';

/** A chat of the list, as Telegram keeps it */
type Chat = {
	readonly id: string;
	readonly lastMessageId: string | undefined;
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
	private readonly mutedGroups = new Map<ChatGroup, number>();
	private readonly journal = new Journal<Chat>();
	private readonly options: ChatsOptions;

	constructor(options: ChatsOptions) {
		this.options = options;
	}

	/**
	 * Takes note of a chat as it comes in a list.
	 *
	 * @param askedAt - From `performance.now()`, before asking for the list
	 */
	public learn(dialog: tl.RawDialog, askedAt: number): string {
		const id = toId(dialog.peer);
		const lastMessageId =
			dialog.topMessage === 0 ? undefined : toMessageId(id, dialog.topMessage);
		const lastMessage = this.options.getMessage(lastMessageId ?? '');
		const chat: Chat = {
			id,
			lastMessageId,
			lastActivity: lastMessage?.timestamp ?? this.getLastActivity(id),
			readByMe: dialog.readInboxMaxId,
			readByOthers: dialog.readOutboxMaxId,
			unreadCount: dialog.unreadCount,
			isMarkedUnread: dialog.unreadMark === true,
			isPinned: dialog.pinned === true,
			isArchived: dialog.folderId === ARCHIVE,
			mutedUntil: dialog.notifySettings.muteUntil,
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
				lastActivity: timestamp,
				unreadCount: chat.unreadCount + (isToRead ? 1 : 0),
			};
		});
	}

	/**
	 * Takes note that some messages were taken back: they are no longer to read,
	 * and before the last one there is another.
	 *
	 * @param received - Those that the others wrote
	 */
	public forget(
		id: string,
		messageIds: readonly string[],
		received: readonly string[],
	): void {
		const hadLast = ({lastMessageId}: Chat) =>
			messageIds.includes(lastMessageId ?? '');
		const change = (chat: Chat): Chat => {
			const wereToRead = received.filter(one => getNumber(one) > chat.readByMe);
			return {
				...chat,
				lastMessageId: hadLast(chat)
					? this.options.getLatest(id, Infinity)?.id
					: chat.lastMessageId,
				unreadCount: Math.max(0, chat.unreadCount - wereToRead.length),
			};
		};

		// A list without the last one was written after, and has the right count
		this.update(id, change, chat => (hadLast(chat) ? change(chat) : chat));
	}

	/** Takes note of what was read here, until a message. */
	public read(id: string, messageId: string): void {
		const number = getNumber(messageId);
		this.update(id, chat => ({
			...chat,
			readByMe: Math.max(chat.readByMe, number),
			isMarkedUnread: false,
			unreadCount: Math.min(
				chat.unreadCount,
				this.options.countReceived(id, number),
			),
		}));
	}

	/** @param until - Seconds since the epoch */
	public muteGroup(group: ChatGroup, until: number | undefined): void {
		this.mutedGroups.set(group, until ?? 0);
	}

	public isMuted(id: string): boolean {
		const chat = this.chats.get(id);
		const contact = this.options.people.get(id);
		const until =
			chat?.mutedUntil ??
			(contact && this.mutedGroups.get(getGroup(contact))) ??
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
