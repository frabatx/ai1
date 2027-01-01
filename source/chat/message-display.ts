import type {MediaFile, Message, Thread} from './types.js';
import {
	getMediaName,
	getMessagePreviewText,
	getShareName,
} from './thread-utils.js';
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
	const {seenAt, seenId, users} = thread ?? {};
	if (!seenAt || (users && users.length > 1)) return undefined;
	const last = messages.findIndex(({id}) => id === seenId);
	const isSeen = ({timestamp}: Message, index: number) => {
		if (last !== -1) return index <= last;
		// Of those of the same second nobody knows which came before it
		return seenId ? timestamp < seenAt : timestamp <= seenAt;
	};

	return messages.findLast(
		(message, index) =>
			message.isOutgoing &&
			message.delivery !== 'sending' &&
			isSeen(message, index),
	)?.id;
}

/** The picture that stands for a photo, a video or a post. */
export function getThumbnail(message: Message): MediaFile | undefined {
	if (message.itemType !== 'media' && message.itemType !== 'share') {
		return undefined;
	}

	const media =
		message.itemType === 'media' ? message.media : message.post.items[0];
	// A sticker may already carry a small image, with the original kept for Enter.
	if (media?.isSticker) return media.photos[0];
	return media && pickFile(media.photos, THUMBNAIL_WIDTH);
}

type MediaTexts = {
	/** `Photo`, `Reel by @bob`, `View once photo, opening tells bob` */
	readonly label: string;
	/** What was published with a post */
	readonly caption?: string;
	/** What was written to who receives it */
	readonly text?: string;
};

/** What to write next to a photo, a video or a post. */
export function getMediaTexts(message: Message): MediaTexts {
	switch (message.itemType) {
		case 'media': {
			const {media, caption} = message;
			return {label: getMediaName(media), text: caption};
		}

		case 'share': {
			const {post, text} = message;
			return {label: getShareName(message), caption: post.caption, text};
		}

		default: {
			return {
				label: canStillOpen(message)
					? `View once ${message.mediaKind}, opening tells ${message.username}`
					: getMessagePreviewText(message),
			};
		}
	}
}
