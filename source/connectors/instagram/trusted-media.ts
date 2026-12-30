import type {Media, MediaFile, Message, Post} from '../../chat/types.js';
import {isGifHost, isInstagramHost} from './known-servers.js';
import {areGifsShown} from './settings.js';

const isOn = (address: string, isKnownHost: (host: string) => boolean) => {
	if (!URL.canParse(address)) return false;
	const {protocol, hostname, port, username, password} = new URL(address);
	return (
		protocol === 'https:' &&
		isKnownHost(hostname) &&
		`${port}${username}${password}` === ''
	);
};

/** Whether an address that came with a message can be downloaded or opened. */
export const isTrustedAddress = (
	address: string,
	canBeGif = areGifsShown(),
): boolean =>
	isOn(address, isInstagramHost) || (canBeGif && isOn(address, isGifHost));

const trustFiles = (files: readonly MediaFile[]) =>
	files.filter(({ref}) => isTrustedAddress(ref));

const trustMedia = (media: Media): Media => ({
	...media,
	photos: trustFiles(media.photos),
	videos: trustFiles(media.videos),
});

/** Removes from a post every address outside Instagram. */
export const trustPost = (post: Post): Post => ({
	...post,
	items: post.items.map(item => trustMedia(item)),
});

const isGif = ({photos, videos}: Media) =>
	[...photos, ...videos].some(({ref}) => isOn(ref, isGifHost));

/** Removes from a message every media address outside Instagram. */
export function trustMessage(message: Message): Message {
	switch (message.itemType) {
		case 'media': {
			if (isGif(message.media) && !areGifsShown()) {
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

		case 'share': {
			return {...message, post: trustPost(message.post)};
		}

		case 'voice': {
			if (isTrustedAddress(message.file.ref, false)) return message;
			const {file, durationMs, waveform, ...rest} = message;
			return {...rest, itemType: 'placeholder', text: '[Voice message]'};
		}

		default: {
			return message;
		}
	}
}
