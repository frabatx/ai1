import {remember} from '../utils/remember.js';
import type {Message, Thread} from './types.js';
import {getMicroseconds, isHidden} from './thread-utils.js';

// For this long the answers can still be as things were before a change
export const SETTLE_MS = 60_000;

/** What a page asked for now must have, if it is still there. */
export const getSettledIds = (messages: Message[]): ReadonlySet<string> =>
	new Set(
		messages
			// The latest can take a while to be there
			.filter(({timestamp}) => Date.now() - timestamp.getTime() > SETTLE_MS)
			.map(({id}) => id),
	);

/** What has to be known of a message, and nothing of what it says */
type Item = {
	readonly id: string;
	/** In microseconds */
	readonly time: number;
	readonly isHidden: boolean;
};

type News = Item & {
	/** Where it was first told, or `page` once it is in one */
	origin: 'page' | 'live' | 'list';
	/** The `now()` of the question, if it was in an answer, and of when it came */
	readonly askedAt: number;
	readonly arrivedAt: number;
	readonly clock: number;
};

type Chat = {
	/** What the others wrote or did that was not read yet, by its id */
	readonly unread: Map<string, News>;
	/** When it was put among those to read without anything new */
	marked?: {readonly at: number; readonly clock: number};
	/** The last thing the service told of it, whoever did it */
	latest?: Item;
	/** When the list was asked for what is known of it */
	listedAt: number;
	/** The last thing in the list, if that was asked for after the page */
	listed?: Item;
	/** The newest page of messages: when it was asked for, and its last time */
	page?: {readonly askedAt: number; readonly end: number};
};

/** What to tell the sender: read until `item`, which takes in `itemIds` too */
export type Receipt = {readonly item: Item; readonly itemIds: string[]};

type Send = (
	threadId: string,
	itemId: string,
	isLive: boolean,
) => Promise<void>;

const toItem = (message: Message): Item => ({
	id: message.id,
	time: getMicroseconds(message),
	isHidden: isHidden(message),
});

const getLatest = (first: Item | undefined, second: Item): Item =>
	first && first.time > second.time ? first : second;

/** Whether an answer asked for at `askedAt` surely knows of something. */
const isSettled = (news: News, askedAt: number) =>
	news.arrivedAt < askedAt && Date.now() - news.clock > SETTLE_MS;

/**
 * The list tells only the last thing: a newer page can have the others. One
 * that does not get to it is an old answer, but for likes, which no page has.
 */
const isAfterPage = (news: News, page: {askedAt: number; end: number}) =>
	news.origin === 'list' &&
	(news.arrivedAt > page.askedAt || (!news.isHidden && news.time > page.end));

/**
 * Which chats are to read, and why. The list, the pages of messages and the
 * live connection tell it at different times, and each can be late: this is the
 * only place that puts them together.
 */
export class ReadState {
	private readonly chats = new Map<string, Chat>();
	/** Ids seen in the list or in a page, and those that came live */
	private readonly told = new Map<string, true>();
	private readonly received = new Map<string, true>();
	/** When each item was marked from here */
	private readonly seenAt = new Map<string, number>();
	private readonly pending = new Map<string, Promise<void>>();
	private readonly send: Send;
	private readonly getServiceId: (threadId: string) => string;
	private moment = 0;
	/** Up to when a service may have missed something: always, while dropped */
	private readonly interruptedAt = new Map<string, number>();
	/** The same for a single chat, by its id */
	private readonly incompleteAt = new Map<string, number>();

	constructor(send: Send, getServiceId: (threadId: string) => string) {
		this.send = send;
		this.getServiceId = getServiceId;
	}

	/** Goes up at every call: tells what came before what, not at what time. */
	public now(): number {
		return ++this.moment;
	}

	public isUnread(threadId: string): boolean {
		const chat = this.chats.get(threadId);
		return (
			chat !== undefined && (chat.unread.size > 0 || chat.marked !== undefined)
		);
	}

	public wasReceived(itemId: string): boolean {
		return this.received.has(itemId);
	}

	/** A live connection dropped: what still comes may not follow a page. */
	public interrupt(serviceId: string): void {
		this.interruptedAt.set(serviceId, Infinity);
	}

	/** The live connection is back: a page asked for from now on has it all. */
	public resume(serviceId: string): void {
		this.interruptedAt.set(serviceId, this.now());
	}

	/** Something of a chat did not come: only a page asked for now can have it. */
	public noteIncomplete(threadId: string): void {
		this.incompleteAt.set(threadId, this.now());
	}

	/**
	 * Whether only a new page can tell what the user has not seen yet.
	 *
	 * @param isHere whether the messages that are here have the one with that id
	 */
	public isBehind(
		threadId: string,
		isHere: (messageId: string) => boolean,
	): boolean {
		const chat = this.chats.get(threadId);
		if (!chat?.page) return false;

		const {page, unread, listed} = chat;
		return (
			page.askedAt < this.getInterruptedAt(threadId) ||
			[...unread.values()].some(news => isAfterPage(news, page)) ||
			// Such as something written from the phone
			(listed !== undefined && listed.time > page.end && !isHere(listed.id))
		);
	}

	/** The same chats, each with what is known here. */
	public apply(threads: Thread[]): Thread[] {
		return threads.map(thread => {
			const unread = this.chats.has(thread.id)
				? this.isUnread(thread.id)
				: thread.unread;
			return unread === thread.unread ? thread : {...thread, unread};
		});
	}

	/** @param askedAt the `now()` of when they were asked for */
	public addThreads(threads: Thread[], askedAt: number): void {
		for (const thread of threads) this.addThread(thread, askedAt);
	}

	/**
	 * Takes note of the latest page of a chat, which can have news.
	 *
	 * @param isWhole whether there is nothing before it
	 */
	public addPage(
		threadId: string,
		messages: Message[],
		{askedAt, isWhole}: {askedAt: number; isWhole: boolean},
	): void {
		const chat = this.getChat(threadId);
		const items = messages.map(message => toItem(message));
		// The list tells only the last thing: more can have come before it
		const last = chat.latest?.time ?? -Infinity;
		const end = this.isUnread(threadId) ? (chat.page?.end ?? last) : last;
		for (const [index, item] of items.entries()) {
			const known = chat.unread.get(item.id);
			const isNew = !this.told.has(item.id) && !this.received.has(item.id);
			if (known) known.origin = 'page';
			else if (isNew && item.time > Math.min(last, end)) {
				this.addItem(chat, messages[index]!, 'page', askedAt);
			}
		}

		// All that a chat has is in its pages, but for likes and the like. What
		// is no longer there was taken back by who wrote it
		const ids = new Set(items.map(({id}) => id));
		const start = isWhole
			? -Infinity
			: Math.min(...items.map(({time}) => time));
		// Unless the page is an old one: then it lacks also what has just come
		const pageEnd = Math.max(...items.map(({time}) => time));
		const isAfterEnd = (news: News) => !news.isHidden && news.time > pageEnd;
		const isOld = [...chat.unread.values()].some(
			news => isAfterEnd(news) && !isSettled(news, askedAt),
		);
		for (const [id, news] of chat.unread) {
			const isExpected =
				!news.isHidden && news.time >= start && !(isOld && isAfterEnd(news));
			if (isExpected && !ids.has(id) && isSettled(news, askedAt)) {
				chat.unread.delete(id);
			}
		}

		for (const item of items) {
			remember(this.told, item.id, true);
			chat.latest = getLatest(chat.latest, item);
		}

		if (!chat.page || chat.page.askedAt < askedAt) {
			chat.page = {askedAt, end: pageEnd};
			if (chat.listedAt < askedAt) chat.listed = undefined;
		}
	}

	/** Takes note of what comes live, and says whether the user should know. */
	public receive(message: Message): boolean {
		const {id} = message;
		const chat = this.getChat(message.threadId);
		const isRepeated = this.received.has(id);
		if (!isRepeated && !this.told.has(id)) this.addItem(chat, message, 'live');
		remember(this.received, id, true);
		chat.latest = getLatest(chat.latest, toItem(message));
		return !isRepeated && chat.unread.has(id);
	}

	/** Takes note of what was taken back: there is nothing to read anymore. */
	public remove(threadId: string, itemIds: readonly string[]): void {
		const chat = this.getChat(threadId);
		for (const id of itemIds) chat.unread.delete(id);
		if (itemIds.includes(chat.latest?.id ?? '')) chat.latest = undefined;
		if (itemIds.includes(chat.listed?.id ?? '')) chat.listed = undefined;
	}

	public markUnread(threadId: string): void {
		this.getChat(threadId).marked = {at: this.now(), clock: Date.now()};
	}

	/**
	 * What to mark so that a chat is read.
	 *
	 * @param messages those the user has in front. What may not be among them
	 * stays to read, with everything after it; without them the whole chat is read
	 */
	public getReceipt(
		threadId: string,
		messages?: Message[],
	): Receipt | undefined {
		const chat = this.chats.get(threadId);
		if (!chat || !this.isUnread(threadId)) return undefined;

		const shown = messages
			?.filter(({delivery}) => !delivery)
			.map(message => toItem(message));
		const isReadable = shown
			? this.makeFilter(chat, shown, this.getInterruptedAt(threadId))
			: () => true;
		const news = [...chat.unread.values()].filter(item => isReadable(item));
		if (news.length === 0 && !chat.marked) return undefined;

		const others = shown ?? (chat.latest ? [chat.latest] : []);
		const items = [...others.filter(item => isReadable(item)), ...news];
		let last: Item | undefined;
		for (const item of items) last = getLatest(last, item);
		return last && {item: last, itemIds: items.map(({id}) => id)};
	}

	/**
	 * Tells the service, and so the sender: once, even when it is asked twice at
	 * the same time.
	 */
	public async mark(
		threadId: string,
		receipt: Receipt,
		isLive = false,
	): Promise<void> {
		const chat = this.getChat(threadId);
		const isUseful =
			chat.marked !== undefined ||
			receipt.itemIds.some(id => chat.unread.has(id));
		if (!isUseful) return;

		const {id} = receipt.item;
		let sending = this.pending.get(id);
		if (!sending) {
			sending = this.sendReceipt(threadId, receipt, isLive);
			this.pending.set(id, sending);
		}

		try {
			await sending;
		} finally {
			this.pending.delete(id);
		}
	}

	private async sendReceipt(
		threadId: string,
		{item, itemIds}: Receipt,
		isLive: boolean,
	): Promise<void> {
		const sentAt = this.now();
		await this.send(threadId, item.id, isLive);

		// What came in the meantime is still to read
		const chat = this.getChat(threadId);
		for (const id of itemIds) {
			remember(this.seenAt, id, Date.now());
			chat.unread.delete(id);
		}

		if (chat.marked && chat.marked.at < sentAt) chat.marked = undefined;
	}

	/**
	 * Marking something marks all that came before it: this tells what has
	 * nothing before it that the user may not have in front.
	 */
	private makeFilter(
		{page, unread}: Chat,
		shown: Item[],
		interruptedAt: number,
	): (item: Item) => boolean {
		if (!page) return () => false;

		const ids = new Set(shown.map(({id}) => id));
		const missing = [...unread.values()].filter(
			item => (!item.isHidden && !ids.has(item.id)) || isAfterPage(item, page),
		);
		const start = Math.min(...missing.map(({time}) => time));
		if (page.askedAt > interruptedAt) return ({time}) => time < start;

		// The page has all that came before what was already known then
		const known = [...unread.values()].filter(
			({arrivedAt}) => arrivedAt < page.askedAt,
		);
		const end = Math.max(page.end, ...known.map(({time}) => time));
		return ({time}) => time < start && time <= end;
	}

	private addThread(
		{id, unread, lastMessage, isMarkedUnread}: Thread,
		askedAt: number,
	): void {
		const chat = this.getChat(id);
		// A newer answer came first
		if (askedAt < chat.listedAt) return;

		chat.listedAt = askedAt;
		const last = lastMessage && toItem(lastMessage);
		if (unread) {
			const seenAt = last && this.seenAt.get(last.id);
			// Only the phone can have put it back, and not at the same time
			const isOld =
				seenAt !== undefined &&
				(!isMarkedUnread || Date.now() - seenAt < SETTLE_MS);
			if (seenAt === undefined && lastMessage && !lastMessage.isOutgoing) {
				this.addItem(chat, lastMessage, 'list', askedAt);
			} else if (!isOld) {
				chat.marked ??= {at: askedAt, clock: 0};
			}
		} else {
			// Read, here or on the phone, but for what the list does not know yet
			for (const [itemId, news] of chat.unread) {
				const isKnown = last !== undefined && news.time <= last.time;
				if (isKnown ? news.askedAt < askedAt : isSettled(news, askedAt)) {
					chat.unread.delete(itemId);
				}
			}

			const {marked} = chat;
			const isKnown = marked && Date.now() - marked.clock > SETTLE_MS;
			if (isKnown && marked.at < askedAt) chat.marked = undefined;
		}

		if (last) {
			remember(this.told, last.id, true);
			chat.latest = getLatest(chat.latest, last);
			const isInPage = chat.page !== undefined && askedAt < chat.page.askedAt;
			chat.listed = isInPage || last.isHidden ? undefined : last;
		}
	}

	private addItem(
		chat: Chat,
		message: Message,
		origin: News['origin'],
		askedAt?: number,
	): void {
		const {id, isOutgoing} = message;
		if (isOutgoing || this.seenAt.has(id) || chat.unread.has(id)) return;

		const arrivedAt = this.now();
		chat.unread.set(id, {
			...toItem(message),
			origin,
			askedAt: askedAt ?? arrivedAt,
			arrivedAt,
			clock: Date.now(),
		});
	}

	private getInterruptedAt(threadId: string): number {
		return Math.max(
			this.interruptedAt.get(this.getServiceId(threadId)) ?? 0,
			this.incompleteAt.get(threadId) ?? 0,
		);
	}

	private getChat(threadId: string): Chat {
		const chat = this.chats.get(threadId) ?? {unread: new Map(), listedAt: 0};
		this.chats.set(threadId, chat);
		return chat;
	}
}
