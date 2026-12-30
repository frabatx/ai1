import type {InstagramClient} from '../client.js';
import type {
	MediaCandidate,
	Message,
	MessageMedia,
	Post,
	ViewOnceMessage,
} from '../types/instagram.js';
import type {MediaDownload} from './media-download.js';
import {
	alreadyOpenedMessage,
	openViewOnce,
	type ViewOnceOptions,
} from './view-once.js';

/** What the media viewer can show */
export type ViewerItem = {
	readonly kind: 'image' | 'video';
	readonly url: string;
	readonly title: string;
	readonly width?: number;
	readonly height?: number;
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
		message.itemType === 'media_share' &&
		message.shareKind === 'reel' &&
		!options.reels
	);
}

/** Whether view-once media is still to open, even if its address is missing */
export const canStillOpen = (message: Message): message is ViewOnceMessage =>
	message.itemType === 'view_once' && !message.isOutgoing && !message.isOver;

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

		case 'media_share': {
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

/** Picks the smallest candidate that still looks sharp, or the biggest one */
export function pickCandidate(
	candidates: MediaCandidate[] | undefined,
	minWidth: number,
): MediaCandidate | undefined {
	const sorted = [...(candidates ?? [])].sort((a, b) => a.width - b.width);
	return sorted.find(candidate => candidate.width >= minWidth) ?? sorted.at(-1);
}

export function toViewerItem(
	media: Pick<MessageMedia, 'image_versions2' | 'video_versions'>,
	title: string,
): ViewerItem | undefined {
	const video = pickCandidate(media.video_versions, 540);
	const best = video ?? pickCandidate(media.image_versions2?.candidates, 1080);
	return best
		? {
				kind: video ? 'video' : 'image',
				url: best.url,
				title,
				width: best.width,
				height: best.height,
			}
		: undefined;
}

const shareTitles = {post: 'Post', reel: 'Reel', story: 'Story'};

type ViewerClient = Pick<
	InstagramClient,
	'getPost' | 'getMessage' | 'markViewOnceAsOpened'
>;

/** Turns a message into something the viewer can show. */
export async function resolveViewable(
	message: Message,
	client: ViewerClient,
	options: ViewOnceOptions,
): Promise<OpenResult> {
	const from = message.isOutgoing ? 'you' : message.username;
	const unavailable = {error: 'This media is no longer available.'};

	switch (message.itemType) {
		case 'media': {
			const item = toViewerItem(message.media, `Sent by ${from}`);
			return item ? {item} : unavailable;
		}

		case 'media_share': {
			const post = message.fetchMediaId
				? await client.getPost(message.fetchMediaId)
				: message.mediaSharePost;
			if (!post) return unavailable;

			const kind = message.shareKind ?? 'post';
			// Photos and albums have their own view, with the caption
			if (kind === 'post' && !post.video_versions?.length) return {post};

			const item = toViewerItem(
				post,
				`${shareTitles[kind]} by @${post.user.username}`,
			);
			return item ? {item} : unavailable;
		}

		case 'view_once': {
			return canStillOpen(message)
				? openViewOnce(message, client, options)
				: {error: alreadyOpenedMessage};
		}

		default: {
			return {error: 'This message has no photo or video to open.'};
		}
	}
}
