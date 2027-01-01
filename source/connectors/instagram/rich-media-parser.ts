import type {
	LinkMessage,
	Media,
	MediaFile,
	MediaMessage,
	PlaceholderMessage,
	Post,
	ShareMessage,
	ViewOnceMessage,
	VoiceMessage,
} from '../../chat/types.js';
import {MAX_OPEN_COUNTS} from '../../chat/view-once.js';
import {createContextualLogger} from '../../utils/logger.js';
import {describeAddress, describeShape} from './shape.js';

const logger = createContextualLogger('RichMediaParser');

type RawFile = {url?: string; width?: number; height?: number};

/** A photo, a video or a post, as Instagram writes it */
export type RawMedia = {
	media?: RawMedia;
	user?: {username?: string};
	id?: string;
	pk?: number;
	preview_medias?: RawMedia[];
	carousel_media?: RawMedia[];
	carousel_media_info?: RawMedia[];
	carousel_media_v2?: RawMedia[];
	caption?: string | {text: string};
	image_versions2?: {candidates?: RawFile[]};
	video_versions?: RawFile[];
	like_count?: number;
	comment_count?: number;
	taken_at?: number;
	media_type?: number;
};

/** Link-style share: Instagram only sends a preview and the address of the media */
type RawXmaShare = {
	target_url?: string;
	preview_url?: string;
	preview_width?: number;
	preview_height?: number;
	title_text?: string;
	subtitle_text?: string;
	header_title_text?: string;
};

type RawAnimatedImage = {
	url?: string;
	webp?: string;
	mp4?: string;
	width?: string | number;
	height?: string | number;
};

/** The fields of a message item that carry reels, view-once media, voice and GIFs */
export type RawRichItem = {
	item_type: string;
	visual_media?: {
		view_mode?: string;
		seen_user_ids?: Array<string | number>;
		seen_count?: number;
		/** When replayable media stops being so; 0 before the first opening */
		replay_expiring_at_us?: string | number;
		media?: RawMedia;
	};
	voice_media?: {
		media?: {
			audio?: {
				audio_src?: string;
				duration?: number;
				waveform_data?: unknown;
			};
		};
	};
	animated_media?: {
		id?: string;
		is_sticker?: boolean | string | number;
		images?: Partial<
			Record<
				'fixed_height' | 'fixed_height_still' | 'fixed_width' | 'original',
				RawAnimatedImage
			>
		>;
	};
	clip?: RawMedia & {clip?: RawMedia};
	felix_share?: {video?: RawMedia};
	story_share?: {
		title?: string;
		message?: string;
		media?: RawMedia;
	};
	/** An answer to a story, or a mention in one */
	reel_share?: {text?: string; type?: string; media?: RawMedia};
	xma_clip?: RawXmaShare[];
	xma_media_share?: RawXmaShare[];
	xma_story_share?: RawXmaShare[];
	xma_reel_share?: RawXmaShare[];
	xma_link?: RawXmaShare[];
	generic_xma?: RawXmaShare[];
	/** What was written with a link */
	text?: string;
};

type ContentOf<T, K extends keyof T> = Pick<
	T,
	K | Extract<'itemType', keyof T>
>;

export type RichContent =
	| ContentOf<MediaMessage, 'media'>
	| ContentOf<ShareMessage, 'post' | 'shareKind' | 'fetchId' | 'text'>
	| ContentOf<
			ViewOnceMessage,
			'viewMode' | 'mediaKind' | 'media' | 'openCount' | 'isOver'
	  >
	| ContentOf<VoiceMessage, 'file' | 'durationMs' | 'waveform'>
	| ContentOf<LinkMessage, 'link'>
	| ContentOf<PlaceholderMessage, 'text'>;

// The other one is a photo
const VIDEO = 2;
const SHORTCODE_ALPHABET =
	'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * Parses an Instagram redirect link to extract the original URL.
 * This is to better protect privacy by avoiding Instagram's potential redirect tracking.
 * @param url The Instagram redirect URL.
 * @returns The original URL if found, otherwise the input URL.
 */
export function parseInstagramRedirectUrl(url: string): string {
	try {
		const urlObj = new URL(url);
		if (urlObj.hostname === 'l.instagram.com' && urlObj.searchParams.has('u')) {
			// Already decoded: doing it again would break some addresses
			const originalUrl = urlObj.searchParams.get('u');
			if (originalUrl) return originalUrl;
		}
	} catch {
		// Ignore errors and return the original URL
	}

	return url;
}

/**
 * Reads the media id out of an instagram.com address (`/p/<code>`,
 * `/reel/<code>`, `/stories/<user>/<id>` or a parameter with the id). In the
 * others, such as the one of an account, a number is something else.
 */
export function getMediaIdFromUrl(address?: string): string | undefined {
	if (!address || !URL.canParse(address)) return undefined;

	const url = new URL(address);
	if (!/(^|\.)instagram\.com$/.test(url.hostname)) return undefined;

	const {pathname, searchParams} = url;
	const getId = (...names: string[]) =>
		names
			.map(name => /^(\d+)(?:_\d+)?$/.exec(searchParams.get(name) ?? '')?.[1])
			.find(Boolean);

	// The number of a group of highlights is not the one of a story
	if (
		pathname.startsWith('/stories/highlights/') ||
		pathname.startsWith('/s/')
	) {
		return getId('story_media_id', 'media_id');
	}

	if (pathname.startsWith('/stories/')) {
		const id = /^\/stories\/[^/]+\/(\d+)(?:_\d+)?\/?$/.exec(pathname)?.[1];
		return id ?? getId('story_media_id', 'media_id', 'id');
	}

	// `/reels/audio/<number>` is a song
	const shortcode =
		/^(?:\/[^/]+)?\/(?:p|reels?|tv)\/(?!audio(?:\/|$))([\w-]+)(?:\/|$)/.exec(
			pathname,
		)?.[1];
	if (!shortcode) return undefined;

	const postId = getId('id', 'media_id');
	if (postId) return postId;

	let id = 0n;
	// Links to private posts append a token after the 11 characters of the code
	for (const character of shortcode.slice(0, 11)) {
		id = id * 64n + BigInt(SHORTCODE_ALPHABET.indexOf(character));
	}

	return id.toString();
}

const toFiles = (files: RawFile[] | undefined): MediaFile[] =>
	(files ?? []).flatMap(({url, width, height}) =>
		url ? [{ref: url, width, height}] : [],
	);

/** A photo or video, even if where it is did not come with it. */
export function toMedia(raw: RawMedia): Media {
	const videos = toFiles(raw.video_versions);
	const type = raw.media_type ?? (videos.length > 0 ? VIDEO : undefined);
	return {
		id: String(raw.id ?? raw.pk ?? ''),
		kind: type === VIDEO ? 'video' : 'photo',
		photos: toFiles(raw.image_versions2?.candidates),
		videos,
	};
}

function toMediaWithFiles(raw: RawMedia | undefined): Media | undefined {
	const media = raw && toMedia(raw);
	return media && media.photos.length + media.videos.length > 0
		? media
		: undefined;
}

/** A shared post, reel or story, in any of the shapes it comes in. */
export function toPost(raw: RawMedia | undefined): Post | undefined {
	if (!raw) return undefined;

	const media = raw.media ?? raw;
	const author = (media.user ?? raw.user)?.username;
	const id = media.id ?? media.pk ?? raw.id ?? raw.pk;
	if (!id || !author) return undefined;

	const preview = media.preview_medias?.[0];
	const album =
		media.carousel_media ??
		media.carousel_media_info ??
		media.carousel_media_v2;
	const {caption} = media;
	return {
		id: String(id),
		author,
		caption: typeof caption === 'string' ? caption : caption?.text,
		publishedAt: media.taken_at ? new Date(media.taken_at * 1000) : undefined,
		likeCount: media.like_count ?? 0,
		commentCount: media.comment_count ?? 0,
		items: album?.length
			? album.map(item => toMedia(item))
			: [
					toMedia({
						id: String(id),
						media_type: media.media_type ?? preview?.media_type,
						image_versions2: media.image_versions2 ?? preview?.image_versions2,
						video_versions: media.video_versions ?? preview?.video_versions,
					}),
				],
	};
}

type ShareKind = ShareMessage['shareKind'];

function parseShare(
	media: RawMedia | undefined,
	shareKind: ShareKind,
	text?: string,
): RichContent | undefined {
	const post = toPost(media);
	return post && {itemType: 'share', post, shareKind, text};
}

const storyTexts: Readonly<Record<string, string>> = {
	mention: '[Mentioned in a story]',
	reaction: '[Reacted to a story]',
};

/** A story and what was written about it; only the words once it is over. */
function parseStoryAnswer({
	media,
	type = '',
	text = '',
}: NonNullable<RawRichItem['reel_share']>): RichContent {
	const about = storyTexts[type];
	const story = toMediaWithFiles(media);
	const words = [about ?? (story ? '' : '[Replied to a story]'), text]
		.filter(Boolean)
		.join(' ');
	return (
		(story && parseShare(media, 'story', words)) ?? {
			itemType: 'placeholder',
			text: words,
		}
	);
}

function parseXmaLink(
	share: RawXmaShare | undefined,
	text: string | undefined,
): RichContent | undefined {
	if (!share?.target_url) return undefined;
	const url = parseInstagramRedirectUrl(share.target_url);
	return {itemType: 'link', link: {text: text ?? share.title_text ?? url, url}};
}

/** Something shared that is gone, or that Instagram does not let see here */
function describeMissingShare(
	share: RawXmaShare | undefined,
	shareKind: ShareKind,
): RichContent {
	logger.debug(
		`Shared ${shareKind} without media: ${describeShape(share)}, ${describeAddress(share?.target_url)}`,
	);
	const details = [
		share?.header_title_text,
		share?.title_text,
		share?.subtitle_text,
	].filter(Boolean);
	const name = {post: 'Post', reel: 'Reel', story: 'Story'}[shareKind];
	return {
		itemType: 'placeholder',
		text: `[${name} not available] ${details.join(', ')}`.trim(),
	};
}

/** Without a size, a picture cannot be shown: these are the usual ones */
const getPreviewSize = (share: RawXmaShare, shareKind: ShareKind) =>
	share.preview_width && share.preview_height
		? {width: share.preview_width, height: share.preview_height}
		: {width: 1080, height: shareKind === 'post' ? 1350 : 1920};

function parseXmaShare(
	share: RawXmaShare | undefined,
	shareKind: ShareKind,
): RichContent | undefined {
	const fetchId = getMediaIdFromUrl(share?.target_url);
	if (!share || (!fetchId && !share.preview_url)) {
		return describeMissingShare(share, shareKind);
	}

	if (!fetchId) {
		logger.debug(
			`Shared ${shareKind} without an id: ${describeAddress(share.target_url)}`,
		);
	}

	const preview: Media = {
		id: fetchId ?? '',
		kind: shareKind === 'reel' ? 'video' : 'photo',
		photos: share.preview_url
			? [{ref: share.preview_url, ...getPreviewSize(share, shareKind)}]
			: [],
		videos: [],
	};

	return {
		itemType: 'share',
		shareKind,
		fetchId,
		post: {
			id: preview.id,
			author: share.header_title_text ?? 'instagram',
			caption: share.title_text,
			likeCount: 0,
			commentCount: 0,
			items: [preview],
		},
	};
}

/** Whether a moment, 0 or missing when not set, is behind us. */
const isPast = (moment: string | number | undefined, toMilliseconds: number) =>
	Number(moment) > 0 && Number(moment) * toMilliseconds < Date.now();

function parseVisualMedia(
	item: RawRichItem,
	currentUserId: string,
): RichContent | undefined {
	const visual = item.visual_media;
	if (!visual) return undefined;

	const media = toMediaWithFiles(visual.media);
	// "Keep in chat" photos and videos are ordinary media
	if (visual.view_mode === 'permanent') {
		return media
			? {itemType: 'media', media}
			: {itemType: 'placeholder', text: '[Photo or video not available]'};
	}

	const viewMode = visual.view_mode === 'replayable' ? 'replayable' : 'once';
	const viewers = Array.isArray(visual.seen_user_ids)
		? visual.seen_user_ids.map(String)
		: [];
	const openCount = viewers.includes(currentUserId)
		? Math.max(1, viewers.length === 1 ? Number(visual.seen_count ?? 1) : 1)
		: 0;
	// The date of its address says nothing: a new one can be asked for
	const isOver =
		openCount >= MAX_OPEN_COUNTS[viewMode] ||
		(openCount > 0 && isPast(visual.replay_expiring_at_us, 1 / 1000));
	if (!isOver && !media) {
		logger.debug(
			`View-once without media: ${describeShape(visual)}; media: ${describeShape(visual.media)}`,
		);
	}

	return {
		itemType: 'view_once',
		viewMode,
		mediaKind: visual.media?.media_type === VIDEO ? 'video' : 'photo',
		media: isOver ? undefined : media,
		openCount,
		isOver,
	};
}

function parseAnimatedMedia({
	animated_media: animated,
}: RawRichItem): RichContent | undefined {
	const {id, images, is_sticker: flag} = animated ?? {};
	const isSticker =
		flag === true || flag === 1 || flag === '1' || flag === 'true';
	const sizes = [images?.fixed_height, images?.fixed_width, images?.original];
	const pictures = isSticker
		? [images?.fixed_height_still, ...sizes]
		: [...sizes, images?.fixed_height_still];
	const file = (image: RawAnimatedImage, url: string) => ({
		url,
		width: Number(image.width ?? 0),
		height: Number(image.height ?? 0),
	});
	const candidates = pictures.flatMap(image => {
		const url = [image?.url, image?.webp].find(Boolean);
		return image && url ? [file(image, url)] : [];
	});
	const video = sizes.find(image => image?.mp4);
	if (candidates.length === 0 && !video) {
		return isSticker ? {itemType: 'placeholder', text: 'Sticker'} : undefined;
	}

	const media = toMedia({
		id,
		image_versions2: {
			candidates: isSticker ? candidates : candidates.slice(0, 1),
		},
		video_versions: video?.mp4 ? [file(video, video.mp4)] : [],
	});
	return {itemType: 'media', media: isSticker ? {...media, isSticker} : media};
}

// Ten for each second: far longer than any voice message
const MAX_WAVEFORM_LENGTH = 50_000;

const parseWaveform = (data: unknown): number[] | undefined =>
	Array.isArray(data) &&
	data.length <= MAX_WAVEFORM_LENGTH &&
	data.every(value => Number.isFinite(value))
		? (data as number[])
		: undefined;

/**
 * Parses the message types beyond text, photos and links: reels, stories,
 * view-once media, voice messages and GIFs.
 *
 * @returns `undefined` when the item is of another type or lacks the media
 */
export function parseRichContent(
	item: RawRichItem,
	currentUserId: string,
): RichContent | undefined {
	switch (item.item_type) {
		case 'raven_media': {
			return parseVisualMedia(item, currentUserId);
		}

		case 'voice_media': {
			const audio = item.voice_media?.media?.audio;
			const durationMs = Number(audio?.duration);
			return audio?.audio_src
				? {
						itemType: 'voice',
						file: {ref: audio.audio_src},
						durationMs: durationMs > 0 ? durationMs : undefined,
						waveform: parseWaveform(audio.waveform_data),
					}
				: undefined;
		}

		case 'animated_media': {
			return parseAnimatedMedia(item);
		}

		case 'clip': {
			return parseShare(item.clip?.clip ?? item.clip, 'reel');
		}

		case 'felix_share': {
			return parseShare(item.felix_share?.video, 'reel');
		}

		case 'story_share': {
			const {media, message} = item.story_share ?? {};
			return (
				parseShare(media, 'story', message) ?? {
					itemType: 'placeholder',
					text: `[Story no longer available] ${message ?? ''}`.trim(),
				}
			);
		}

		case 'reel_share': {
			return parseStoryAnswer(item.reel_share ?? {});
		}

		case 'xma_clip': {
			return parseXmaShare(item.xma_clip?.[0], 'reel');
		}

		case 'xma_media_share': {
			return parseXmaShare(item.xma_media_share?.[0], 'post');
		}

		case 'xma_story_share': {
			return parseXmaShare(item.xma_story_share?.[0], 'story');
		}

		case 'xma_reel_share': {
			return parseXmaShare(item.xma_reel_share?.[0], 'story');
		}

		case 'xma_link': {
			return parseXmaLink(item.xma_link?.[0], item.text);
		}

		case 'generic_xma': {
			// Whatever has a picture and an address: not always something posted
			const share = item.generic_xma?.[0];
			return getMediaIdFromUrl(share?.target_url)
				? parseXmaShare(
						share,
						share?.target_url?.includes('/reel') ? 'reel' : 'post',
					)
				: parseXmaLink(share, item.text);
		}

		default: {
			return undefined;
		}
	}
}
