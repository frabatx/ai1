import {stripVTControlCharacters} from 'node:util';
import type {MediaCandidate, Message, Post} from '../types/instagram.js';
import {getChatSettings} from './chat-settings.js';
import {isGifHost, isInstagramHost} from './known-servers.js';

// Control characters except the newline, and the ones that reorder the text
// around them: a message must not be able to draw outside its own row
const UNSAFE_CHARACTERS =
	// eslint-disable-next-line no-control-regex
	/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** Makes text written by someone else safe to print in a terminal. */
export function sanitizeText(text: string): string {
	return stripVTControlCharacters(text.replaceAll('\t', ' ')).replaceAll(
		UNSAFE_CHARACTERS,
		'',
	);
}

/** Like `sanitizeText`, for every string inside plain objects and arrays. */
export function sanitizeDeep<T>(value: T): T {
	if (typeof value === 'string') return sanitizeText(value) as T;
	if (Array.isArray(value)) {
		return value.map(item => sanitizeDeep<unknown>(item)) as T;
	}

	if (
		value !== null &&
		typeof value === 'object' &&
		Object.getPrototypeOf(value) === Object.prototype
	) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				sanitizeDeep<unknown>(item),
			]),
		) as T;
	}

	return value;
}

/** Whether an address that came with a message can be downloaded or opened. */
export function isTrustedMediaUrl(
	address: string | undefined,
	canBeGif = getChatSettings().gifs,
): boolean {
	if (!address || !URL.canParse(address)) return false;
	const {protocol, hostname} = new URL(address);
	return (
		protocol === 'https:' &&
		(isInstagramHost(hostname) || (canBeGif && isGifHost(hostname)))
	);
}

/** The address, only when it can be downloaded or opened. */
export const keepTrustedUrl = (address: string | undefined) =>
	isTrustedMediaUrl(address) ? address : undefined;

const keepTrusted = (candidates: MediaCandidate[] | undefined) =>
	candidates?.filter(({url}) => isTrustedMediaUrl(url));

type Media = {
	image_versions2?: {candidates: MediaCandidate[]};
	video_versions?: MediaCandidate[];
};

function trustMedia<T extends Media>(media: T): T {
	return {
		...media,
		image_versions2: media.image_versions2 && {
			candidates: keepTrusted(media.image_versions2.candidates) ?? [],
		},
		video_versions: keepTrusted(media.video_versions),
	};
}

/** Removes from a post every address outside Instagram. */
export function trustPost(post: Post): Post {
	return {
		...trustMedia(post),
		carousel_media: post.carousel_media?.map(item => trustMedia(item)),
	};
}

const isGif = ({image_versions2: images, video_versions: videos}: Media) =>
	[...(images?.candidates ?? []), ...(videos ?? [])].some(
		({url}) => URL.canParse(url) && isGifHost(new URL(url).hostname),
	);

/** Removes from a message every media address outside Instagram. */
export function trustMessage(message: Message): Message {
	switch (message.itemType) {
		case 'media': {
			if (isGif(message.media) && !getChatSettings().gifs) {
				const {media, ...rest} = message;
				return {
					...rest,
					itemType: 'placeholder',
					text: '[GIF] Turn on GIFs in :settings to see it',
				};
			}

			return {...message, media: trustMedia(message.media)};
		}

		case 'view_once': {
			return {...message, media: message.media && trustMedia(message.media)};
		}

		case 'media_share': {
			return {...message, mediaSharePost: trustPost(message.mediaSharePost)};
		}

		case 'voice': {
			if (isTrustedMediaUrl(message.audioUrl, false)) return message;
			const {audioUrl, durationMs, waveform, ...rest} = message;
			return {...rest, itemType: 'placeholder', text: '[Voice message]'};
		}

		default: {
			return message;
		}
	}
}
