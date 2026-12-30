import type {
	LinkMessage,
	MediaCandidate,
	MediaMessage,
	MediaShareMessage,
	MessageMedia,
	PlaceholderMessage,
	Post,
	ViewOnceMessage,
	VoiceMessage,
} from '../types/instagram.js';
import {createContextualLogger} from './logger.js';
import {describeAddress, describeShape} from './shape.js';

const logger = createContextualLogger('RichMediaParser');

type RawUser = {
	pk?: number;
	id?: number;
	username?: string;
	profile_pic_url?: string;
	profilePicUrl?: string;
};

/**
 * Raw media share payload from Instagram API/MQTT.
 */
export type RawMediaSharePayload = {
	media?: RawMediaSharePayload;
	user?: RawUser;
	id?: string;
	pk?: number;
	preview_medias?: RawMediaSharePayload[];
	carousel_media?: Post['carousel_media'];
	carousel_media_info?: Post['carousel_media'];
	carousel_media_v2?: Post['carousel_media'];
	carousel_media_count?: number;
	caption?: string | {text: string};
	image_versions2?: Post['image_versions2'];
	video_versions?: Post['video_versions'];
	original_width?: number;
	original_height?: number;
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
		media?: RawMediaSharePayload;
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
	animated_media?: {id?: string; images?: {fixed_height?: RawAnimatedImage}};
	clip?: RawMediaSharePayload & {clip?: RawMediaSharePayload};
	felix_share?: {video?: RawMediaSharePayload};
	story_share?: {
		title?: string;
		message?: string;
		media?: RawMediaSharePayload;
	};
	reel_share?: {text?: string; type?: string};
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
	| ContentOf<
			MediaShareMessage,
			'mediaSharePost' | 'shareKind' | 'fetchMediaId'
	  >
	| ContentOf<
			ViewOnceMessage,
			'viewMode' | 'mediaKind' | 'media' | 'openCount' | 'isOver'
	  >
	| ContentOf<VoiceMessage, 'audioUrl' | 'durationMs' | 'waveform'>
	| ContentOf<LinkMessage, 'link'>
	| ContentOf<PlaceholderMessage, 'text'>;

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

/**
 * Try to coerce any media-share-like payload into a Post the UI can render.
 */
export function normalizeMediaShareToPost(
	rawMediaShare: RawMediaSharePayload | undefined,
): Post | undefined {
	if (!rawMediaShare) return undefined;

	const media = rawMediaShare.media ?? rawMediaShare;
	const user = media.user ?? rawMediaShare.user;
	const id = media.id ?? media.pk ?? rawMediaShare.id ?? rawMediaShare.pk;

	if (!id || !user?.username) return undefined;

	const primary = media.preview_medias?.[0] ?? media;
	const carouselMedia =
		media.carousel_media ??
		media.carousel_media_info ??
		media.carousel_media_v2;
	const captionText =
		typeof media.caption === 'string' ? media.caption : media.caption?.text;

	return {
		id: String(id),
		user: {
			pk: Number(user.pk ?? user.id ?? 0),
			username: user.username,
			profilePicUrl: user.profile_pic_url ?? user.profilePicUrl,
		},
		caption: captionText ? {text: captionText} : undefined,
		image_versions2: media.image_versions2 ?? primary.image_versions2,
		like_count: media.like_count ?? 0,
		comment_count: media.comment_count ?? 0,
		taken_at: media.taken_at ?? Math.floor(Date.now() / 1000),
		media_type: media.media_type ?? primary.media_type ?? 1,
		video_versions: media.video_versions ?? primary.video_versions,
		carousel_media_count: media.carousel_media_count ?? carouselMedia?.length,
		carousel_media: carouselMedia,
	};
}

function toMessageMedia(
	media: RawMediaSharePayload | undefined,
): MessageMedia | undefined {
	if (
		!media?.image_versions2?.candidates?.length &&
		!media?.video_versions?.length
	) {
		return undefined;
	}

	return {
		id: String(media.id ?? media.pk ?? ''),
		media_type: media.media_type ?? (media.video_versions?.length ? 2 : 1),
		image_versions2: media.image_versions2,
		video_versions: media.video_versions,
		original_width: media.original_width ?? 0,
		original_height: media.original_height ?? 0,
	};
}

type ShareKind = NonNullable<MediaShareMessage['shareKind']>;

function parseShare(
	media: RawMediaSharePayload | undefined,
	shareKind: ShareKind,
): RichContent | undefined {
	const mediaSharePost = normalizeMediaShareToPost(media);
	return mediaSharePost
		? {itemType: 'media_share', mediaSharePost, shareKind}
		: undefined;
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
	const fetchMediaId = getMediaIdFromUrl(share?.target_url);
	if (!share || (!fetchMediaId && !share.preview_url)) {
		return describeMissingShare(share, shareKind);
	}

	if (!fetchMediaId) {
		logger.debug(
			`Shared ${shareKind} without an id: ${describeAddress(share.target_url)}`,
		);
	}

	const candidates: MediaCandidate[] = share.preview_url
		? [{url: share.preview_url, ...getPreviewSize(share, shareKind)}]
		: [];

	return {
		itemType: 'media_share',
		shareKind,
		fetchMediaId,
		mediaSharePost: {
			id: fetchMediaId ?? '',
			user: {pk: 0, username: share.header_title_text ?? 'instagram'},
			caption: share.title_text ? {text: share.title_text} : undefined,
			image_versions2: {candidates},
			like_count: 0,
			comment_count: 0,
			taken_at: 0,
			media_type: shareKind === 'reel' ? 2 : 1,
		},
	};
}

/** How many times view-once media can be opened */
export const MAX_OPEN_COUNTS = {once: 1, replayable: 2} as const;

/** Whether a moment, 0 or missing when not set, is behind us. */
const isPast = (moment: string | number | undefined, toMilliseconds: number) =>
	Number(moment) > 0 && Number(moment) * toMilliseconds < Date.now();

function parseVisualMedia(
	item: RawRichItem,
	currentUserId: string,
): RichContent | undefined {
	const visual = item.visual_media;
	if (!visual) return undefined;

	const media = toMessageMedia(visual.media);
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
		mediaKind: visual.media?.media_type === 2 ? 'video' : 'photo',
		media: isOver ? undefined : media,
		openCount,
		isOver,
	};
}

function parseAnimatedMedia(item: RawRichItem): RichContent | undefined {
	const image = item.animated_media?.images?.fixed_height;
	if (!image?.url && !image?.mp4) return undefined;

	const width = Number(image.width ?? 0);
	const height = Number(image.height ?? 0);
	return {
		itemType: 'media',
		media: {
			id: item.animated_media?.id ?? '',
			media_type: image.mp4 ? 2 : 1,
			image_versions2: {
				candidates: image.url ? [{url: image.url, width, height}] : [],
			},
			video_versions: image.mp4 ? [{url: image.mp4, width, height}] : undefined,
			original_width: width,
			original_height: height,
		},
	};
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
						audioUrl: audio.audio_src,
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
			return (
				parseShare(item.story_share?.media, 'story') ?? {
					itemType: 'placeholder',
					text: `[Story no longer available] ${item.story_share?.message ?? ''}`.trim(),
				}
			);
		}

		case 'reel_share': {
			const action =
				item.reel_share?.type === 'reaction' ? 'Reacted' : 'Replied';
			return item.reel_share?.type === 'mention'
				? {itemType: 'placeholder', text: '[Mentioned in a story]'}
				: {
						itemType: 'placeholder',
						text: `[${action} to a story] ${item.reel_share?.text ?? ''}`.trim(),
					};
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
