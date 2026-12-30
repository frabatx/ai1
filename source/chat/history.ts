import {getChatSettings} from '../utils/chat-settings.js';
import type {Connector} from './connector.js';
import type {Inbox} from './inbox.js';
import type {Message} from './types.js';
import {getSettledIds} from './read-state.js';
import {catchUpMessages, mergeMessages} from './thread-utils.js';

/**
 * After this long a chat is asked for again when it is opened: not everything
 * that changes is told live, and the addresses of the photos stop working
 */
const MAX_AGE_MS = 30 * 60_000;
/** The ones opened longest ago are let go */
const MAX_CHATS = 50;

type Chat = {
	/** All that is here, oldest first */
	readonly messages: Message[];
	/** Those on screen: the last ones */
	readonly shown: Message[];
	/** Where those that are not here start; missing when there are no more */
	readonly cursor?: string;
	/** The `now()` of when its latest page was asked for; missing without one */
	readonly askedAt?: number;
	/** The time when the oldest of its pages came */
	readonly loadedAt: number;
	/** Whether it was opened after too long: a new page takes its place */
	readonly isOld?: boolean;
};

const noMessages: Message[] = [];

/**
 * The messages of the chats opened so far, only in memory. What arrives live
 * keeps them up to date also while another chat is open, so opening one again
 * asks for nothing. As with the inbox, the screen only shows what is here.
 */
export class History {
	private readonly chats = new Map<string, Chat>();
	/** When something of a chat was told to be missing */
	private readonly expiredAt = new Map<string, number>();
	private readonly connector: Pick<Connector, 'getMessages'>;
	private readonly inbox: Inbox;

	constructor(connector: Pick<Connector, 'getMessages'>, inbox: Inbox) {
		this.connector = connector;
		this.inbox = inbox;
	}

	/** Those to show: always the same array until something changes. */
	public getShown(threadId: string | undefined): Message[] {
		return this.chats.get(threadId ?? '')?.shown ?? noMessages;
	}

	/** Whether its latest messages are here, even if not up to date. */
	public isLoaded(threadId: string): boolean {
		return this.chats.get(threadId)?.askedAt !== undefined;
	}

	/** Whether something may be missing that nobody will tell. */
	public isBehind(threadId: string): boolean {
		const {askedAt = 0, isOld = false} = this.chats.get(threadId) ?? {};
		return (
			isOld ||
			askedAt <= (this.expiredAt.get(threadId) ?? 0) ||
			this.inbox.readState.isBehind(threadId)
		);
	}

	/** Shows the latest messages of a chat, if they are here. */
	public open(threadId: string): void {
		const {messagesAtOnce} = getChatSettings();
		const chat = this.chats.get(threadId);
		this.chats.delete(threadId);
		// Without its latest page, what came live is only a part of it
		this.chats.set(
			threadId,
			chat?.askedAt === undefined
				? {messages: [], shown: [], loadedAt: 0}
				: {
						...chat,
						shown: chat.messages.slice(-messagesAtOnce),
						isOld:
							chat.isOld === true || Date.now() - chat.loadedAt > MAX_AGE_MS,
					},
		);

		for (const oldest of this.chats.keys()) {
			if (this.chats.size <= MAX_CHATS) return;
			this.chats.delete(oldest);
		}
	}

	/** Asks for its latest messages, and says whether some were not here. */
	public async load(threadId: string): Promise<boolean> {
		const askedAt = this.inbox.now();
		const before = getSettledIds(this.chats.get(threadId)?.messages ?? []);
		const page = await this.connector.getMessages(threadId, {
			limit: getChatSettings().messagesAtOnce,
		});
		const chat = this.chats.get(threadId);
		// An earlier question can be answered after a later one
		if (!chat || (chat.askedAt ?? 0) > askedAt) return false;

		this.inbox.addPage(threadId, page, askedAt);
		const {messages: latest, cursor} = page;
		const known = new Set(chat.messages.map(({id}) => id));
		const {messages, hasGap} = catchUpMessages(chat.messages, latest, {
			before,
			isWhole: !cursor,
		});
		if (hasGap || chat.askedAt === undefined || chat.isOld) {
			// It starts again from this page
			const inPage = new Set(latest.map(({id}) => id));
			const start = messages.findIndex(({id}) => inPage.has(id));
			const renewed = messages.slice(Math.max(0, start));
			this.chats.set(threadId, {
				messages: renewed,
				shown: renewed,
				cursor,
				askedAt,
				loadedAt: Date.now(),
			});
		} else {
			this.update({...chat, askedAt}, threadId, messages);
		}

		return latest.some(({id}) => !known.has(id));
	}

	/** Shows older messages, if there are some here, and says whether it did. */
	public showOlder(threadId: string): boolean {
		const chat = this.chats.get(threadId);
		if (!chat || chat.shown.length === chat.messages.length) return false;

		const count = chat.shown.length + getChatSettings().messagesAtOnce;
		this.chats.set(threadId, {...chat, shown: chat.messages.slice(-count)});
		return true;
	}

	/** Whether older messages have to be asked for. */
	public hasOlder(threadId: string): boolean {
		return this.chats.get(threadId)?.cursor !== undefined;
	}

	/** Asks for the messages before those that are here. */
	public async loadOlder(threadId: string): Promise<void> {
		const {cursor} = this.chats.get(threadId) ?? {};
		if (!cursor) return;

		const page = await this.connector.getMessages(threadId, {
			cursor,
			limit: getChatSettings().messagesAtOnce,
		});
		const latest = this.chats.get(threadId);
		// It may have started again from the latest page meanwhile
		if (latest?.cursor !== cursor) return;

		const updated = mergeMessages(page.messages, latest.messages);
		const isStart = updated.length === latest.messages.length;
		const isAllShown = latest.shown.length === latest.messages.length;
		this.chats.set(threadId, {
			...latest,
			messages: updated,
			shown: isAllShown ? updated : latest.shown,
			cursor: isStart ? undefined : page.cursor,
		});
	}

	public getMessage(threadId: string, messageId: string): Message | undefined {
		return this.chats.get(threadId)?.messages.find(({id}) => id === messageId);
	}

	/** Changes the messages of a chat, if they are here. */
	public change(
		threadId: string,
		update: (messages: Message[]) => Message[],
	): void {
		const chat = this.chats.get(threadId);
		if (!chat) return;
		const messages = update(chat.messages);
		if (messages !== chat.messages) this.update(chat, threadId, messages);
	}

	/** Something of a chat did not come: it is asked for when it is opened. */
	public expire(threadId: string): void {
		if (this.chats.has(threadId)) {
			this.expiredAt.set(threadId, this.inbox.now());
		}
	}

	/** Puts other messages in a chat, showing them from the same one on. */
	private update(chat: Chat, threadId: string, messages: Message[]): void {
		const hiddenCount = chat.messages.length - chat.shown.length;
		const start = messages.findIndex(({id}) => id === chat.shown[0]?.id);
		this.chats.set(threadId, {
			...chat,
			messages,
			// The first one may be what is no longer there
			shown:
				hiddenCount === 0
					? messages
					: messages.slice(start === -1 ? hiddenCount : start),
		});
	}
}
