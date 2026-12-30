import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import {fileTypeFromBuffer} from 'file-type';
import {getVideoInfo} from './mp4-index.js';
import {makeSendingId, preparePhoto, type Photo} from './photo.js';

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
export async function prepareMedia(file: Uint8Array): Promise<MediaToSend> {
	const {mime} = (await fileTypeFromBuffer(file)) ?? {};
	switch (getMediaKind(mime)) {
		case 'photo': {
			return preparePhoto(file);
		}

		case 'video': {
			return prepareVideo(file);
		}

		default: {
			throw new Error('Only photos and MP4 or MOV videos can be sent');
		}
	}
}

export const readMedia = async (filePath: string): Promise<MediaToSend> =>
	prepareMedia(Buffer.from(await fs.readFile(filePath)));
