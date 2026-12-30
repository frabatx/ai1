import type {
	ChatState,
	Message,
	ReactionEvent,
	ViewOnceMessage,
} from './types.js';
import {getMessagePreviewText, mergeMessages} from './thread-utils.js';

/** Whether a view-once message came without what the other one has. */
const isPartOf = (message: Message, other: Message): boolean =>
	message.itemType === 'view_once' &&
	!message.media &&
	(other.itemType === 'media' ||
		(other.itemType === 'view_once' && other.media !== undefined));

/** Puts a message that has just arrived in its chat, if it is the open one. */
export function receiveMessage(state: ChatState, message: Message): ChatState {
	if (state.currentThread?.id !== message.threadId) return state;

	const known = state.messages.find(({id}) => id === message.id);
	if (known && !known.delivery && !isPartOf(known, message)) return state;

	// What was sent from here comes back too: it takes its own place
	const sending = state.messages.find(
		other =>
			message.isOutgoing &&
			other.delivery === 'sending' &&
			getMessagePreviewText(other) === getMessagePreviewText(message),
	);
	return {
		...state,
		messages: mergeMessages(
			state.messages.filter(other => other !== sending),
			[message],
		),
	};
}

/** Puts a message that was changed in the place of what it was. */
export const replaceMessage = (
	messages: Message[],
	changed: Message,
): Message[] =>
	messages.map(message => (message.id === changed.id ? changed : message));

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

/** A text written here, or a photo sent from here that disappears */
export type OwnMessage = {
	readonly id: string;
	readonly threadId: string;
	readonly replyTo?: Message;
	readonly delivery: 'sending' | 'sent';
} & ({readonly text: string} | {readonly view: ViewOnceMessage['viewMode']});

/** @param lastTime of the message it goes after */
export function makeOwnMessage(
	own: OwnMessage & {readonly username: string},
	lastTime: number,
): Message {
	const {replyTo} = own;
	return {
		id: own.id,
		threadId: own.threadId,
		...('text' in own
			? {itemType: 'text', text: own.text}
			: {
					itemType: 'view_once',
					viewMode: own.view,
					mediaKind: 'photo',
					openCount: 0,
				}),
		delivery: own.delivery,
		// After the others, even if this clock and the one of the service differ
		timestamp: new Date(Math.max(Date.now(), lastTime + 1)),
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
 * Shows something sent from here, first while it is on its way and then, in place of
 * `replacedId`, with the id the service gave it.
 */
export function addOwnMessage(
	state: ChatState,
	message: Message,
	replacedId?: string,
): ChatState {
	const others = state.messages.filter(({id}) => id !== replacedId);
	const isOpen = state.currentThread?.id === message.threadId;
	const isKnown = others.some(({id}) => id === message.id);
	return {
		...state,
		messages: !isOpen || isKnown ? others : [...others, message],
	};
}
