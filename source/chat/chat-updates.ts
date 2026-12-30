import {PREVIEW_WIDTH} from '../media/photo.js';
import type {MediaToSend, MediaView} from '../media/to-send.js';
import type {Message, ReactionEvent} from './types.js';
import {
	getMessagePreviewText,
	getUpdated,
	mergeMessages,
} from './thread-utils.js';

/**
 * What comes twice says nothing new, but for view-once media: it can come first
 * without what is in it, and it can be opened elsewhere.
 */
const canSayMore = (known: Message, message: Message): boolean =>
	known.itemType === 'view_once' &&
	(message.itemType === 'view_once' ||
		(message.itemType === 'media' && !known.media));

/** Puts a message that has just arrived among the others of its chat. */
export function receiveMessage(
	messages: Message[],
	message: Message,
): Message[] {
	const known = messages.find(({id}) => id === message.id);
	if (known && !known.delivery) {
		return canSayMore(known, message)
			? replaceMessage(messages, message)
			: messages;
	}

	// What was sent from here comes back too: it takes its own place
	const sending =
		known ??
		messages.find(
			other =>
				message.isOutgoing &&
				other.delivery === 'sending' &&
				getMessagePreviewText(other) === getMessagePreviewText(message),
		);
	return mergeMessages(
		messages.filter(other => other !== sending),
		[message],
	);
}

/** Puts a message that was changed in the place of what it was. */
export const replaceMessage = (
	messages: Message[],
	changed: Message,
): Message[] =>
	messages.map(message =>
		message.id === changed.id ? getUpdated(message, changed) : message,
	);

export function addReaction(
	messages: Message[],
	{messageId, senderId, emoji}: Omit<ReactionEvent, 'threadId'>,
): Message[] {
	return messages.map(message => {
		const reactions = message.reactions ?? [];
		const isKnown = reactions.some(
			reaction => reaction.senderId === senderId && reaction.emoji === emoji,
		);
		return message.id !== messageId || isKnown
			? message
			: {...message, reactions: [...reactions, {emoji, senderId}]};
	});
}

/** A text written here, or a photo or a video sent from here */
export type OwnContent =
	| {readonly text: string}
	| {readonly media: MediaToSend; readonly view: MediaView};

export type OwnMessage = {
	readonly id: string;
	readonly threadId: string;
	readonly username: string;
	readonly content: OwnContent;
	readonly replyTo?: Message;
	readonly delivery: 'sending' | 'sent';
};

/** Where the screen finds a photo that is still only here, whole or small */
export const getOwnRef = (
	{sendingId}: MediaToSend,
	size: 'whole' | 'preview',
): string => `own:${size}:${sendingId}`;

export const isOwnRef = (ref: string): boolean => ref.startsWith('own:');

function getOwnContent(content: OwnContent) {
	if ('text' in content) return {itemType: 'text', text: content.text} as const;

	const {media, view} = content;
	const {kind, width, height} = media;
	const whole = {ref: getOwnRef(media, 'whole'), width, height};
	const preview = {
		ref: getOwnRef(media, 'preview'),
		width: PREVIEW_WIDTH,
		height: Math.round((height * PREVIEW_WIDTH) / width),
	};
	const photos = width > PREVIEW_WIDTH ? [preview, whole] : [whole];
	return view === 'keep'
		? ({
				itemType: 'media',
				media: {
					id: media.sendingId,
					kind,
					photos: kind === 'photo' ? photos : [],
					videos: [],
				},
			} as const)
		: ({
				itemType: 'view_once',
				viewMode: view,
				mediaKind: kind,
				openCount: 0,
			} as const);
}

/** Something written here, as the others will see it. */
export function makeOwnMessage(
	own: OwnMessage,
	messages: readonly Message[],
): Message {
	const {replyTo} = own;
	const last = messages.findLast(({delivery}) => delivery !== 'sending');
	return {
		id: own.id,
		threadId: own.threadId,
		...getOwnContent(own.content),
		delivery: own.delivery,
		// After the others, even if this clock and the one of the service differ
		timestamp: new Date(
			Math.max(Date.now(), (last?.timestamp.getTime() ?? 0) + 1),
		),
		userId: '',
		username: own.username,
		isOutgoing: true,
		repliedTo: replyTo && {
			id: replyTo.id,
			userId: replyTo.userId,
			username: replyTo.isOutgoing ? 'You' : replyTo.username,
			itemType: replyTo.itemType,
			text: getMessagePreviewText(replyTo),
		},
	};
}

/**
 * Adds something sent from here, first while it is on its way and then, in place
 * of `replacedId`, with the id the service gave it.
 */
export function addOwnMessage(
	messages: Message[],
	message: Message,
	replacedId?: string,
): Message[] {
	const others = messages.filter(({id}) => id !== replacedId);
	const isKnown = others.some(({id}) => id === message.id);
	return isKnown ? others : mergeMessages(others, [message]);
}
