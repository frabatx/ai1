import type {tl} from '@mtcute/core';
import type {Message, Thread, User} from '../../chat/types.js';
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
};

/** The chats that were loaded, kept as they are now by what happens live. */
export class Chats {
	private readonly chats = new Map<string, Chat>();
	private readonly mutedGroups = new Map<ChatGroup, number>();
	private readonly options: ChatsOptions;

	constructor(options: ChatsOptions) {
		this.options = options;
	}

	/** Takes note of a chat as it comes in a list. */
	public learn(dialog: tl.RawDialog): string {
		const id = toId(dialog.peer);
		const lastMessageId =
			dialog.topMessage === 0 ? undefined : toMessageId(id, dialog.topMessage);
		const lastMessage = this.options.getMessage(lastMessageId ?? '');
		this.chats.set(id, {
			id,
			lastMessageId,
			lastActivity: lastMessage?.timestamp ?? new Date(0),
			readByMe: dialog.readInboxMaxId,
			readByOthers: dialog.readOutboxMaxId,
			unreadCount: dialog.unreadCount,
			isMarkedUnread: dialog.unreadMark === true,
			isPinned: dialog.pinned === true,
			isArchived: dialog.folderId === ARCHIVE,
			mutedUntil: dialog.notifySettings.muteUntil,
		});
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
		const chat = this.chats.get(id);
		if (!chat) return false;
		this.chats.set(id, {...chat, ...changes});
		return true;
	}

	/** Takes note of a message that has just arrived. */
	public receive(message: Message): void {
		const chat = this.chats.get(message.threadId);
		if (!chat) return;
		const number = getNumber(message.id);
		if (number <= getNumber(chat.lastMessageId ?? '0')) return;

		const isToRead = !message.isOutgoing && number > chat.readByMe;
		this.chats.set(chat.id, {
			...chat,
			lastMessageId: message.id,
			lastActivity: message.timestamp,
			unreadCount: chat.unreadCount + (isToRead ? 1 : 0),
			// Who writes in a chat has read it
			...(message.isOutgoing && {
				readByMe: number,
				unreadCount: 0,
				isMarkedUnread: false,
			}),
		});
	}

	/** The last message was taken back: what is known now is the one before. */
	public forgetLast(
		id: string,
		messageIds: readonly string[],
		latest: Message | undefined,
	): void {
		if (messageIds.includes(this.chats.get(id)?.lastMessageId ?? '')) {
			this.change(id, {lastMessageId: latest?.id});
		}
	}

	/** Takes note of what was read here, until a message. */
	public read(id: string, messageId: string): void {
		const chat = this.chats.get(id);
		if (!chat) return;
		const number = getNumber(messageId);
		const isWhole = number >= getNumber(chat.lastMessageId ?? messageId);
		this.change(id, {
			readByMe: Math.max(chat.readByMe, number),
			isMarkedUnread: false,
			...(isWhole && {unreadCount: 0}),
		});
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
			chat.readByMe >= getNumber(messageId)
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
			seenAt: isAlone ? this.getSeenAt(chat) : undefined,
		};
	}

	/** In a group nobody can tell who has read: only for a single person */
	private getSeenAt(chat: Chat | undefined): Date | undefined {
		if (!chat?.readByOthers) return undefined;
		return this.options.getLatest(chat.id, chat.readByOthers)?.timestamp;
	}
}

export const toUser = ({id, name, username}: Contact): User => ({
	id,
	username: username ?? name,
	fullName: name,
});
