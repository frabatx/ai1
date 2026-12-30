import {getChatSettings} from '../utils/chat-settings.js';
import {remember} from '../utils/remember.js';
import type {Hub} from './hub.js';
import type {Inbox} from './inbox.js';
import type {Message, MessagePage} from './types.js';
import {getSettledIds} from './read-state.js';
import {receiveMessage} from './chat-updates.js';
import {catchUpMessages, mergeMessages} from './thread-utils.js';

/**
 * After this long a chat is asked for again when it is opened: not everything
 * that changes is told live, and the addresses of the photos stop working
 */
const MAX_AGE_MS = 30 * 60_000;
/** The ones opened longest ago are let go */
const MAX_CHATS = 50;
/** Never walk the whole inbox, even when it is very busy. */
const RECENT_CHATS = 3;
/** With more than these a chat starts again from its latest page */
const MAX_MESSAGES = 500;
/** Going back stops after these, for as long as nobody asks again */
const MAX_EMPTY_PAGES = 3;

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
	/** This page could be shown, but not verified in full. */
	readonly isIncomplete?: boolean;
	readonly checkedAt?: number;
	/** The request failed before we got any page to resume. */
	readonly retryCheck?: boolean;
	/** Those that came live while others before them could be missing */
	readonly loose?: ReadonlySet<string>;
};

type Edit = (messages: Message[]) => Message[];

/** A page on its way, and what changed since it was asked for */
type Request = {readonly threadId: string; readonly edits: Edit[]};

const noMessages: Message[] = [];

/**
 * The messages of the chats opened so far, only in memory. What arrives live
 * keeps them up to date also while another chat is open, so opening one again
 * asks for nothing. As with the inbox, the screen only shows what is here.
 */
export class History {
	private readonly chats = new Map<string, Chat>();
	private readonly requests = new Set<Request>();
	private readonly askedTimes = new Map<string, number>();
	private readonly leftAt = new Map<string, number>();
	private readonly checks = new Map<string, Promise<boolean>>();
	private readonly hub: Pick<Hub, 'getMessages'>;
	private readonly inbox: Inbox;
	/** The chat on screen, which can have as many as the user wants */
	private openId?: string;

	constructor(hub: Pick<Hub, 'getMessages'>, inbox: Inbox) {
		this.hub = hub;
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

	public isIncomplete(threadId: string): boolean {
		return this.chats.get(threadId)?.isIncomplete === true;
	}

	/** Whether something may be missing that nobody will tell. */
	public isBehind(threadId: string): boolean {
		const {messages = [], isOld = false} = this.chats.get(threadId) ?? {};
		return (
			isOld ||
			this.isIncomplete(threadId) ||
			this.inbox.readState.isBehind(threadId, messageId =>
				messages.some(({id}) => id === messageId),
			)
		);
	}

	/** Shows the latest messages of a chat, if they are here. */
	public open(threadId: string): void {
		const {messagesAtOnce} = getChatSettings();
		const chat = this.chats.get(threadId);
		if (this.openId !== threadId) this.close();
		this.openId = threadId;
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
							chat.isOld === true ||
							chat.messages.length > MAX_MESSAGES ||
							Date.now() - chat.loadedAt > MAX_AGE_MS,
					},
		);

		for (const oldest of this.chats.keys()) {
			if (this.chats.size <= MAX_CHATS) return;
			this.chats.delete(oldest);
		}
	}

	/** The chat on screen was left. */
	public close(): void {
		const threadId = this.openId;
		this.openId = undefined;
		if (threadId) {
			remember(this.leftAt, threadId, Date.now(), MAX_CHATS);
			this.limit(threadId);
		}
	}

	/** Most recently opened first. A background load never renews a visit. */
	public nextCheck(
		matches: (id: string) => boolean,
		interval: number,
		now = Date.now(),
	): string | undefined {
		if (this.checks.size > 0) return undefined;
		let remaining = RECENT_CHATS;
		for (const [id, chat] of [...this.chats].reverse()) {
			if (
				!matches(id) ||
				chat.askedAt === undefined ||
				chat.messages.length === 0
			)
				continue;
			if (id !== this.openId && now - (this.leftAt.get(id) ?? 0) >= MAX_AGE_MS)
				continue;
			if (remaining-- === 0) break;
			if (now - this.getAskedTime(id) < interval) continue;
			if ([...this.requests].some(request => request.threadId === id)) continue;
			return id;
		}

		return undefined;
	}

	public isChecking(threadId: string): boolean {
		return this.checks.has(threadId);
	}

	public getCheckedTime(threadId: string): number | undefined {
		return this.chats.get(threadId)?.checkedAt;
	}

	/** When its latest messages were asked for the last time, if they were. */
	public getAskedTime(threadId: string): number {
		return this.askedTimes.get(threadId) ?? 0;
	}

	/** Something came that is not here: the last ones can have come after it. */
	public noteIncomplete(threadId: string): void {
		const {readState} = this.inbox;
		readState.noteIncomplete(threadId);
		const chat = this.chats.get(threadId);
		if (!chat) return;
		const loose = new Set([
			...(chat.loose ?? []),
			...readState.getRecentIds(threadId),
		]);
		this.chats.set(threadId, {...chat, loose});
	}

	/** Asks for its latest messages, and says whether some were not here. */
	public async load(threadId: string, recheck = false): Promise<boolean> {
		const pending = this.checks.get(threadId);
		if (pending) return pending;
		if (!recheck && !this.chats.get(threadId)?.retryCheck)
			return this.loadPage(threadId, false);

		const check = this.loadPage(threadId, true);
		this.checks.set(threadId, check);
		try {
			return await check;
		} catch (error) {
			// A cached page cannot clear a failed check. Keep receipts on hold
			// and ask the service again when the next retry is due.
			const chat = this.chats.get(threadId);
			if (chat)
				this.chats.set(threadId, {
					...chat,
					isIncomplete: true,
					retryCheck: true,
				});
			throw error;
		} finally {
			this.checks.delete(threadId);
		}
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
		for (let count = 0; count < MAX_EMPTY_PAGES; count++) {
			const {cursor} = this.chats.get(threadId) ?? {};
			if (!cursor) return;

			// eslint-disable-next-line no-await-in-loop -- each starts from the one before
			const page = await this.ask(threadId, cursor);
			if (page.isIncomplete)
				throw new Error('Some older messages could not be loaded. Try again.');
			const latest = this.chats.get(threadId);
			// It may have started again from the latest page meanwhile
			if (latest?.cursor !== cursor) return;

			const updated = mergeMessages(page.messages, latest.messages);
			const hasMore = updated.length > latest.messages.length;
			const isAllShown = latest.shown.length === latest.messages.length;
			this.chats.set(threadId, {
				...latest,
				messages: updated,
				shown: isAllShown ? updated : latest.shown,
				cursor: hasMore || page.cursor !== cursor ? page.cursor : undefined,
			});
			// All that it had may have been taken back
			if (hasMore) return;
		}
	}

	public getMessage(threadId: string, messageId: string): Message | undefined {
		return this.chats.get(threadId)?.messages.find(({id}) => id === messageId);
	}

	/** Puts what has just come live in its chat, if the others are here. */
	public receive(message: Message): void {
		const {id, threadId} = message;
		const chat = this.chats.get(threadId);
		if (!chat) return;
		if (this.isBehind(threadId)) {
			const loose = new Set(chat.loose).add(id);
			this.chats.set(threadId, {...chat, loose});
		}

		this.change(threadId, messages => receiveMessage(messages, message));
		if (threadId !== this.openId) this.limit(threadId);
	}

	/**
	 * Changes something that was already told, such as a text corrected, also in
	 * the pages on their way: they can still have it as it was.
	 */
	public edit(threadId: string, update: Edit): void {
		for (const request of this.requests) {
			if (request.threadId === threadId) request.edits.push(update);
		}

		this.change(threadId, update);
	}

	/** Changes the messages of a chat, if they are here. */
	public change(threadId: string, update: Edit): void {
		const chat = this.chats.get(threadId);
		if (!chat) return;
		const messages = update(chat.messages);
		if (messages !== chat.messages) this.update(chat, threadId, messages);
	}

	private async loadPage(threadId: string, recheck: boolean): Promise<boolean> {
		const askedAt = this.inbox.now();
		remember(this.askedTimes, threadId, Date.now());
		const before = getSettledIds(this.chats.get(threadId)?.messages ?? []);
		let page = await this.ask(threadId, undefined, recheck);
		// With nothing on screen nobody can scroll to ask for the next page
		for (let count = 1; count < MAX_EMPTY_PAGES; count++) {
			if (page.messages.length > 0 || !page.cursor || page.isIncomplete) break;
			// eslint-disable-next-line no-await-in-loop -- each page says where to start
			const older = await this.ask(threadId, page.cursor);
			page = {
				...older,
				activity: page.activity ?? older.activity,
				isRequest: page.isRequest ?? older.isRequest,
				cursor: older.cursor === page.cursor ? undefined : older.cursor,
			};
		}

		const chat = this.chats.get(threadId);
		// An earlier question can be answered after a later one
		if (!chat || (chat.askedAt ?? 0) > askedAt) return false;

		const {messages: latest, cursor} = page;
		const known = new Set(chat.messages.map(({id}) => id));
		if (page.isIncomplete) {
			// A partial answer neither proves a deletion nor settles a read receipt.
			this.inbox.readState.noteIncomplete(threadId);
			this.update(
				{
					...chat,
					askedAt,
					isIncomplete: true,
					retryCheck: false,
					cursor: chat.cursor ?? cursor,
					loadedAt: chat.loadedAt || Date.now(),
				},
				threadId,
				mergeMessages(chat.messages, latest),
			);
			return latest.some(({id}) => !known.has(id));
		}

		this.inbox.addPage(threadId, page, askedAt);
		const {messages, hasGap} = catchUpMessages(chat.messages, latest, {
			before,
			loose: chat.loose,
			isWhole: !cursor,
		});
		const inPage = new Set(latest.map(({id}) => id));
		if (
			hasGap ||
			chat.askedAt === undefined ||
			chat.isOld === true ||
			chat.isIncomplete === true
		) {
			// It starts again from this page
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
			this.update({...chat, askedAt, isIncomplete: false}, threadId, messages);
		}

		// All that is before the end of the page is here now
		const isBehind = this.isBehind(threadId);
		const loose = [...(chat.loose ?? [])].filter(id => !inPage.has(id));
		this.chats.set(threadId, {
			...this.chats.get(threadId)!,
			checkedAt: page.wasChecked ? Date.now() : chat.checkedAt,
			retryCheck: false,
			loose: isBehind && loose.length > 0 ? new Set(loose) : undefined,
		});
		return latest.some(({id}) => !known.has(id));
	}

	/** One with too many is asked for again when it is opened. */
	private limit(threadId: string): void {
		const {messages = []} = this.chats.get(threadId) ?? {};
		if (messages.length > MAX_MESSAGES) this.chats.delete(threadId);
	}

	private async ask(
		threadId: string,
		cursor?: string,
		recheck = false,
	): Promise<MessagePage> {
		const request: Request = {threadId, edits: []};
		this.requests.add(request);
		try {
			const page = await this.hub.getMessages(threadId, {
				cursor,
				...(recheck ? {recheck} : {}),
				limit: getChatSettings().messagesAtOnce,
			});
			let {messages} = page;
			for (const update of request.edits) messages = update(messages);
			return {...page, messages};
		} finally {
			this.requests.delete(request);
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
