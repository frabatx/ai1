import {type DirectThreadFeedResponseItemsItem} from 'instagram-private-api';
import {MessageSyncMessageTypes, type MessageSyncMessage} from 'instagram_mqtt';
import type {
	Message,
	Reaction,
	ReactionEvent,
	RepliedToMessage,
	SeenEvent,
} from '../../chat/types.js';
import {createContextualLogger} from '../../utils/logger.js';
import {sanitizeDeep, sanitizeText} from '../../utils/safe-content.js';
import {
	parseInstagramRedirectUrl,
	parseRichContent,
	toMedia,
	toPost,
	type RawMedia,
	type RawRichItem,
} from './rich-media-parser.js';
import {trustMessage} from './trusted-media.js';

const logger = createContextualLogger('MessageParser');

// We remove the item_type field to redefine it with proper type discrimination
type ThreadBaseItem = Omit<DirectThreadFeedResponseItemsItem, 'item_type'>;

// The types of instagram-private-api are older than what Instagram answers.
// Here thread_id may be missing, unlike in MessageSyncMessage
type ThreadGenericMessageItem = ThreadBaseItem & {
	media: MessageSyncMessage['media'];
	reactions: MessageSyncMessage['reactions'];
	replied_to_message?: RawRepliedToMessage;
};

type ThreadCommonMessageItem = ThreadGenericMessageItem & {
	item_type: Exclude<
		MessageSyncMessageTypes,
		MessageSyncMessageTypes.ActionLog | MessageSyncMessageTypes.Link
	>;
};

type RealLinkMessageItem = ThreadGenericMessageItem & {
	item_type: MessageSyncMessageTypes.Link;
	link?: {
		text: string;
		link_context: {
			link_url: string;
			link_title: string;
			link_summary: string;
			link_image_url: string;
		};
		mutation_token: string;
		client_context: string;
	};
	text?: string;
};

type ActionLogItem = ThreadBaseItem & {
	item_type: MessageSyncMessageTypes.ActionLog;
	action_log: {
		description: string;
		bold: [unknown];
		text_attributes: [unknown];
		text_parts: [
			{
				text: string;
			},
		];
		is_reaction_log: true;
	};
	hide_in_thread: 1 | 0;
};

/**
 * MediaShare item type for shared posts (not reels).
 * The media_share field contains the full post data.
 */
type MediaShareItem = ThreadGenericMessageItem & {
	item_type: MessageSyncMessageTypes.MediaShare;
	media_share?: RawMedia;
	xma_media_share?: RawMedia;
	direct_media_share?: RawMedia;
};

type RealChatItem =
	| ThreadCommonMessageItem
	| RealLinkMessageItem
	| ActionLogItem
	| MediaShareItem;

type RawRepliedToMessage = {
	item_id: string;
	user_id: number;
	text?: string;
	item_type: string;
};

/**
 * The context required by the parser to resolve user information.
 */
export type MessageParsingContext = {
	userCache: Map<string, string>;
	currentUserId: string;
};

/**
 * Options to configure message parsing behavior.
 */
export type MessageParsingOptions = {
	isPreview: boolean;
};

const defaultParsingOptions: MessageParsingOptions = {
	isPreview: false,
};

/**
 * A standalone helper to get a username from a cache.
 * @param userId The user ID to look up.
 * @param userCache A map of user IDs to usernames.
 * @param currentUserId The ID of the current logged-in user.
 * @returns The username, 'You', or a default string.
 */
function getUsernameFromCache(
	userId: number,
	userCache: Map<string, string>,
	currentUserId: string,
): string {
	const userIdString = String(userId);
	if (userIdString === currentUserId) {
		return 'You';
	}

	const username = userCache.get(userIdString);
	return username ?? `User_${userId}`;
}

/**
 * Parses the `reactions` object from a message item.
 * @param reactions The raw reactions object from the API/realtime payload.
 * @returns An array of parsed `Reaction` objects or undefined.
 */
function parseReactions(
	reactions: MessageSyncMessage['reactions'],
): Reaction[] | undefined {
	if (!reactions || (reactions.likes_count === 0 && !reactions.emojis)) {
		return undefined;
	}

	const parsed: Reaction[] = [];

	if (reactions.likes) {
		for (const like of reactions.likes) {
			parsed.push({emoji: '❤️', senderId: like.sender_id.toString()});
		}
	}

	if (reactions.emojis) {
		for (const emojiReaction of reactions.emojis) {
			parsed.push({
				emoji: emojiReaction.emoji,
				senderId: emojiReaction.sender_id.toString(),
			});
		}
	}

	return parsed.length > 0 ? parsed : undefined;
}

/**
 * A shared parser for message items from any source (API or Realtime).
 * @param item The raw message item object, likely MessageSyncMessage type from realtime
 * @param context The context needed for parsing (e.g., user cache).
 * @param options Parsing options and configuration.
 * @returns A structured `Message` object or undefined if parsing fails.
 *
 * @note MessageSyncMessage is the well-typed interface from MQTT library
 *       DirectThreadFeedResponseItemsItem from typescript-private-api can also be used,
 *       but it must be cast to any because entries like media are not defined on the type
 */
export function parseMessageItem(
	item: RealChatItem,
	threadId: string,
	context: MessageParsingContext,
	options: MessageParsingOptions = defaultParsingOptions,
): Message | undefined {
	if (!item.item_id) return undefined;

	try {
		const message = parseItem(item, threadId, context, options);
		return message && trustMessage(sanitizeDeep(message));
	} catch (error) {
		// One message in an unknown shape must not hide the whole conversation
		logger.error('Failed to parse a message', error);
		return {
			id: item.item_id,
			timestamp: new Date(Number(item.timestamp) / 1000),
			userId: String(item.user_id),
			username: sanitizeText(
				getUsernameFromCache(
					item.user_id,
					context.userCache,
					context.currentUserId,
				),
			),
			isOutgoing: String(item.user_id) === context.currentUserId,
			threadId,
			itemType: 'placeholder',
			text: '[This message cannot be shown here]',
		};
	}
}

/** What Instagram adds to a chat without showing it there, such as a like */
export const isHiddenItem = (item: unknown): boolean => {
	const {item_type: type, hide_in_thread: isHidden} = (item ??
		{}) as Partial<ActionLogItem>;
	return type === MessageSyncMessageTypes.ActionLog && isHidden !== 0;
};

function parseItem(
	item: RealChatItem,
	threadId: string,
	context: MessageParsingContext,
	options: MessageParsingOptions,
): Message | undefined {
	const userId = item.user_id.toString();
	const timestamp = new Date(Number(item.timestamp) / 1000);

	const repliedToMessage =
		item.item_type === MessageSyncMessageTypes.ActionLog
			? undefined
			: item.replied_to_message;
	const repliedTo: RepliedToMessage | undefined = repliedToMessage
		? {
				id: repliedToMessage.item_id,
				userId: repliedToMessage.user_id.toString(),
				text: repliedToMessage.text,
				itemType: repliedToMessage.item_type,
				username: getUsernameFromCache(
					repliedToMessage.user_id,
					context.userCache,
					context.currentUserId,
				),
			}
		: undefined;

	const baseMessage = {
		id: item.item_id,
		timestamp,
		microseconds: Number(item.timestamp),
		userId,
		username: getUsernameFromCache(
			Number(userId),
			context.userCache,
			context.currentUserId,
		),
		isOutgoing: userId === context.currentUserId,
		threadId,
		reactions: (item as ThreadGenericMessageItem).reactions
			? parseReactions((item as ThreadGenericMessageItem).reactions)
			: undefined,
		repliedTo,
	};

	switch (item.item_type) {
		case MessageSyncMessageTypes.Text: {
			return {...baseMessage, itemType: 'text', text: item.text ?? ''};
		}

		case MessageSyncMessageTypes.Media: {
			const {media} = item;
			if (!media) {
				return {
					...baseMessage,
					itemType: 'placeholder',
					text: '[Unsupported Media]',
				};
			}

			return {
				...baseMessage,
				itemType: 'media',
				media: toMedia(media as RawMedia),
			};
		}

		case MessageSyncMessageTypes.Link: {
			if (item.link) {
				return {
					...baseMessage,
					itemType: 'link',
					link: {
						text: item.link.text,
						url: parseInstagramRedirectUrl(item.link.link_context.link_url),
					},
				};
			}

			if (item.text) {
				return {
					...baseMessage,
					itemType: 'link',
					link: {
						text: item.text,
						url: item.text,
					},
				};
			}

			return {
				...baseMessage,
				itemType: 'placeholder',
				text: '[Sent a link]',
			};
		}

		case MessageSyncMessageTypes.Like: {
			return {
				...baseMessage,
				itemType: 'placeholder',
				text: '[Sent a ❤️]',
			};
		}

		case MessageSyncMessageTypes.MediaShare: {
			const mediaShareItem = item as MediaShareItem;
			const mediaShare =
				mediaShareItem.media_share ??
				mediaShareItem.xma_media_share ??
				mediaShareItem.direct_media_share ??
				(mediaShareItem.media as RawMedia | undefined);

			const post = toPost(mediaShare);

			if (!post) {
				return {
					...baseMessage,
					itemType: 'placeholder',
					text: '[Shared a post]',
				};
			}

			return {
				...baseMessage,
				itemType: 'share',
				shareKind: 'post',
				post,
			};
		}

		case MessageSyncMessageTypes.ActionLog: {
			if (options.isPreview || !isHiddenItem(item)) {
				return {
					...baseMessage,
					itemType: 'placeholder',
					text: item.action_log.description,
					isHidden: isHiddenItem(item),
				};
			}

			return undefined;
		}

		default: {
			const content = parseRichContent(
				item as unknown as RawRichItem,
				context.currentUserId,
			);
			if (content) {
				return {...baseMessage, ...content};
			}

			return {
				...baseMessage,
				itemType: 'placeholder',
				text: `[Unsupported Type: ${item.item_type}]`,
			};
		}
	}
}

type CreateReactionEventMessage = {
	path: string;
	thread_id: string;
	emoji: string;
};

// When a user reacts to a message, Instagram may also send another realtime event like "user reacted emoji to your message".
// This has nothing to do with the actual reaction on the message itself, and contains almost no useful information.
/**
 * A standalone helper to parse reaction events from mqtt realtime data.
 * @param wrapper The raw event wrapper from realtime.on('message').
 * @returns A structured `ReactionEvent` object or undefined if parsing fails.
 */
export function parseReactionEvent(
	message: CreateReactionEventMessage,
): ReactionEvent | undefined {
	try {
		if (!message?.path || !message.thread_id) {
			return undefined;
		}

		// Parse the path: /direct_v2/threads/{thread_id}/items/{item_id}/reactions/likes/{user_id}
		const pathMatch =
			/\/direct_v2\/threads\/([^/]+)\/items\/([^/]+)\/reactions\/(?:likes|emojis)\/([^/]+)/.exec(
				message.path,
			);

		if (!pathMatch) {
			return undefined;
		}

		const [, threadId, messageId, senderId] = pathMatch;

		if (!threadId || !messageId || !senderId) {
			return undefined;
		}

		return {
			threadId,
			messageId,
			senderId,
			emoji: message.emoji || '❤',
		};
	} catch {
		return undefined;
	}
}

type SeenEventMessage = {
	path: string;
	thread_id: string;
	item_id: string;
};

/** Who has read a chat, and until where. */
export function parseSeenEvent(
	seenEvent: SeenEventMessage,
): (SeenEvent & {readonly userId: string}) | undefined {
	try {
		if (!seenEvent?.path || !seenEvent.thread_id) {
			return undefined;
		}

		// Parse the path: /direct_v2/threads/{thread_id}/participants/{user_id}/has_seen
		const pathMatch =
			/\/direct_v2\/threads\/([^/]+)\/participants\/([^/]+)\/has_seen/.exec(
				seenEvent.path,
			);

		if (!pathMatch) {
			return undefined;
		}

		const [, threadId, userId] = pathMatch;

		if (!threadId || !userId) {
			return undefined;
		}

		return {
			threadId,
			userId,
			messageId: seenEvent.item_id,
		};
	} catch {
		return undefined;
	}
}

/**
 * Until when the others have read a chat, out of the times Instagram gives for
 * each person, in microseconds.
 */
export function getSeenByOthersAt(
	lastSeenAt: unknown,
	currentUserId: string,
): Date | undefined {
	if (typeof lastSeenAt !== 'object' || !lastSeenAt) return undefined;

	const times = Object.entries(lastSeenAt)
		.filter(([userId]) => userId !== currentUserId)
		.map(([, seen]) => Number((seen as {timestamp?: string})?.timestamp) / 1000)
		.filter(time => time > 0);
	return times.length > 0 ? new Date(Math.max(...times)) : undefined;
}
