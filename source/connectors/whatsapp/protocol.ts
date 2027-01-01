import zod from 'zod';
import type {Mention} from '../../chat/mentions.js';
import type {
	ConnectorEvents,
	MessagePageOptions,
	TypingAction,
} from '../../chat/connector.js';
import type {
	Message,
	MessagePage,
	Thread,
	ThreadPage,
} from '../../chat/types.js';
import type {Photo} from '../../media/photo.js';
import type {MediaView, Video} from '../../media/to-send.js';
import {sanitizeText} from '../../utils/safe-content.js';
import {callEvent, type CallInput} from './call-protocol.js';

/**
 * What the app and the process that talks to WhatsApp say to each other. That
 * process has code written by others and reads what anyone sends: whatever
 * comes from it is checked here, and is refused if it is not as expected.
 */

/** Why something did not work. Only these: a text could say anything */
const problemCodes = [
	'not-connected',
	'not-told',
	'invalid-answer',
	'uncertain',
	'refused',
	'restricted',
	'unclear',
	'phone-silent',
	'gone',
	'media-gone',
	'blocked',
	'failed',
] as const;
export type ProblemCode = (typeof problemCodes)[number];

/** Why it dropped, or does not open at all */
const dropCodes = ['interrupted', 'offline', 'blocked'] as const;
export type DropCode = (typeof dropCodes)[number];

/** Why it is not going to try again */
const endCodes = [
	'logged-out',
	'banned',
	'replaced',
	'outdated',
	'not-saved',
	'broken',
] as const;
export type EndCode = (typeof endCodes)[number];

/** The longest things that can come: the process makes them shorter */
export const limits = {id: 300, text: 100_000, name: 500, emoji: 50};

/** Nothing to draw with, and nothing to hide */
const isPlain = (value: string): boolean => /^[\u0021-\u007E]+$/.test(value);

export const isSafeId = (value: string): boolean =>
	value.length <= limits.id && isPlain(value);

const id = zod.string().refine(value => isSafeId(value));
const text = zod
	.string()
	.max(limits.text)
	.transform(value => sanitizeText(value));
// It goes in a row with other things
const name = zod
	.string()
	.max(limits.name)
	.transform(value => sanitizeText(value).replaceAll(/\s+/g, ' ').trim());
const count = zod.number().int().nonnegative();

const mediaFile = zod.object({
	ref: zod.string().max(1000),
	width: count.optional(),
	height: count.optional(),
});
const media = zod.object({
	id,
	kind: zod.enum(['photo', 'video']),
	isSticker: zod.boolean().optional(),
	photos: zod.array(mediaFile).max(10),
	videos: zod.array(mediaFile).max(10),
});
const emoji = zod
	.string()
	.max(limits.emoji)
	.transform(value => sanitizeText(value));
const reaction = zod.object({emoji, senderId: id});
const itemTypes = [
	'text',
	'media',
	'file',
	'link',
	'placeholder',
	'view_once',
	'voice',
] as const satisfies ReadonlyArray<Message['itemType']>;
const base = {
	id,
	timestamp: zod.date(),
	microseconds: zod.number().optional(),
	userId: id,
	username: name,
	isOutgoing: zod.boolean(),
	isService: zod.boolean().optional(),
	threadId: id,
	threadInfo: zod
		.object({
			title: name,
			isGroup: zod.boolean().optional(),
			muted: zod.boolean(),
		})
		.optional(),
	reactions: zod.array(reaction).max(2000).optional(),
	repliedTo: zod
		.object({
			id,
			userId: id,
			username: name,
			text: text.optional(),
			// It is written as it is
			itemType: zod.enum(itemTypes),
		})
		.optional(),
	isEdited: zod.boolean().optional(),
};

// The rest is written with numbers, as when it is copied from a browser
const address = zod
	.url({protocol: /^https?$/})
	.max(10_000)
	.refine(value => isPlain(value));

// Only the kinds WhatsApp has: a post, for example, would open other ways
const message = zod.discriminatedUnion('itemType', [
	zod.object({...base, itemType: zod.literal('text'), text}),
	zod.object({
		...base,
		itemType: zod.literal('media'),
		media,
		caption: text.optional(),
	}),
	zod.object({
		...base,
		itemType: zod.literal('file'),
		file: mediaFile,
		name,
		size: count.optional(),
		caption: text.optional(),
	}),
	zod.object({
		...base,
		itemType: zod.literal('link'),
		link: zod.object({url: address, text}),
	}),
	zod.object({
		...base,
		itemType: zod.literal('placeholder'),
		text,
		isHidden: zod.boolean().optional(),
	}),
	zod.object({
		...base,
		itemType: zod.literal('view_once'),
		viewMode: zod.literal('once'),
		mediaKind: zod.enum(['photo', 'video']),
		media: media.optional(),
		openCount: count,
		isOver: zod.boolean().optional(),
	}),
	zod.object({
		...base,
		itemType: zod.literal('voice'),
		file: mediaFile,
		durationMs: count.optional(),
		waveform: zod.array(zod.number()).max(1000).optional(),
		isUnheard: zod.boolean().optional(),
	}),
]);

const thread = zod.object({
	id,
	title: name,
	users: zod.array(zod.object({id, username: name, fullName: name})).max(5000),
	lastMessage: message.optional(),
	lastActivity: zod.date(),
	unread: zod.boolean(),
	isMarkedUnread: zod.boolean().optional(),
	muted: zod.boolean(),
	isPinned: zod.boolean().optional(),
	isReadOnly: zod.boolean().optional(),
	isGroup: zod.boolean().optional(),
	seenAt: zod.date().optional(),
	seenId: id.optional(),
	personId: id.optional(),
});
const threads = zod.array(thread).max(100_000);
const nothing = zod.undefined();

// Never pass an unchecked row to the screen. A malformed preview must not
// take the rest of the inbox with it, or be mistaken for a network outage.
const rows = zod.array(zod.unknown()).max(100_000);
const withoutPreview = thread.omit({lastMessage: true});
const threadPage = zod
	.object({threads: rows, hasMore: zod.boolean()})
	.transform(({threads: input, hasMore}, context) => {
		const threads: Thread[] = [];
		let partial = false;
		for (const row of input) {
			const parsed = thread.safeParse(row);
			if (parsed.success) threads.push(parsed.data);
			else {
				partial = true;
				const stripped = withoutPreview.safeParse(row);
				if (stripped.success) threads.push(stripped.data);
			}
		}

		if (partial && threads.length === 0) {
			context.addIssue({code: 'custom', message: 'No valid chats'});
			return zod.NEVER;
		}

		return {threads, hasMore, ...(partial ? {isIncomplete: true} : {})};
	});

/** What can be asked to the process, with what it must answer */
const answers = {
	reconnect: nothing,
	getThreads: threadPage,
	searchThreads: threads,
	searchPeople: threads,
	openPerson: thread,
	updateTyping: zod.boolean(),
	markAsSeen: nothing,
	markAsUnread: nothing,
	getMessages: zod
		.object({
			wasChecked: zod.boolean().optional(),
			isIncomplete: zod.boolean().optional(),
			messages: rows,
			cursor: zod
				.string()
				.max(limits.id + 50)
				.optional(),
		})
		.transform(page => {
			const messages = page.messages.flatMap(row => {
				const parsed = message.safeParse(row);
				return parsed.success ? [parsed.data] : [];
			});
			return messages.length === page.messages.length
				? {...page, messages}
				: {...page, messages, isIncomplete: true};
		}),
	getMessage: message.optional(),
	markAsOpened: nothing,
	sendText: id,
	sendMedia: id,
	sendReaction: nothing,
	unsend: nothing,
	logOut: nothing,
	finish: nothing,
};

/** What the process can do, one at a time or many together */
export type WorkerMethods = {
	readonly reconnect: () => Promise<void>;
	readonly getThreads: (
		folder: string,
		options: {limit: number; isNextPage: boolean},
	) => Promise<ThreadPage>;
	readonly searchThreads: (query: string) => Promise<Thread[]>;
	readonly searchPeople: (query: string) => Promise<Thread[]>;
	readonly openPerson: (personId: string) => Promise<Thread>;
	readonly updateTyping: (
		threadId: string,
		action: TypingAction,
	) => Promise<boolean>;
	readonly markAsSeen: (threadId: string, messageId: string) => Promise<void>;
	readonly markAsUnread: (threadId: string) => Promise<void>;
	readonly getMessages: (
		threadId: string,
		options: MessagePageOptions,
	) => Promise<MessagePage>;
	readonly getMessage: (
		threadId: string,
		messageId: string,
	) => Promise<Message | undefined>;
	readonly markAsOpened: (threadId: string, messageId: string) => Promise<void>;
	readonly sendText: (
		threadId: string,
		text: string,
		options: {
			/** The same if it is tried again */
			readonly sendingId: string;
			readonly replyToId?: string;
			readonly mentions?: readonly Mention[];
		},
	) => Promise<string>;
	readonly sendMedia: (
		threadId: string,
		media: OutgoingMedia,
		view: MediaView,
	) => Promise<string>;
	readonly sendReaction: (
		threadId: string,
		messageId: string,
		emoji: string,
	) => Promise<void>;
	readonly unsend: (threadId: string, messageId: string) => Promise<void>;
	/** Takes this computer away from the devices of the phone */
	readonly logOut: () => Promise<void>;
	/** Closes everything, once what has to be kept is on the disk */
	readonly finish: () => Promise<void>;
};
export type MethodName = keyof WorkerMethods;

export type OutgoingMedia =
	| Video
	| (Omit<Photo, 'preview'> & {
			/** What the others see before they load it */
			readonly thumbnail?: Uint8Array;
	  });

/** For each millisecond: slower than this, the network is likely gone */
const SLOWEST_BYTES = 100;
const MAX_UPLOAD_MS = 10 * 60_000;
/** How long a photo or a video can take to leave, depending on its size */
export const getUploadTime = ({data}: OutgoingMedia): number =>
	Math.min(10_000 + Math.ceil(data.length / SLOWEST_BYTES), MAX_UPLOAD_MS);

/** What keeps this computer linked, as the process wrote it */
export type SavedAccount = {
	readonly credentials: string;
	/** The chats without names or texts: only which, and until when */
	readonly chats: string;
	readonly keys: ReadonlyArray<readonly [name: string, value: string]>;
};

const MAX_VALUE = 20_000_000;
const accountChange = zod.object({
	credentials: zod.string().max(MAX_VALUE).optional(),
	chats: zod.string().max(MAX_VALUE).optional(),
	/** Those without a value are to forget */
	keys: zod
		.array(
			zod.tuple([
				zod.string().max(1000),
				zod.string().max(MAX_VALUE).nullable(),
			]),
		)
		.max(100_000)
		.optional(),
});
export type AccountChange = zod.infer<typeof accountChange>;

/** The events of a connector that come from here as they are */
export const liveEvents = {
	message,
	reaction: reaction.extend({threadId: id, messageId: id}),
	typing: zod.object({
		threadId: id,
		userId: id,
		username: name.optional(),
		isTyping: zod.boolean(),
	}),
	seen: zod.object({threadId: id, messageId: id}),
	change: message,
	removal: zod.object({threadId: id, messageIds: zod.array(id).max(10_000)}),
	thread,
	incomplete: id,
};
export type LiveEventName = keyof typeof liveEvents;
export type LiveEvent = {
	[Name in LiveEventName]: {
		readonly type: 'live';
		readonly name: Name;
		readonly value: ConnectorEvents[Name][0];
	};
}[LiveEventName];

const requestId = count;
const workerMessage = zod.discriminatedUnion('type', [
	/** It is there and waits for `start` */
	zod.object({type: zod.literal('ready')}),
	zod.object({type: zod.literal('pong')}),
	zod.object({
		type: zod.literal('answer'),
		id: requestId,
		value: zod.unknown(),
	}),
	zod.object({
		type: zod.literal('failure'),
		id: requestId,
		code: zod.enum(problemCodes),
	}),
	/** To keep on the disk: it goes on only once it is told that it is there */
	zod.object({type: zod.literal('save'), id: requestId, change: accountChange}),
	zod.object({
		type: zod.literal('status'),
		status: zod.enum(['connecting', 'connected', 'disconnected']),
		reason: zod.enum(dropCodes).optional(),
	}),
	zod.object({type: zod.literal('over'), reason: zod.enum(endCodes)}),
	/** To frame with the phone */
	zod.object({type: zod.literal('code'), text: zod.string().max(2000)}),
	/** The phone said yes, and then what it had to send has come */
	zod.object({type: zod.literal('linked')}),
	zod.object({type: zod.literal('settled')}),
	zod.object({
		type: zod.literal('live'),
		name: zod.enum(Object.keys(liveEvents) as [LiveEventName]),
		value: zod.unknown(),
	}),
	zod.object({
		type: zod.literal('incoming'),
		offerId: requestId,
		title: name,
		video: zod.boolean(),
	}),
	zod.object({type: zod.literal('withdraw'), offerId: requestId}),
	zod.object({type: zod.literal('video'), id: requestId, event: callEvent}),
	/** A piece of a photo, a video or a file, and its end */
	zod.object({
		type: zod.literal('piece'),
		id: requestId,
		data: zod.instanceof(Uint8Array),
	}),
	zod.object({
		type: zod.literal('end'),
		id: requestId,
		code: zod.enum(problemCodes).optional(),
	}),
]);
export type WorkerMessage = zod.infer<typeof workerMessage>;

/** What the app says to the process: there is nobody else it listens to */
export type AppMessage =
	| {readonly type: 'decline'; readonly offerId: number}
	| {readonly type: 'video'; readonly id: number; readonly event: CallInput}
	| {readonly type: 'ping'}
	| {
			readonly type: 'start';
			/** Missing to link this computer for the first time */
			readonly account?: SavedAccount;
	  }
	| {
			readonly type: 'call';
			readonly id: number;
			readonly method: MethodName;
			readonly values: readonly unknown[];
	  }
	| {readonly type: 'saved'; readonly id: number; readonly isSaved: boolean}
	| {readonly type: 'download'; readonly id: number; readonly ref: string}
	| {readonly type: 'stop'; readonly id: number};

/** @returns nothing if it is not something the process can say */
export const parseWorkerMessage = (value: unknown): WorkerMessage | undefined =>
	workerMessage.safeParse(value).data;

/** @throws if it is not what that method gives */
export const parseAnswer = (method: MethodName, value: unknown): unknown =>
	answers[method].parse(value);

export const parseLiveEvent = (
	name: LiveEventName,
	value: unknown,
): LiveEvent | undefined => {
	const {success, data} = liveEvents[name].safeParse(value);
	const event: unknown = {type: 'live', name, value: data};
	return success ? (event as LiveEvent) : undefined;
};
