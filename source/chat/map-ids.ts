import type {Media, MediaFile, Message, Post, Thread} from './types.js';

type Change = (id: string) => string;

const mapFile = (file: MediaFile, change: Change): MediaFile => ({
	...file,
	ref: change(file.ref),
});

const mapMedia = (media: Media, change: Change): Media => ({
	...media,
	photos: media.photos.map(file => mapFile(file, change)),
	videos: media.videos.map(file => mapFile(file, change)),
});

export const mapPost = (post: Post, change: Change): Post => ({
	...post,
	items: post.items.map(media => mapMedia(media, change)),
});

/** The same message, with every id that a service can be asked about changed. */
export function mapMessage(original: Message, change: Change): Message {
	const {id, threadId, repliedTo} = original;
	const message = {
		...original,
		id: change(id),
		threadId: change(threadId),
		repliedTo: repliedTo && {...repliedTo, id: change(repliedTo.id)},
	};
	switch (message.itemType) {
		case 'media': {
			return {...message, media: mapMedia(message.media, change)};
		}

		case 'view_once': {
			const {media} = message;
			return {...message, media: media && mapMedia(media, change)};
		}

		case 'share': {
			const {post, fetchId} = message;
			return {
				...message,
				post: mapPost(post, change),
				fetchId: fetchId === undefined ? undefined : change(fetchId),
			};
		}

		case 'file':
		case 'voice': {
			return {...message, file: mapFile(message.file, change)};
		}

		default: {
			return message;
		}
	}
}

export const mapThread = (thread: Thread, change: Change): Thread => ({
	...thread,
	id: change(thread.id),
	lastMessage: thread.lastMessage && mapMessage(thread.lastMessage, change),
	seenId: thread.seenId === undefined ? undefined : change(thread.seenId),
	personId: thread.personId === undefined ? undefined : change(thread.personId),
});
