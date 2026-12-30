import type {Thread, Message} from '../types/instagram.js';
import {formatDuration} from './dates.js';

const shareLabels = {post: 'Post', reel: 'Reel', story: 'Story'};

/**
 * Returns a short, human-readable preview of a message's content,
 * suitable for thread list previews and notifications.
 */
export function getMessagePreviewText(message: Message): string {
	switch (message.itemType) {
		case 'text': {
			return message.text;
		}

		case 'media': {
			return message.media.media_type === 2 ? 'Video' : 'Photo';
		}

		case 'media_share': {
			const kind = shareLabels[message.shareKind ?? 'post'];
			return `${kind} by @${message.mediaSharePost.user.username}`;
		}

		case 'view_once': {
			const state = message.openCount > 0 ? ', opened' : '';
			return `View once ${message.mediaKind}${state}`;
		}

		case 'voice': {
			return message.durationMs
				? `Voice ${formatDuration(message.durationMs)}`
				: 'Voice';
		}

		case 'link': {
			return message.link.text;
		}

		case 'placeholder': {
			return message.text;
		}

		default: {
			return '[Unsupported Message]';
		}
	}
}

export type UpdateThreadByMessageOptions = {
	/**
	 * Whether to mark the thread as unread
	 * @default preserve the thread's existing unread state
	 */
	readonly markAsUnread?: boolean;
};

/**
 * Updates a thread based on a message and moves it to the top of the list.
 *
 * @param threads - Current thread list
 * @param message - New message
 * @param options - Update options
 * @returns Updated thread list (returns original if thread not found)
 *
 * @example
 * ```typescript
 * const updatedThreads = updateThreadByMessage(threads, message, {
 *   markAsUnread: true
 * });
 * ```
 */
export function updateThreadByMessage(
	threads: Thread[],
	message: Message,
	options?: UpdateThreadByMessageOptions,
): Thread[] {
	const threadIndex = threads.findIndex(
		thread => thread.id === message.threadId,
	);

	if (threadIndex === -1) {
		// Return original if thread not found (preserve immutability)
		return threads;
	}

	const updatedThreads = [...threads];
	const threadToUpdate = updatedThreads[threadIndex]!;

	// Update thread: last activity, last message, unread status
	const updatedThread: Thread = {
		...threadToUpdate,
		lastActivity: message.timestamp,
		lastMessage: message,
		unread: options?.markAsUnread ?? threadToUpdate.unread,
	};

	// Move to top (splice + unshift)
	updatedThreads.splice(threadIndex, 1);
	updatedThreads.unshift(updatedThread);

	return updatedThreads;
}

/** Every chat once, keeping the first of two with the same id. */
export function appendThreads(current: Thread[], more: Thread[]): Thread[] {
	const known = new Set(current.map(thread => thread.id));
	return [...current, ...more.filter(thread => !known.has(thread.id))];
}

/**
 * Puts something that has just arrived in the list. It can come twice, or after
 * something newer: then the list stays as it is.
 */
export function receiveInList(
	threads: Thread[],
	message: Message,
	isNews: boolean,
): Thread[] {
	const last = threads.find(({id}) => id === message.threadId)?.lastMessage;
	// The time of what was written here comes from another clock
	const isNewer =
		last === undefined ||
		(last.delivery
			? last.id === message.id || isNews || message.isOutgoing
			: last.id !== message.id && byTime(message, last) >= 0);
	return isNewer ? updateThreadByMessage(threads, message) : threads;
}

/**
 * Keeps the messages that came while a page of the list was on its way, since
 * the page may not know of them. All the rest is newer in the page.
 */
export function keepChanges(
	page: Thread[],
	current: Thread[],
	hasChanged: (threadId: string) => boolean,
): Thread[] {
	const oldest = Math.min(
		...page.map(({lastActivity}) => lastActivity.getTime()),
	);
	const newer: Thread[] = [];
	for (const thread of current) {
		if (!hasChanged(thread.id)) continue;

		const {lastActivity, lastMessage} = thread;
		const time = lastActivity.getTime();
		const listed = page.find(({id}) => id === thread.id);
		if (!listed && (page.length === 0 || time > oldest)) {
			newer.push(thread);
		} else if (listed && time > listed.lastActivity.getTime()) {
			newer.push({...listed, lastActivity, lastMessage});
		}
	}

	return appendThreads(newer, page);
}

/**
 * Puts the first page, just loaded, on top of the chats already in the list.
 * Those that should be in the page and are not were moved or deleted.
 */
export function refreshThreadList(
	current: Thread[],
	firstPage: Thread[],
	hasMore: boolean,
): Thread[] {
	if (!hasMore) return firstPage;

	const oldest = Math.min(
		...firstPage.map(({lastActivity}) => lastActivity.getTime()),
	);
	return appendThreads(
		firstPage,
		current.filter(({lastActivity}) => lastActivity.getTime() <= oldest),
	);
}

export const getMicroseconds = ({microseconds, timestamp}: Message) =>
	microseconds ?? timestamp.getTime() * 1000;

const byTime = (a: Message, b: Message) =>
	getMicroseconds(a) - getMicroseconds(b);

/** What the others did without writing, such as a like. */
export const isHidden = (message: Message): boolean =>
	message.itemType === 'placeholder' && message.isHidden === true;

/** Instagram can take a while to know that view-once media was opened here. */
const isOpenedMore = (message: Message, other: Message) =>
	message.itemType === 'view_once' &&
	other.itemType === 'view_once' &&
	message.openCount > other.openCount;

/** Joins messages of the same chat, oldest first and each of them once. */
export function mergeMessages(
	current: Message[],
	incoming: Message[],
): Message[] {
	const merged = new Map(current.map(message => [message.id, message]));
	for (const message of incoming) {
		const known = merged.get(message.id);
		if (!known || !isOpenedMore(known, message)) {
			merged.set(message.id, message);
		}
	}

	return [...merged.values()].sort(byTime);
}

/**
 * Brings an open chat up to date with its latest page, after a time without
 * the live connection.
 *
 * @returns `hasGap` when too much was missed to join the two: only the latest
 * page is kept, and older messages have to be loaded again from its cursor
 */
export function catchUpMessages(
	current: Message[],
	latestPage: Message[],
): {messages: Message[]; hasGap: boolean} {
	const first = latestPage[0]?.timestamp.getTime();
	const last = latestPage.at(-1)?.timestamp.getTime();
	if (first === undefined || last === undefined) {
		return {messages: current, hasGap: false};
	}

	const latestIds = new Set(latestPage.map(({id}) => id));
	const isGone = (message: Message) => {
		const time = message.timestamp.getTime();
		return (
			!latestIds.has(message.id) &&
			!message.delivery &&
			time > first &&
			time < last
		);
	};

	const received = current.filter(({delivery}) => !delivery);
	const hasGap =
		received.length > 0 &&
		received.every(
			({id, timestamp}) => !latestIds.has(id) && timestamp.getTime() < first,
		);
	return {
		messages: mergeMessages(
			hasGap
				? current.filter(({delivery}) => delivery)
				: current.filter(message => !isGone(message)),
			latestPage,
		),
		hasGap,
	};
}

export type MessagePage = {
	messages: Message[];
	cursor: string | undefined;
	/** Last thing the others did without writing, such as a like */
	activity?: Message;
};

/**
 * Collects the `limit` most recent messages for the `read` command, starting
 * at `cursor`. Older pages are fetched until the limit is met or the thread
 * runs out. Messages are returned oldest first.
 *
 * When some fetched messages are not returned, the cursor points at the oldest
 * returned message, so passing it back continues right after the last message
 * the user saw instead of skipping the rest of the page.
 */
export async function collectReadMessages(
	fetchPage: (cursor?: string) => Promise<MessagePage>,
	limit: number,
	cursor?: string,
): Promise<MessagePage> {
	if (limit <= 0) return {messages: [], cursor};

	let collected: Message[] = [];
	let nextCursor = cursor;

	do {
		// eslint-disable-next-line no-await-in-loop
		const page = await fetchPage(nextCursor);
		collected = [...page.messages, ...collected];
		nextCursor = page.cursor;
		if (page.messages.length === 0) break;
	} while (collected.length < limit && nextCursor);

	if (collected.length > limit) {
		const messages = collected.slice(-limit);
		return {messages, cursor: messages[0]!.id};
	}

	return {messages: collected, cursor: nextCursor};
}
