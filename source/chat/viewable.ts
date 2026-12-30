import type {MediaDownload} from '../media/media-download.js';
import type {Connector} from './connector.js';
import type {
	Media,
	MediaFile,
	Message,
	Post,
	ViewOnceMessage,
} from './types.js';
import {
	alreadyOpenedMessage,
	openViewOnce,
	type ViewOnceOptions,
} from './view-once.js';

/** What the media viewer can show */
export type ViewerItem = {
	readonly kind: Media['kind'];
	readonly file: MediaFile;
	readonly title: string;
	/** View-once media: closes at the end and cannot be opened elsewhere */
	readonly isEphemeral?: boolean;
	/** What is already here of it: a photo, or a video */
	readonly data?: Uint8Array;
	readonly download?: MediaDownload;
};

export type OpenResult =
	| {readonly item: ViewerItem; readonly updated?: Message}
	| {readonly post: Post}
	/** With the message as it is now, if it is not as it was */
	| {readonly error: string; readonly updated?: Message};

export type ViewableOptions = {
	readonly reels: boolean;
	readonly viewOnce: boolean;
};

export function isHiddenReel(
	message: Message,
	options: Pick<ViewableOptions, 'reels'>,
): boolean {
	return (
		message.itemType === 'share' &&
		message.shareKind === 'reel' &&
		!options.reels
	);
}

/** Whether view-once media is still to open, even if it did not come */
export const canStillOpen = (message: Message): message is ViewOnceMessage =>
	message.itemType === 'view_once' && !message.isOutgoing && !message.isOver;

/** Whether `:download` can save what a message has */
export const canDownload = ({itemType}: Message): boolean =>
	itemType === 'media' || itemType === 'file';

/** Whether `:view` can open a message */
export function isViewable(
	message: Message,
	options: ViewableOptions,
): boolean {
	switch (message.itemType) {
		case 'media':
		case 'voice': {
			return true;
		}

		case 'share': {
			return !isHiddenReel(message, options);
		}

		case 'view_once': {
			return options.viewOnce && canStillOpen(message);
		}

		default: {
			return false;
		}
	}
}

/**
 * Gives a number to each message that `:view <number>` can open. A number stays
 * with its message for as long as the chat is open, whatever arrives.
 */
export function addViewNumbers(
	known: ReadonlyMap<string, number>,
	messages: Message[],
	options: ViewableOptions,
): ReadonlyMap<string, number> {
	const added = messages.filter(
		message => !known.has(message.id) && isViewable(message, options),
	);
	if (added.length === 0) return known;

	const numbers = new Map(known);
	for (const {id} of added) {
		numbers.set(id, numbers.size + 1);
	}

	return numbers;
}

/** The smallest size that still looks sharp, or the biggest one. */
export function pickFile(
	files: readonly MediaFile[],
	minWidth: number,
): MediaFile | undefined {
	const getWidth = ({width = 0}: MediaFile) => width;
	const sorted = [...files].sort((a, b) => getWidth(a) - getWidth(b));
	return sorted.find(file => getWidth(file) >= minWidth) ?? sorted.at(-1);
}

export function toViewerItem(
	{photos, videos}: Pick<Media, 'photos' | 'videos'>,
	title: string,
): ViewerItem | undefined {
	const video = pickFile(videos, 540);
	const file = video ?? pickFile(photos, 1080);
	return file && {kind: video ? 'video' : 'photo', file, title};
}

const shareTitles = {post: 'Post', reel: 'Reel', story: 'Story'};

/** What opening a message asks of its service */
export type ViewerConnector = Pick<
	Connector,
	'getService' | 'getPost' | 'getMessage' | 'markAsOpened' | 'download'
>;

/** Turns a message into something the viewer can show. */
export async function resolveViewable(
	message: Message,
	connector: ViewerConnector,
	options: ViewOnceOptions,
): Promise<OpenResult> {
	const from = message.isOutgoing ? 'you' : message.username;
	const unavailable = {error: 'This media is no longer available.'};

	switch (message.itemType) {
		case 'media': {
			const item = toViewerItem(message.media, `Sent by ${from}`);
			return item ? {item} : unavailable;
		}

		case 'share': {
			const post = message.fetchId
				? await connector.getPost(message.fetchId)
				: message.post;
			if (!post) return unavailable;

			const [first] = post.items;
			const isVideo = post.items.length === 1 && first!.videos.length > 0;
			// Photos and albums have their own view, with the caption
			if (message.shareKind === 'post' && !isVideo) return {post};

			const title = `${shareTitles[message.shareKind]} by @${post.author}`;
			const item = first && toViewerItem(first, title);
			return item ? {item} : unavailable;
		}

		case 'view_once': {
			return canStillOpen(message)
				? openViewOnce(message, connector, options)
				: {error: alreadyOpenedMessage};
		}

		default: {
			return {error: 'This message has no photo or video to open.'};
		}
	}
}
