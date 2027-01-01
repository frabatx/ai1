import {remember} from '../utils/remember.js';
import type {Message, Thread} from './types.js';
import {getMicroseconds, isHidden} from './thread-utils.js';

// For this long the answers can still be as things were before a change
export const SETTLE_MS = 60_000;
// An event that says too little comes together with what it is about
const SAME_NEWS_MS = 1000;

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

type Notice = {
	readonly threadId: string;
	threadInfo?: Message['threadInfo'];
};

type News = Item & {
	/** Where it was first told, or `page` once it is in one */
	origin: 'page' | 'live' | 'list';
	/** The `now()` of the question, if it was in an answer, and of when it came */
	readonly askedAt: number;
	readonly arrivedAt: number;
	readonly clock: number;
};

/** Something told in the last minute: a page asked for now can still lack it */
type Recent = Item & Pick<News, 'arrivedAt' | 'clock'>;

type Chat = {
	/** What the others wrote or did that was not read yet, by its id */
	readonly unread: Map<string, News>;
	/** When it was put among those to read without anything new */
	marked?: {
		readonly at: number;
		readonly clock: number;
		/** A stale preview that may turn out to be our own reply. */
		readonly staleReplyId?: string;
	};
	/** The last thing the service told of it, whoever did it */
	latest?: Item;
	/** When the receipt for all known unread messages was confirmed. */
	readAt?: number;
	/** When the list was asked for what is known of it */
	listedAt: number;
	/** Previews that may have a gap before them, until a page catches up. */
	readonly listed: Map<string, number>;
	/**
	 * The newest page with all that was there: when it was asked for, and its
	 * last time
	 */
	page?: {readonly askedAt: number; readonly end: number};
	recent: Recent[];
	/**
	 * When something came without saying what, until a page has it. It can go
	 * before whatever comes meanwhile: `at` is when the last of those came
	 */
	incomplete?: {
		readonly notedAt: number;
		readonly at: number;
		readonly clock: number;
	};
};

/** What to tell the sender: read until `item`, which takes in `itemIds` too */
export type Receipt = {
	readonly item: Item;
	readonly itemIds: string[];
	/** A later manual unread mark must survive a slow reply. */
	readonly markedAt?: number;
};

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

const isLongAgo = ({clock}: {clock: number}) => Date.now() - clock > SETTLE_MS;

/** Whether an answer asked for at `askedAt` surely knows of something. */
const isSettled = (news: News, askedAt: number) =>
	news.arrivedAt < askedAt && isLongAgo(news);

/**
 * The list tells only the last thing: a newer page can have the others. One
 * that does not get to it is an old answer, but for likes, which no page has.
 */
const isAfterPage = (news: News, page: {askedAt: number; end: number}) =>
	news.origin === 'list' &&
	(news.arrivedAt > page.askedAt || (!news.isHidden && news.time > page.end));

function hasNewerPreview(
	listed: ReadonlyMap<string, number>,
	end: number,
): boolean {
	for (const time of listed.values()) {
		if (time > end) return true;
	}

	return false;
}

/**
 * Which chats are to read, and why. The list, the pages of messages and the
 * live connection tell it at different times, and each can be late: this is the
 * only place that puts them together.
 */
export class ReadState {
	private readonly chats = new Map<string, Chat>();
	/** A subset of unread messages, by message id in order of arrival. */
	private readonly notices = new Map<string, Notice>();
	/** Ids seen in the list or in a page, and when */
	private readonly told = new Map<string, number>();
	/** Messages received live or confirmed by our own outbox. */
	private readonly delivered = new Map<
		string,
		{clock: number; isLocal: boolean}
	>();

	/** When each item was marked from here */
	private readonly seenAt = new Map<string, number>();
	private readonly pending = new Map<string, Promise<void>>();
	private readonly send: Send;
	private readonly getServiceId: (threadId: string) => string;
	private moment = 0;
	/** Up to when a service may have missed something: always, while dropped */
	private readonly interruptedAt = new Map<string, number>();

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

	public announce({threadId, id, threadInfo}: Message): void {
		if (this.chats.get(threadId)?.unread.has(id)) {
			this.notices.set(id, {threadId, threadInfo});
		}
	}

	public dismissNotices(threadId: string): void {
		const chat = this.chats.get(threadId);
		if (!chat) return;
		for (const id of chat.unread.keys()) this.notices.delete(id);
	}

	/** Recompute the order too if the latest message was taken back. */
	public getNotices(): Array<Notice & {count: number}> {
		const grouped = new Map<string, Notice & {count: number}>();
		for (const notice of this.notices.values()) {
			const {threadId} = notice;
			const count = (grouped.get(threadId)?.count ?? 0) + 1;
			grouped.delete(threadId);
			grouped.set(threadId, {...notice, count});
		}

		return [...grouped.values()];
	}

	/**
	 * The list can show our own reply before the send returns its id.
	 * That preview alone is no evidence of a gap. Keep every other one.
	 * @returns whether the list still needs the local copy
	 */
	public noteSent({threadId, id}: Message): boolean {
		const chat = this.getChat(threadId);
		chat.listed.delete(id);
		if (chat.marked?.staleReplyId === id) chat.marked = undefined;
		const known = this.delivered.has(id);
		this.noteDelivery(id, true);
		return !known;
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
		const chat = this.getChat(threadId);
		const at = this.now();
		chat.incomplete = {notedAt: at, at, clock: Date.now()};
	}

	/** What came in the last minute, and no page has yet. */
	public getRecentIds(threadId: string): string[] {
		return this.getRecent(this.getChat(threadId)).map(({id}) => id);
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
			// Its live copy says nothing of what came before it
			hasNewerPreview(listed, page.end) ||
			[...unread.values()].some(
				({id, time, isHidden}) => !isHidden && time > page.end && !isHere(id),
			)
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
			const isNew = !this.told.has(item.id) && !this.delivered.has(item.id);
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
				this.removeUnread(chat, id);
			}
		}

		this.changePage(chat, items, {askedAt, end: pageEnd});
		for (const item of items) {
			this.noteTold(item.id);
			chat.latest = getLatest(chat.latest, item);
		}
	}

	/** Takes note of what comes live, and says whether the user should know. */
	public receive(message: Message): boolean {
		const {id} = message;
		const chat = this.getChat(message.threadId);
		const isRepeated = this.delivered.has(id);
		if (!isRepeated && !this.told.has(id)) {
			// What did not come whole can still be before this
			const {incomplete} = chat;
			if (incomplete && !isLongAgo(incomplete)) {
				chat.incomplete = {...incomplete, at: this.now()};
			}

			this.addRecent(chat, toItem(message));
			this.addItem(chat, message, 'live');
		}

		this.noteDelivery(id, false);
		chat.latest = getLatest(chat.latest, toItem(message));
		return !isRepeated && chat.unread.has(id);
	}

	/** Takes note of what was taken back: there is nothing to read anymore. */
	public remove(threadId: string, itemIds: readonly string[]): void {
		const chat = this.getChat(threadId);
		for (const id of itemIds) {
			this.removeUnread(chat, id);
			chat.listed.delete(id);
		}

		chat.recent = chat.recent.filter(({id}) => !itemIds.includes(id));
		if (itemIds.includes(chat.latest?.id ?? '')) chat.latest = undefined;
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
		return (
			last && {
				item: last,
				itemIds: items.map(({id}) => id),
				markedAt: chat.marked?.at,
			}
		);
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
			this.removeUnread(chat, id);
		}

		if (chat.marked && chat.marked.at < sentAt) chat.marked = undefined;
		if (!this.isUnread(threadId)) chat.readAt = this.now();
	}

	/**
	 * Marking something marks all that came before it: this tells what has
	 * nothing before it that the user may not have in front.
	 */
	private makeFilter(
		{page, unread, listed}: Chat,
		shown: Item[],
		interruptedAt: number,
	): (item: Item) => boolean {
		if (!page) return () => false;

		const ids = new Set(shown.map(({id}) => id));
		const missing = [...unread.values()].filter(
			item => (!item.isHidden && !ids.has(item.id)) || isAfterPage(item, page),
		);
		const start = Math.min(...missing.map(({time}) => time));
		// The list tells of something else, and there can be more before it
		if (hasNewerPreview(listed, page.end)) {
			return ({time}) => time < start && time <= page.end;
		}

		if (page.askedAt > interruptedAt) return ({time}) => time < start;

		// The page has all that came before what was already known then
		const known = [...unread.values()].filter(
			({arrivedAt}) => arrivedAt < page.askedAt,
		);
		const end = Math.max(page.end, ...known.map(({time}) => time));
		return ({time}) => time < start && time <= end;
	}

	/** From now on a chat has all that is before the end of a page. */
	private changePage(
		chat: Chat,
		items: Item[],
		latest: {readonly askedAt: number; readonly end: number},
	): void {
		const {page, incomplete} = chat;
		const {askedAt, end} = latest;
		if (page && page.askedAt >= askedAt) return;

		const ids = new Set(items.map(({id}) => id));
		const isMissing = ({id, time}: Item) => time > end && !ids.has(id);
		const known = this.getRecent(chat).filter(
			({arrivedAt}) => arrivedAt < askedAt,
		);
		if (known.some(item => isMissing(item))) {
			// It lacks what was already here, and who knows what else: it only tells
			// what there is until its end
			chat.page = {
				askedAt: page?.askedAt ?? -1,
				end: Math.max(page?.end ?? -Infinity, end),
			};
			return;
		}

		if (incomplete) {
			const isHere =
				incomplete.notedAt < askedAt &&
				items.some(
					item =>
						item.time > (page?.end ?? -Infinity) &&
						!this.wasToldBefore(item, incomplete),
				);
			const isLost = incomplete.at < askedAt && isLongAgo(incomplete);
			if (isHere || isLost) chat.incomplete = undefined;
		}

		chat.page = latest;
		chat.recent = chat.recent.filter(item => isMissing(item));
		if (chat.listedAt < askedAt) chat.listed.clear();
	}

	private addThread(
		{id, unread, lastMessage, isMarkedUnread, muted, title, isGroup}: Thread,
		askedAt: number,
	): void {
		const chat = this.getChat(id);
		// A newer answer came first
		if (askedAt < chat.listedAt) return;

		chat.listedAt = askedAt;
		// The chat may still be outside the loaded folders.
		if (this.notices.size > 0) {
			for (const itemId of chat.unread.keys()) {
				const notice = this.notices.get(itemId);
				if (!notice) continue;
				if (muted) this.notices.delete(itemId);
				else notice.threadInfo = {title, isGroup, muted};
			}
		}

		const last = lastMessage && toItem(lastMessage);
		if (unread) {
			const seenAt = last && this.seenAt.get(last.id);
			// A list requested before the receipt completed may already show
			// our reply. Ignore its unread flag only once we know the reply id.
			const staleReplyId =
				!isMarkedUnread &&
				lastMessage?.isOutgoing &&
				askedAt < (chat.readAt ?? 0)
					? lastMessage.id
					: undefined;
			const isOld =
				(seenAt !== undefined &&
					(!isMarkedUnread || Date.now() - seenAt < SETTLE_MS)) ||
				(staleReplyId !== undefined &&
					this.delivered.get(staleReplyId)?.isLocal === true);
			if (
				seenAt === undefined &&
				lastMessage &&
				!lastMessage.isOutgoing &&
				!lastMessage.isService
			) {
				this.addItem(chat, lastMessage, 'list', askedAt);
			} else if (
				!isOld &&
				(!chat.marked || chat.marked.staleReplyId !== undefined) &&
				(isMarkedUnread === true ||
					!lastMessage?.isOutgoing ||
					chat.unread.size === 0)
			) {
				// An outgoing preview can still report the incoming messages
				// whose receipt is in flight. Don't add a second unread flag.
				chat.marked = {at: askedAt, clock: 0, staleReplyId};
			}
		} else {
			// Read, here or on the phone, but for what the list does not know yet
			for (const [itemId, news] of chat.unread) {
				const isKnown = last !== undefined && news.time <= last.time;
				if (isKnown ? news.askedAt < askedAt : isSettled(news, askedAt)) {
					this.removeUnread(chat, itemId);
				}
			}

			const {marked} = chat;
			const isKnown = marked && Date.now() - marked.clock > SETTLE_MS;
			if (isKnown && marked.at < askedAt) chat.marked = undefined;
		}

		if (last) {
			if (!this.told.has(last.id) && !this.delivered.has(last.id)) {
				this.addRecent(chat, last);
			}

			this.noteTold(last.id);
			chat.latest = getLatest(chat.latest, last);
			const isInPage = chat.page !== undefined && askedAt < chat.page.askedAt;
			if (
				!isInPage &&
				!last.isHidden &&
				!this.delivered.has(last.id) &&
				last.time > (chat.page?.end ?? -Infinity)
			) {
				remember(chat.listed, last.id, last.time);
			}
		}
	}

	private removeUnread(chat: Chat, id: string): void {
		chat.unread.delete(id);
		this.notices.delete(id);
	}

	private addItem(
		chat: Chat,
		message: Message,
		origin: News['origin'],
		askedAt?: number,
	): void {
		const {id, isOutgoing} = message;
		if (
			isOutgoing ||
			message.isService === true ||
			this.seenAt.has(id) ||
			chat.unread.has(id)
		)
			return;

		const arrivedAt = this.now();
		chat.unread.set(id, {
			...toItem(message),
			origin,
			askedAt: askedAt ?? arrivedAt,
			arrivedAt,
			clock: Date.now(),
		});
	}

	/** Likes and the like are in no page. */
	private addRecent(chat: Chat, item: Item): void {
		if (item.isHidden) return;
		const told = {...item, arrivedAt: this.now(), clock: Date.now()};
		chat.recent = [...this.getRecent(chat), told];
	}

	private getRecent({recent}: Chat): Recent[] {
		return recent.filter(told => !isLongAgo(told));
	}

	private noteTold(id: string): void {
		remember(this.told, id, this.told.get(id) ?? Date.now());
	}

	private noteDelivery(id: string, isLocal: boolean): void {
		const previous = this.delivered.get(id);
		remember(this.delivered, id, {
			clock: previous?.clock ?? Date.now(),
			isLocal: isLocal || previous?.isLocal === true,
		});
	}

	/** Whether something was known before an event that says too little. */
	private wasToldBefore({id}: Item, {clock}: {clock: number}): boolean {
		const toldAt = Math.min(
			this.told.get(id) ?? Infinity,
			this.delivered.get(id)?.clock ?? Infinity,
		);
		// What came right before can be what the event is about
		return toldAt < clock - SAME_NEWS_MS;
	}

	private getInterruptedAt(threadId: string): number {
		return Math.max(
			this.interruptedAt.get(this.getServiceId(threadId)) ?? 0,
			this.chats.get(threadId)?.incomplete?.at ?? 0,
		);
	}

	private getChat(threadId: string): Chat {
		const chat = this.chats.get(threadId) ?? {
			unread: new Map(),
			listedAt: 0,
			listed: new Map(),
			recent: [],
		};
		this.chats.set(threadId, chat);
		return chat;
	}
}
