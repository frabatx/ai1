import fs from 'node:fs/promises';
import path from 'node:path';
import {fileTypeFromBuffer} from 'file-type';
import {formatSize} from '../utils/text-utils.js';
import {getVideoInfo} from './mp4-index.js';
import {
	makeSendingId,
	preparePhotoApart,
	type Photo,
	type PhotoQuality,
} from './photo.js';

/** How long the other person can see a photo or a video */
export type MediaView = 'keep' | 'once' | 'replayable';

export const mediaViewLabels: Readonly<Record<MediaView, string>> = {
	keep: 'Keep in chat',
	once: 'View once',
	replayable: 'Allow replay',
};

/** A video ready to be sent, as it was in its file: an MP4 or a MOV */
export type Video = {
	readonly kind: 'video';
	readonly data: Uint8Array;
	/** As it is seen, also when it was filmed with the phone on its side */
	readonly width: number;
	readonly height: number;
	readonly durationMs: number;
	/** The same if it is sent again, as for a photo */
	readonly sendingId: string;
};

export type MediaToSend = Photo | Video;

export const getPhotoQuality = (media: readonly MediaToSend[]): PhotoQuality =>
	media.find(item => item.kind === 'photo')?.quality ?? 'standard';

/** `photo`, `3 photos`, `2 photos and 1 video` */
export function describeMedia(
	media: ReadonlyArray<Pick<MediaToSend, 'kind'>>,
): string {
	if (media.length === 1) return media[0]!.kind;
	return (['photo', 'video'] as const)
		.map(kind => {
			const {length} = media.filter(item => item.kind === kind);
			return length > 0 ? `${length} ${kind}${length > 1 ? 's' : ''}` : '';
		})
		.filter(Boolean)
		.join(' and ');
}

/**
 * The same photos and videos, as if they were never sent: who receives them
 * twice must not take them for the first ones.
 */
export const renewMedia = (media: readonly MediaToSend[]): MediaToSend[] =>
	media.map(item => ({...item, sendingId: makeSendingId()}));

export const notMediaMessage = 'Only photos and MP4 or MOV videos can be sent';

/** It has to stay in memory until it is sent */
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/x-m4v']);

/** What a file is, if it can be sent */
export const getMediaKind = (mime = ''): MediaToSend['kind'] | undefined => {
	if (mime.startsWith('image/')) return 'photo';
	return VIDEO_TYPES.has(mime) ? 'video' : undefined;
};

function prepareVideo(data: Uint8Array): Video {
	const info = getVideoInfo(data);
	if (!info) throw new Error('This video cannot be read');
	return {kind: 'video', data, ...info, sendingId: makeSendingId()};
}

/** Prepares what is inside a file, whatever its name says. */
export async function prepareMedia(
	file: Uint8Array,
	quality?: PhotoQuality,
): Promise<MediaToSend> {
	const {mime} = (await fileTypeFromBuffer(file)) ?? {};
	switch (getMediaKind(mime)) {
		case 'photo': {
			return preparePhotoApart(file, quality);
		}

		case 'video': {
			return prepareVideo(file);
		}

		default: {
			throw new Error(notMediaMessage);
		}
	}
}

export async function readMedia(
	filePath: string,
	quality?: PhotoQuality,
): Promise<MediaToSend> {
	const {size} = await fs.stat(filePath);
	if (size > MAX_FILE_BYTES) {
		throw new Error(
			`${path.basename(filePath)} is too big: up to ${formatSize(MAX_FILE_BYTES)} can be sent`,
		);
	}

	return prepareMedia(await fs.readFile(filePath), quality);
}
