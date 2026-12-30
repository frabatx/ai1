import type {MediaFile, Message, Thread} from './types.js';
import {getMessagePreviewText} from './thread-utils.js';
import {canStillOpen, pickFile} from './viewable.js';

const THUMBNAIL_WIDTH = 480;

export const getSenderName = (message: Message): string =>
	message.isOutgoing ? 'You' : message.username;

export function countReactions(message: Message): Map<string, number> {
	const counts = new Map<string, number>();
	for (const {emoji} of message.reactions ?? []) {
		counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
	}

	return counts;
}

/** The last message written here that the other person has seen. */
export function getSeenMessageId(
	messages: Message[],
	thread: Thread | undefined,
): string | undefined {
	const {seenAt, users} = thread ?? {};
	if (!seenAt || (users && users.length > 1)) return undefined;
	const seen = messages.filter(
		({isOutgoing, delivery, timestamp}) =>
			isOutgoing && delivery !== 'sending' && timestamp <= seenAt,
	);
	return seen.at(-1)?.id;
}

/** The picture that stands for a photo, a video or a post. */
export function getThumbnail(message: Message): MediaFile | undefined {
	if (message.itemType !== 'media' && message.itemType !== 'share') {
		return undefined;
	}

	const media =
		message.itemType === 'media' ? message.media : message.post.items[0];
	return media && pickFile(media.photos, THUMBNAIL_WIDTH);
}

/** `Photo`, `Reel by @bob`, `View once photo, opening tells bob` */
export const getMediaLabel = (message: Message): string =>
	canStillOpen(message)
		? `View once ${message.mediaKind}, opening tells ${message.username}`
		: getMessagePreviewText(message);
