import type {MediaDownload} from '../media/media-download.js';
import type {Photo, PhotoView} from '../media/photo.js';
import type {AppSetting} from '../utils/app-settings.js';
import type {
	MediaFile,
	Message,
	MessagePage,
	Post,
	ReactionEvent,
	SeenEvent,
	Thread,
	ThreadPage,
} from './types.js';

export type ConnectionStatus =
	| 'disconnected'
	| 'connecting'
	| 'connected'
	| 'error';

/** A part of the list of chats */
export type Folder = {
	readonly id: string;
	readonly label: string;
	/** The chats of who still waits for a yes */
	readonly isRequests?: boolean;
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
	/** Someone else has read a chat */
	seen: [event: SeenEvent];
	/** A chat has something that did not come whole: it has to be asked for */
	incomplete: [threadId: string];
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

/**
 * What the screen can ask of a messaging service. Each service has its own, and
 * whatever is particular to it stays behind this: the screen never looks inside
 * a `ref` or a `cursor`, and never asks which service it is talking to.
 *
 * What fails throws an error whose message can be shown as it is.
 */
export type Connector = {
	readonly on: Listen;
	readonly off: Listen;
	/** Name of the service, to use in a sentence */
	readonly name: string;
	/** The first one is shown at the beginning */
	readonly folders: readonly Folder[];
	/** What can be changed only for this service */
	readonly settings: readonly AppSetting[];
	readonly getUsername: () => string | undefined;

	// The live connection
	readonly getStatus: () => ConnectionStatus;
	/** A `problem` from before anyone was listening */
	readonly getProblem: () => string | undefined;
	/** Whether it could not be opened, and does not try again on its own */
	readonly isLost: () => boolean;
	/** Does nothing while it is trying on its own */
	readonly reconnect: () => Promise<void>;
	readonly close: () => Promise<void>;
	/** Runs something the user did not ask for, which a service may limit */
	readonly runInBackground: <T>(work: () => Promise<T>) => Promise<T>;
	readonly getReport: () => readonly ServiceReport[];

	// The chats
	readonly getThreads: (
		folder: string,
		options?: {readonly isNextPage?: boolean},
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

	// What is in a chat
	readonly getMessages: (
		threadId: string,
		cursor?: string,
	) => Promise<MessagePage>;
	/** A recent message as it is now, if it is still there */
	readonly getMessage: (
		threadId: string,
		messageId: string,
	) => Promise<Message | undefined>;
	readonly getPost: (id: string) => Promise<Post | undefined>;
	/** Tells the sender that view-once media was opened */
	readonly markAsOpened: (
		threadId: string,
		messageId: string,
		isReplay: boolean,
	) => Promise<void>;
	readonly download: (file: MediaFile) => MediaDownload;
	/** Where a browser can find it, if there is such a place */
	readonly getWebAddress: (file: MediaFile) => string | undefined;

	// What is sent; the answer is the id of the message
	readonly sendText: (
		threadId: string,
		text: string,
		replyTo?: Message,
	) => Promise<string>;
	readonly sendPhoto: (
		threadId: string,
		photo: Photo,
		view: PhotoView,
	) => Promise<string>;
	readonly sendVideo: (threadId: string, video: Uint8Array) => Promise<string>;
	readonly sendReaction: (
		threadId: string,
		messageId: string,
		emoji: string,
	) => Promise<void>;
	readonly unsend: (threadId: string, messageId: string) => Promise<void>;
};
