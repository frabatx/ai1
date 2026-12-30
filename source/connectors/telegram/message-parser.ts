import type {tl} from '@mtcute/core';
import {getMarkedPeerId} from '@mtcute/core/utils.js';
import type {
	LinkMessage,
	Message,
	PlaceholderMessage,
	Reaction,
	RepliedToMessage,
	TextMessage,
} from '../../chat/types.js';
import {getMessagePreviewText} from '../../chat/thread-utils.js';
import {withOpenCount} from '../../chat/view-once.js';
import {formatDuration} from '../../utils/dates.js';
import {sanitizeDeep, sanitizeText} from '../../utils/safe-content.js';
import {
	parseDocument,
	parsePhoto,
	type ContentOf,
	type FileToGet,
} from './media-parser.js';
import {toId, type People} from './people.js';

/** Enough to tell a few from many, without a list as long as a channel */
const MAX_SAME_REACTIONS = 999;
const FROM_THE_PHONE = 'open it from the app of Telegram';

export type ParseContext = {
	readonly people: People;
	/** What is known of a message, to show what a reply answers */
	readonly getKnown: (id: string) => Message | undefined;
	readonly keepFile: (ref: string, file: FileToGet) => void;
};

/** The same number is in many chats: together with the chat it is only one. */
export const toMessageId = (threadId: string, number: number): string =>
	`${threadId}/${number}`;

export const getNumber = (messageId: string): number =>
	Number(messageId.slice(messageId.lastIndexOf('/') + 1));

/** The chat that the id of a message says */
export const toThreadId = (messageId: string): string =>
	messageId.slice(0, messageId.indexOf('/'));

const placeholder = (text: string): ContentOf<PlaceholderMessage> => ({
	itemType: 'placeholder',
	text,
});

/**
 * Words can hide where they lead: it goes next to them, so that everybody sees
 * it before opening it.
 */
function showHiddenLinks(
	text: string,
	entities: readonly tl.TypeMessageEntity[] = [],
): string {
	let shown = text;
	// From the end, so that the others stay where they are
	for (const entity of [...entities].sort((a, b) => b.offset - a.offset)) {
		if (entity._ !== 'messageEntityTextUrl') continue;
		const end = entity.offset + entity.length;
		if (text.slice(entity.offset, end) === entity.url) continue;
		shown = `${shown.slice(0, end)} (${entity.url})${shown.slice(end)}`;
	}

	return shown;
}

/** Where a message leads, if it is nothing but a link */
function getOnlyLink(
	text: string,
	entities: readonly tl.TypeMessageEntity[] = [],
): string | undefined {
	const link = entities.find(
		({_: kind, offset, length}) =>
			(kind === 'messageEntityUrl' || kind === 'messageEntityTextUrl') &&
			offset === 0 &&
			length === text.length,
	);
	if (!link) return undefined;

	const url = link._ === 'messageEntityTextUrl' ? link.url : text;
	if (/^https?:\/\//i.test(url)) return url;
	// Those without anything in front are for a browser, the others may not be
	return url.includes(':') ? undefined : `https://${url}`;
}

function parseText({
	message: text,
	entities,
	media,
	richMessage,
}: tl.RawMessage): ContentOf<TextMessage | LinkMessage | PlaceholderMessage> {
	if (text === '') {
		return placeholder(
			richMessage
				? `Page with pictures and text: ${FROM_THE_PHONE}`
				: 'Message without text',
		);
	}

	const url = getOnlyLink(text, entities);
	if (url) {
		const page =
			media?._ === 'messageMediaWebPage' && media.webpage._ === 'webPage'
				? media.webpage
				: undefined;
		const title = page?.title ?? '';
		return {
			itemType: 'link',
			link: {
				url,
				text:
					title === '' ? showHiddenLinks(text, entities) : `${title} ${url}`,
			},
		};
	}

	return {itemType: 'text', text: showHiddenLinks(text, entities)};
}

const toMapLink = (
	{lat, long}: tl.RawGeoPoint,
	text: string,
): ContentOf<LinkMessage> => ({
	itemType: 'link',
	link: {
		url: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${long}#map=16/${lat}/${long}`,
		text,
	},
});

function parsePoll({poll}: tl.RawMessageMediaPoll) {
	const answers = poll.answers.flatMap(answer =>
		answer._ === 'pollAnswer' ? [`· ${answer.text.text}`] : [],
	);
	return placeholder([`Poll: ${poll.question.text}`, ...answers].join('\n'));
}

function parseContent(
	message: tl.RawMessage,
	keepFile: (name: string, file: FileToGet) => string,
) {
	const {media, entities} = message;
	const caption = showHiddenLinks(message.message, entities);
	switch (media?._) {
		case undefined:
		case 'messageMediaEmpty':
		case 'messageMediaWebPage': {
			return parseText(message);
		}

		case 'messageMediaPhoto': {
			return parsePhoto(media, caption, keepFile);
		}

		case 'messageMediaDocument': {
			return parseDocument(media, caption, keepFile);
		}

		case 'messageMediaContact': {
			const {firstName, lastName, phoneNumber} = media;
			const name = [firstName, lastName].filter(Boolean).join(' ');
			return placeholder(`Contact: ${name}, +${phoneNumber.replace('+', '')}`);
		}

		case 'messageMediaGeo': {
			return media.geo._ === 'geoPoint'
				? toMapLink(media.geo, 'Position on the map')
				: placeholder('Position');
		}

		case 'messageMediaVenue': {
			const text = [media.title, media.address].filter(Boolean).join(', ');
			return media.geo._ === 'geoPoint'
				? toMapLink(media.geo, text)
				: placeholder(text);
		}

		case 'messageMediaGeoLive': {
			return placeholder(`Position while moving: ${FROM_THE_PHONE}`);
		}

		case 'messageMediaPoll': {
			return parsePoll(media);
		}

		case 'messageMediaDice': {
			return placeholder(`${media.emoticon} ${media.value}`);
		}

		case 'messageMediaToDo': {
			return placeholder(
				[
					`List: ${media.todo.title.text}`,
					...media.todo.list.map(({title}) => `· ${title.text}`),
				].join('\n'),
			);
		}

		case 'messageMediaStory': {
			return placeholder(`Story: ${FROM_THE_PHONE}`);
		}

		case 'messageMediaGame': {
			return placeholder(`Game: ${media.game.title}`);
		}

		case 'messageMediaInvoice': {
			return placeholder(`To pay: ${media.title}`);
		}

		case 'messageMediaPaidMedia': {
			return placeholder(`Photos or videos to pay: ${FROM_THE_PHONE}`);
		}

		case 'messageMediaGiveaway':
		case 'messageMediaGiveawayResults': {
			return placeholder(`Prizes to win: ${FROM_THE_PHONE}`);
		}

		default: {
			return caption === ''
				? placeholder(`Something this app cannot show: ${FROM_THE_PHONE}`)
				: ({itemType: 'text', text: caption} as const);
		}
	}
}

function describeCall({
	video: isVideo,
	duration,
	reason,
}: tl.RawMessageActionPhoneCall): string {
	const name = isVideo ? 'Video call' : 'Call';
	if (duration) return `${name}, ${formatDuration(duration * 1000)}`;
	if (reason?._ === 'phoneCallDiscardReasonMissed')
		return `Missed ${name.toLowerCase()}`;
	return `${name} without an answer`;
}

/** What someone did in a chat without writing, in words that go after who */
function describeAction(
	action: tl.TypeMessageAction,
	{people, senderId}: {people: People; senderId: string},
): string {
	const getNames = (users: readonly number[]) =>
		users.map(id => people.getName(String(id))).join(', ');
	switch (action._) {
		case 'messageActionChatCreate':
		case 'messageActionChannelCreate': {
			return `Created "${action.title}"`;
		}

		case 'messageActionChatEditTitle': {
			return `Changed the name to "${action.title}"`;
		}

		case 'messageActionChatEditPhoto': {
			return 'Changed the picture of the chat';
		}

		case 'messageActionChatDeletePhoto': {
			return 'Removed the picture of the chat';
		}

		case 'messageActionChatAddUser': {
			return action.users.map(String).includes(senderId)
				? 'Joined'
				: `Added ${getNames(action.users)}`;
		}

		case 'messageActionChatDeleteUser': {
			return String(action.userId) === senderId
				? 'Left'
				: `Removed ${getNames([action.userId])}`;
		}

		case 'messageActionChatJoinedByLink':
		case 'messageActionChatJoinedByRequest': {
			return 'Joined';
		}

		case 'messageActionPinMessage': {
			return 'Pinned a message';
		}

		case 'messageActionHistoryClear': {
			return 'The messages were deleted';
		}

		case 'messageActionPhoneCall': {
			return describeCall(action);
		}

		case 'messageActionGroupCall': {
			return action.duration ? 'The voice chat ended' : 'Started a voice chat';
		}

		case 'messageActionInviteToGroupCall': {
			return `Invited ${getNames(action.users)} to the voice chat`;
		}

		case 'messageActionContactSignUp': {
			return 'Joined Telegram';
		}

		case 'messageActionScreenshotTaken': {
			return 'Took a screenshot';
		}

		case 'messageActionSetMessagesTTL': {
			return action.period
				? 'New messages now delete themselves after a while'
				: 'New messages no longer delete themselves';
		}

		case 'messageActionChatMigrateTo':
		case 'messageActionChannelMigrateFrom': {
			return 'The group became a bigger one';
		}

		case 'messageActionCustomAction': {
			return action.message;
		}

		case 'messageActionTopicCreate': {
			return `Started the topic "${action.title}"`;
		}

		default: {
			return `Something happened in this chat: ${FROM_THE_PHONE}`;
		}
	}
}

const toEmoji = (reaction: tl.TypeReaction): string | undefined => {
	switch (reaction._) {
		case 'reactionEmoji': {
			return sanitizeText(reaction.emoticon);
		}

		case 'reactionPaid': {
			return '⭐';
		}

		// One of those drawn by someone, that a terminal cannot show
		case 'reactionCustomEmoji': {
			return '🧩';
		}

		default: {
			return undefined;
		}
	}
};

/**
 * One for each person; when there are too many, nobody says who they are.
 *
 * @param known - Those there were, as sometimes Telegram leaves out the own ones
 */
export function parseReactions(
	{min: isPartial, results, recentReactions = []}: tl.RawMessageReactions,
	selfId: string,
	known: readonly Reaction[] = [],
): Reaction[] {
	return results.flatMap(({reaction, count, chosenOrder}) => {
		const emoji = toEmoji(reaction);
		if (!emoji) return [];
		const isOwn =
			chosenOrder !== undefined ||
			(isPartial === true &&
				known.some(one => one.senderId === selfId && one.emoji === emoji));
		const senders = new Set([
			...(isOwn ? [selfId] : []),
			...recentReactions
				.filter(recent => toEmoji(recent.reaction) === emoji)
				.map(({peerId}) => toId(peerId)),
		]);
		const named = [...senders].slice(0, count);
		const others = Math.min(count, MAX_SAME_REACTIONS) - named.length;
		return [
			...named.map(senderId => ({emoji, senderId})),
			...Array.from({length: Math.max(0, others)}, (_, index) => ({
				emoji,
				senderId: `unknown-${index}`,
			})),
		];
	});
}

/** What a message answers, or nothing if it is only in a topic of a forum */
export function getRepliedId(
	threadId: string,
	{replyTo}: tl.RawMessage | tl.RawMessageService,
): string | undefined {
	if (replyTo?._ !== 'messageReplyHeader' || !replyTo.replyToMsgId) {
		return undefined;
	}

	if (replyTo.forumTopic && !replyTo.replyToTopId) return undefined;
	const chatId = replyTo.replyToPeerId ? toId(replyTo.replyToPeerId) : threadId;
	return toMessageId(chatId, replyTo.replyToMsgId);
}

function parseRepliedTo(
	threadId: string,
	raw: tl.RawMessage,
	{people, getKnown}: ParseContext,
): RepliedToMessage | undefined {
	const id = getRepliedId(threadId, raw);
	if (!id || raw.replyTo?._ !== 'messageReplyHeader') return undefined;

	const known = getKnown(id);
	const {quoteText, replyFrom} = raw.replyTo;
	if (known) {
		return {
			id,
			userId: known.userId,
			username: known.isOutgoing ? 'You' : known.username,
			text: quoteText ?? getMessagePreviewText(known),
			itemType: known.itemType,
		};
	}

	const userId = replyFrom?.fromId && toId(replyFrom.fromId);
	return {
		id,
		userId: userId ?? '',
		username: userId
			? people.getName(userId)
			: (replyFrom?.fromName ?? 'Reply'),
		text: quoteText ?? 'to a message that is not loaded',
		itemType: 'text',
	};
}

/** Which chat a message is in. */
export const getThreadId = ({
	peerId,
}: tl.RawMessage | tl.RawMessageService): string =>
	String(getMarkedPeerId(peerId));

/** Whether a voice message was heard, or what can be opened once was opened */
export const wasOpened = (message: Message): boolean =>
	message.itemType === 'view_once'
		? message.isOver === true
		: message.itemType === 'voice' && !message.isUnheard;

/** The same message, once it was opened here or on another device */
export function toOpened(message: Message): Message {
	// Whether the others opened what was sent is not something to do here
	if (message.isOutgoing || wasOpened(message)) return message;
	if (message.itemType === 'view_once') return withOpenCount(message, 1);
	if (message.itemType !== 'voice') return message;
	const {isUnheard, ...heard} = message;
	return heard;
}

/** A message of Telegram as the screen wants it. */
export function parseMessage(
	raw: tl.TypeMessage,
	context: ParseContext,
): Message | undefined {
	if (raw._ === 'messageEmpty') return undefined;

	const {people} = context;
	const selfId = people.getSelfId() ?? '';
	const threadId = getThreadId(raw);
	const isOutgoing = raw.out === true || threadId === selfId;
	const senderId = raw.fromId
		? toId(raw.fromId)
		: isOutgoing
			? selfId
			: threadId;
	const id = toMessageId(threadId, raw.id);
	const isService = raw._ === 'messageService';
	const content = isService
		? placeholder(describeAction(raw.action, {people, senderId}))
		: parseContent(raw, (name, file) => {
				const ref = `${id}#${name}`;
				context.keepFile(ref, file);
				return ref;
			});
	// In a channel nobody can see who has heard
	const isUnheard =
		content.itemType === 'voice' &&
		raw.mediaUnread === true &&
		!isOutgoing &&
		people.get(threadId)?.kind !== 'channel';
	return sanitizeDeep<Message>({
		...content,
		...(isUnheard && {isUnheard}),
		id,
		threadId,
		timestamp: new Date(raw.date * 1000),
		// Telegram gives only the second: the number says which comes first
		microseconds: raw.date * 1_000_000 + (raw.id % 1_000_000),
		userId: senderId,
		username: people.getName(senderId),
		isOutgoing,
		...(raw.reactions && {
			reactions: parseReactions(
				raw.reactions,
				selfId,
				context.getKnown(id)?.reactions,
			),
		}),
		...(!isService && {repliedTo: parseRepliedTo(threadId, raw, context)}),
		...(!isService &&
			raw.editDate !== undefined &&
			!raw.editHide && {isEdited: true}),
	});
}
