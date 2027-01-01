import type {MediaDownload} from '../media/media-download.js';
import type {MediaToSend, MediaView} from '../media/to-send.js';
import type {AppSetting} from '../utils/app-settings.js';
import type {IncomingCall, VideoCall} from './video-call.js';
import type {Mention} from './mentions.js';
import type {
	Media,
	MediaFile,
	Message,
	MessagePage,
	Post,
	ReactionEvent,
	RemovalEvent,
	SeenEvent,
	Thread,
	ThreadPage,
	User,
} from './types.js';

export type ConnectionStatus =
	| 'disconnected'
	| 'connecting'
	| 'connected'
	| 'error';

/** What tells a service from the others */
export type ServiceInfo = {
	/** For commands, settings and files, such as `instagram` */
	readonly id: string;
	/** To use in a sentence */
	readonly name: string;
	/** Two letters, for the rows of a list */
	readonly shortName: string;
	/** Its colours, that fade into each other around what people share */
	readonly colors: readonly [string, ...string[]];
	/** Opt in to checking recent conversations even while live updates work. */
	readonly historyCheckMs?: number;
	/** A confirmed reply can finish reading the messages visible at submission. */
	readonly readOnReply?: boolean;
};

/** A part of the list of chats */
export type Folder = {
	readonly id: string;
	readonly label: string;
	/** The chats of who still waits for a yes */
	readonly isRequests?: boolean;
};

/** No draft text ever belongs to a typing update. */
export type TypingAction = 'subscribe' | 'start' | 'stop';

/** A short-lived hint from another device. No message or read receipt. */
export type TypingEvent = {
	readonly threadId: string;
	readonly userId: string;
	readonly username?: string;
	readonly isTyping: boolean;
};

export type ConnectorEvents = {
	/** With the reason, when the connection dropped */
	status: [status: ConnectionStatus, reason?: string];
	/** Something the user should know, and that does not go away on its own */
	problem: [text: string];
	message: [message: Message];
	/** Something to read that is not a message, such as a like */
	activity: [message: Message];
	reaction: [event: ReactionEvent];
	incoming: [call: IncomingCall];
	typing: [event: TypingEvent];
	/** Someone else has read a chat */
	seen: [event: SeenEvent];
	/** Something already told is no longer as it was, such as a text corrected */
	change: [message: Message];
	/** Messages that whoever wrote them took back */
	removal: [event: RemovalEvent];
	/** A chat is no longer as it was: read, muted or renamed on another device */
	thread: [thread: Thread];
	/** A chat has something that did not come whole: it has to be asked for */
	incomplete: [threadId: string];
	/** The folders are no longer the same */
	// eslint-disable-next-line @typescript-eslint/no-restricted-types -- it says no more
	folders: [];
};

type AllOf<Union> = (
	Union extends unknown ? (each: Union) => void : never
) extends (all: infer All) => void
	? All
	: never;

/** As in an `EventEmitter`, which would also take names that do not exist */
type Listen = AllOf<
	{
		[Name in keyof ConnectorEvents]: (
			name: Name,
			listener: (...values: ConnectorEvents[Name]) => void,
		) => unknown;
	}[keyof ConnectorEvents]
>;

/** A line of the settings about how a service is doing */
export type ServiceReport = {
	readonly text: string;
	readonly isWarning?: boolean;
};

export type PageOptions = {
	/**
	 * How many to get. If there are as many, that many come and all together: if
	 * the service gives fewer at a time, the connector asks more than once
	 */
	readonly limit: number;
};

export type MessagePageOptions = PageOptions & {
	readonly cursor?: string;
	/** Check again after reconnecting or on request, even with a full cached page. */
	readonly recheck?: boolean;
};

export type TextOptions = {
	readonly mentions?: readonly Mention[];
	/**
	 * The same every time the same text is tried again, and another one for any
	 * other: a service that can tell takes it only once
	 */
	readonly sendingId: string;
	/** The message that it answers */
	readonly replyTo?: Message;
};

/**
 * What the screen can ask of a messaging service. Each service has its own, and
 * whatever is particular to it stays behind this: the screen never looks inside
 * a `ref` or a `cursor`, and never asks which service it is talking to. Its ids
 * are its own: the `Hub` tells them from those of the other services.
 *
 * What fails throws an error whose message can be shown as it is.
 */
export type Connector = {
	readonly on: Listen;
	readonly off: Listen;
	/** The first one is always there: the others can come later */
	readonly folders: readonly Folder[];
	/** What can be changed only for this service */
	readonly settings: readonly AppSetting[];
	readonly getUsername: () => string | undefined;
	/** When the service lists only some members, include known authors too. */
	readonly getMentionUsers?: (
		users: readonly User[],
		authors: readonly Message[],
	) => readonly User[];

	// The live connection
	readonly getStatus: () => ConnectionStatus;
	/** A `problem` from before anyone was listening */
	readonly getProblem: () => string | undefined;
	/** Whether it could not be opened, and does not try again on its own */
	readonly isLost: () => boolean;
	/** Asks the service to retry now if possible */
	readonly reconnect: () => Promise<void>;
	readonly close: () => Promise<void>;
	/** Runs something the user did not ask for, which a service may limit */
	readonly runInBackground: <T>(work: () => Promise<T>) => Promise<T>;
	readonly getReport: () => readonly ServiceReport[];

	// The chats
	readonly getThreads: (
		folder: string,
		options: PageOptions & {readonly isNextPage?: boolean},
	) => Promise<ThreadPage>;
	readonly searchThreads: (query: string) => Promise<Thread[]>;
	readonly searchPeople: (query: string) => Promise<Thread[]>;
	/** The chat with someone found by `searchPeople` */
	readonly openPerson: (personId: string) => Promise<Thread>;
	readonly acceptRequest: (threadId: string) => Promise<void>;
	/** @param isLive - whether the message came with the live connection */
	readonly markAsSeen: (
		threadId: string,
		messageId: string,
		isLive: boolean,
	) => Promise<void>;
	readonly markAsUnread: (threadId: string) => Promise<void>;
	/** Preparing the prompt must never call someone or access devices. */
	readonly incomingCall?: IncomingCall | undefined;
	readonly videoCall?: (threadId: string) => VideoCall | undefined;
	/** Whether the hint was sent. The other device may still ignore it. */
	readonly updateTyping?: (
		threadId: string,
		action: TypingAction,
	) => Promise<boolean>;

	// What is in a chat
	/** The latest ones, or those before a `cursor` */
	readonly getMessages: (
		threadId: string,
		options: MessagePageOptions,
	) => Promise<MessagePage>;
	/** A recent message as it is now, if it is still there */
	readonly getMessage: (
		threadId: string,
		messageId: string,
	) => Promise<Message | undefined>;
	readonly getPost: (id: string) => Promise<Post | undefined>;
	/** Tells who sent it that view-once media was opened, or a voice heard */
	readonly markAsOpened: (
		threadId: string,
		messageId: string,
		isReplay: boolean,
	) => Promise<void>;
	readonly download: (file: MediaFile) => MediaDownload;
	/** Where a browser can find it, if there is such a place */
	readonly getWebAddress: (file: MediaFile) => string | undefined;

	// What is sent
	/** @returns the id of the message */
	readonly sendText: (
		threadId: string,
		text: string,
		options: TextOptions,
	) => Promise<string>;
	/**
	 * How many photos and videos can go together: the screen splits the others in
	 * more messages. More than 1 only if they all arrive or none does
	 */
	readonly maxMediaTogether: number;
	/** For how long what is sent there can be seen; the first is the usual one */
	readonly getMediaViews: (
		threadId: string,
		kind: Media['kind'],
	) => readonly MediaView[];
	/**
	 * Sends photos and videos, no more than `maxMediaTogether`. If it is tried
	 * again they have the same `sendingId`, and then also the same view and the
	 * same others with them.
	 *
	 * @returns the id of each message, in the same order
	 */
	readonly sendMedia: (
		threadId: string,
		media: readonly MediaToSend[],
		view: MediaView,
	) => Promise<string[]>;
	readonly sendReaction: (
		threadId: string,
		messageId: string,
		emoji: string,
	) => Promise<void>;
	readonly unsend: (threadId: string, messageId: string) => Promise<void>;
};
