import type {tl} from '@mtcute/core';
import {decodeWaveform} from '@mtcute/core/utils.js';
import type {
	FileMessage,
	Media,
	MediaFile,
	MediaMessage,
	Message,
	PlaceholderMessage,
	ViewOnceMessage,
	VoiceMessage,
} from '../../chat/types.js';

/** What every message has, whatever is inside */
type MessageEnvelope =
	| 'id'
	| 'timestamp'
	| 'microseconds'
	| 'userId'
	| 'username'
	| 'isOutgoing'
	| 'threadId'
	| 'reactions'
	| 'repliedTo'
	| 'isEdited'
	| 'delivery';

/** Only what is inside a message */
export type ContentOf<Kind extends Message> = Kind extends unknown
	? Omit<Kind, MessageEnvelope>
	: never;

/** Where Telegram has a file, and how big it is */
export type FileToGet = {
	readonly location:
		| tl.RawInputPhotoFileLocation
		| tl.RawInputDocumentFileLocation;
	readonly dcId: number;
	readonly size: number;
};

/**
 * Takes note of where a file is. That changes every few hours: the screen gets a
 * name that stays the same.
 */
export type KeepFile = (name: string, file: FileToGet) => string;

type MediaContent =
	| ContentOf<MediaMessage>
	| ContentOf<FileMessage>
	| ContentOf<PlaceholderMessage>
	| ContentOf<ViewOnceMessage>
	| ContentOf<VoiceMessage>;

const placeholder = (text: string): ContentOf<PlaceholderMessage> => ({
	itemType: 'placeholder',
	text,
});

/** The sizes in which there is a picture; the others are only its shadow */
function getSizes(
	sizes: readonly tl.TypePhotoSize[] = [],
): Array<{type: string; w: number; h: number; size: number}> {
	return sizes
		.filter(size => size._ === 'photoSize' || size._ === 'photoSizeProgressive')
		.map(({type, w, h, ...size}) => ({
			type,
			w,
			h,
			size: size._ === 'photoSize' ? size.size : Math.max(...size.sizes),
		}));
}

function toPhotoFiles(photo: tl.RawPhoto, keep: KeepFile): MediaFile[] {
	const {id, accessHash, fileReference, dcId} = photo;
	return getSizes(photo.sizes).map(({type, w, h, size}) => ({
		ref: keep(`photo-${id.toString()}-${type}`, {
			location: {
				_: 'inputPhotoFileLocation',
				id,
				accessHash,
				fileReference,
				thumbSize: type,
			},
			dcId,
			size,
		}),
		width: w,
		height: h,
	}));
}

/** @param type of a still of it, or nothing for the whole file */
function keepDocument(
	{id, accessHash, fileReference, dcId}: tl.RawDocument,
	{type = '', size}: {type?: string; size: number},
	keep: KeepFile,
): string {
	return keep(`document-${id.toString()}-${type}`, {
		location: {
			_: 'inputDocumentFileLocation',
			id,
			accessHash,
			fileReference,
			thumbSize: type,
		},
		dcId,
		size,
	});
}

const toStills = (document: tl.RawDocument, keep: KeepFile): MediaFile[] =>
	getSizes(document.thumbs).map(({type, w, h, size}) => ({
		ref: keepDocument(document, {type, size}, keep),
		width: w,
		height: h,
	}));

/** Of what disappears after it is opened, only whether it is still there */
const toViewOnce = (
	mediaKind: Media['kind'],
	media: Media | undefined,
): ContentOf<ViewOnceMessage> => ({
	itemType: 'view_once',
	viewMode: 'once',
	mediaKind,
	media,
	openCount: media ? 0 : 1,
	isOver: !media,
});

const toCaption = (caption: string) => (caption ? {caption} : {});

export function parsePhoto(
	{photo, ttlSeconds}: tl.RawMessageMediaPhoto,
	caption: string,
	keep: KeepFile,
): MediaContent {
	const media: Media | undefined =
		photo?._ === 'photo'
			? {
					id: photo.id.toString(),
					kind: 'photo',
					photos: toPhotoFiles(photo, keep),
					videos: [],
				}
			: undefined;
	if (ttlSeconds) return toViewOnce('photo', media);
	return media
		? {itemType: 'media', media, ...toCaption(caption)}
		: placeholder('Photo: it is no longer there');
}

const findAttribute = <Kind extends tl.TypeDocumentAttribute['_']>(
	{attributes}: tl.RawDocument,
	kind: Kind,
) =>
	attributes.find(
		(
			attribute,
		): attribute is Extract<tl.TypeDocumentAttribute, {readonly _: Kind}> =>
			attribute._ === kind,
	);

/** A name to show and to save with, that cannot say in which folder */
function toFileName(name: string): string {
	const safeName = name.replaceAll(/[/\\:]/g, '_').replace(/^\.+/, '');
	return safeName === '' ? 'File' : safeName;
}

function getFileName(document: tl.RawDocument): string {
	const named = findAttribute(document, 'documentAttributeFilename');
	if (named) return toFileName(named.fileName);

	const {performer, title} =
		findAttribute(document, 'documentAttributeAudio') ?? {};
	const song = [performer, title].filter(Boolean).join(' - ');
	return song ? toFileName(`${song}.mp3`) : 'File';
}

function toVideo(
	document: tl.RawDocument,
	{w, h}: {w: number; h: number},
	cover: tl.TypePhoto | undefined,
	keep: KeepFile,
): Media {
	const {id, size} = document;
	return {
		id: id.toString(),
		kind: 'video',
		photos: [
			...(cover?._ === 'photo' ? toPhotoFiles(cover, keep) : []),
			...toStills(document, keep),
		],
		videos: [{ref: keepDocument(document, {size}, keep), width: w, height: h}],
	};
}

/** A video, a GIF, a sticker, a voice message or any other file */
export function parseDocument(
	{
		document,
		ttlSeconds,
		video: isVideo,
		round: isRound,
		voice: isVoice,
		videoCover,
	}: tl.RawMessageMediaDocument,
	caption: string,
	keep: KeepFile,
): MediaContent {
	if (document?._ !== 'document') {
		if (ttlSeconds && [isVideo, isRound].includes(true)) {
			return toViewOnce('video', undefined);
		}

		return placeholder(
			isVoice
				? 'Voice message: it is no longer there'
				: 'File: it is no longer there',
		);
	}

	const sticker = findAttribute(document, 'documentAttributeSticker');
	if (sticker) {
		const description = `${sticker.alt} Sticker`.trim();
		if (ttlSeconds) return placeholder(description);

		// Vector animations and video stickers can have a separate, ordinary still.
		const {id, mimeType, size} = document;
		const dimensions = findAttribute(document, 'documentAttributeImageSize');
		const photos = ['image/webp', 'image/png', 'image/jpeg'].includes(mimeType)
			? [
					{
						ref: keepDocument(document, {size}, keep),
						width: dimensions?.w,
						height: dimensions?.h,
					},
				]
			: toStills(document, keep);
		if (photos.length === 0) return placeholder(description);

		return {
			itemType: 'media',
			media: {
				id: id.toString(),
				kind: 'photo',
				isSticker: true,
				photos,
				videos: [],
			},
			...toCaption(caption || sticker.alt),
		};
	}

	const audio = findAttribute(document, 'documentAttributeAudio');
	if (audio?.voice) {
		// Who sent it is told when it is heard, and then it goes away: here
		// nothing could ask first
		if (ttlSeconds) {
			return placeholder(
				'Voice message to hear once: open it from the app of Telegram',
			);
		}

		return {
			itemType: 'voice',
			file: {ref: keepDocument(document, {size: document.size}, keep)},
			durationMs: audio.duration * 1000,
			waveform: audio.waveform && decodeWaveform(audio.waveform),
		};
	}

	const video = findAttribute(document, 'documentAttributeVideo');
	if (video) {
		const media = toVideo(document, video, videoCover, keep);
		return ttlSeconds
			? toViewOnce('video', media)
			: {itemType: 'media', media, ...toCaption(caption)};
	}

	// What cannot be opened once here must not become something to keep
	if (ttlSeconds) {
		return placeholder('File to open once: open it from the app of Telegram');
	}

	return {
		itemType: 'file',
		file: {ref: keepDocument(document, {size: document.size}, keep)},
		name: getFileName(document),
		size: document.size,
		...toCaption(caption),
	};
}
