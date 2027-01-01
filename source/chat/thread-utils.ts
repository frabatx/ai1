import {formatDuration} from '../utils/dates.js';
import type {Media, Message, ShareMessage, Thread} from './types.js';

const shareLabels = {post: 'Post', reel: 'Reel', story: 'Story'};

/** With what was written next to it, if anything was */
const withText = (name: string, text: string | undefined) =>
	text ? `${name}: ${text}` : name;

export const getMediaName = ({kind, isSticker}: Media): string =>
	isSticker ? 'Sticker' : kind === 'video' ? 'Video' : 'Photo';

/** `Reel by @bob` */
export const getShareName = ({
	shareKind,
	post,
}: Pick<ShareMessage, 'shareKind' | 'post'>): string =>
	`${shareLabels[shareKind]} by @${post.author}`;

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
			return withText(getMediaName(message.media), message.caption);
		}

		case 'file': {
			return message.name;
		}

		case 'share': {
			return withText(getShareName(message), message.text);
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
	}
}

/** The chats the user keeps above the others stay there, as they are. */
const keepPinnedFirst = (threads: Thread[]): Thread[] => [
	...threads.filter(({isPinned}) => isPinned),
	...threads.filter(({isPinned}) => !isPinned),
];

/** When the oldest one was active; those above the others can be older */
export const getOldestTime = (threads: Thread[]): number =>
	Math.min(
		...threads
			.filter(({isPinned}) => !isPinned)
			.map(({lastActivity}) => lastActivity.getTime()),
	);

/** Moves the chat of a message to the top, if it is in the list. */
export function updateThreadByMessage(
	threads: Thread[],
	message: Message,
): Thread[] {
	const thread = threads.find(({id}) => id === message.threadId);
	if (!thread) return threads;
	const updated = {
		...thread,
		lastActivity: message.timestamp,
		lastMessage: message,
	};
	return thread.isPinned
		? threads.map(other => (other === thread ? updated : other))
		: keepPinnedFirst([updated, ...threads.filter(other => other !== thread)]);
}

/** Puts a chat as it is now in the place of what it was, or where it goes. */
export function replaceThread(threads: Thread[], thread: Thread): Thread[] {
	const known = threads.find(({id}) => id === thread.id);
	if (!known) return threads;
	if (Boolean(known.isPinned) === Boolean(thread.isPinned)) {
		return threads.map(other => (other === known ? thread : other));
	}

	const others = threads.filter(other => other !== known);
	if (thread.isPinned) return [thread, ...others];
	const isAfter = (other: Thread) =>
		!other.isPinned && other.lastActivity <= thread.lastActivity;
	const index = others.findIndex(other => isAfter(other));
	return index === -1
		? [...others, thread]
		: [...others.slice(0, index), thread, ...others.slice(index)];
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
	const oldest = getOldestTime(page);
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

	return keepPinnedFirst(appendThreads(newer, page));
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

	const oldest = getOldestTime(firstPage);
	return appendThreads(
		firstPage,
		current.filter(({lastActivity}) => lastActivity.getTime() <= oldest),
	);
}

export const getMicroseconds = ({microseconds, timestamp}: Message) =>
	microseconds ?? timestamp.getTime() * 1000;

const byTime = (a: Message, b: Message) =>
	getMicroseconds(a) - getMicroseconds(b);

/** What is still on its way has no place yet: it stays after the others. */
const byPlace = (a: Message, b: Message) =>
	Number(a.delivery === 'sending') - Number(b.delivery === 'sending') ||
	byTime(a, b);

/** What the others did without writing, such as a like. */
export const isHidden = (message: Message): boolean =>
	message.itemType === 'placeholder' && message.isHidden === true;

/**
 * What a message is now, whichever of the two was told last. What was opened
 * stays opened: it can take a while to be known everywhere.
 */
export function getUpdated(known: Message, changed: Message): Message {
	if (known.itemType !== 'view_once') return changed;
	if (changed.itemType !== 'view_once') {
		// A first notice without the photo can be wrong about how it was sent.
		// Once received or opened it must never become a photo to save.
		return !known.isOutgoing &&
			(known.media !== undefined ||
				known.isOver === true ||
				known.openCount > 0)
			? known
			: changed;
	}

	const isOver = known.isOver === true || changed.isOver === true;
	return {
		...changed,
		openCount: Math.max(known.openCount, changed.openCount),
		isOver,
		media: isOver ? undefined : (changed.media ?? known.media),
	};
}

/** Joins messages of the same chat, oldest first and each of them once. */
export function mergeMessages(
	current: Message[],
	incoming: Message[],
): Message[] {
	const merged = new Map(current.map(message => [message.id, message]));
	for (const message of incoming) {
		const known = merged.get(message.id);
		merged.set(message.id, known ? getUpdated(known, message) : message);
	}

	return [...merged.values()].sort(byPlace);
}

/**
 * Brings an open chat up to date with its latest page, after a time without
 * the live connection.
 *
 * @param before - What there was when asking: if it is not in its place in the
 * page it was taken back
 * @param loose - What came live after others that may be missing: it does not
 * tell that the page follows the rest
 * @param isWhole - Whether nothing comes before the page
 * @returns `hasGap` when too much was missed to join the two: only the latest
 * page is kept, and older messages have to be loaded again from its cursor
 */
export function catchUpMessages(
	current: Message[],
	latestPage: Message[],
	{
		before,
		loose = new Set(),
		isWhole,
	}: {
		before: ReadonlySet<string>;
		loose?: ReadonlySet<string>;
		isWhole: boolean;
	},
): {messages: Message[]; hasGap: boolean} {
	const [oldest] = latestPage;
	const newest = latestPage.at(-1);
	// Nothing can be said of an empty page with others before it
	if (!oldest && !isWhole) return {messages: current, hasGap: false};

	const latestIds = new Set(latestPage.map(({id}) => id));
	// Many can be of the same second: what counts is which came first
	const first = isWhole ? -Infinity : getMicroseconds(oldest!);
	const last = newest ? getMicroseconds(newest) : -Infinity;

	const received = current.filter(
		({id, delivery}) => !delivery && !loose.has(id),
	);
	const hasGap =
		!isWhole &&
		received.every(
			message => !latestIds.has(message.id) && getMicroseconds(message) < first,
		);
	const kept = current.filter(message => {
		const {id, delivery} = message;
		if (delivery) return true;
		const time = getMicroseconds(message);
		// Even across a gap, keep what is known of photos in the new page
		if (latestIds.has(id)) return true;
		if (hasGap) return loose.has(id) && time > last;
		// What is newer than the page may have come after it
		const isExpected = before.has(id) || time < last;
		return time <= first || !isExpected;
	});
	return {messages: mergeMessages(kept, latestPage), hasGap};
}
