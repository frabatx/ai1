// What the screen knows of a conversation, whichever service it comes from

/**
 * A photo, a video or a sound in one of its sizes. Only the service it comes
 * from knows how to get it from `ref`.
 */
export type MediaFile = {
	readonly ref: string;
	readonly width?: number;
	readonly height?: number;
};

export type Media = {
	readonly id: string;
	readonly kind: 'photo' | 'video';
	/** A sticker can be a picture or a video with a still. */
	readonly isSticker?: boolean;
	/** The photo, or a still of the video, in every size there is */
	readonly photos: readonly MediaFile[];
	readonly videos: readonly MediaFile[];
};

/** Something published, that someone shared in a chat */
export type Post = {
	readonly id: string;
	readonly author: string;
	readonly caption?: string;
	readonly publishedAt?: Date;
	readonly likeCount: number;
	readonly commentCount: number;
	/** More than one for an album */
	readonly items: readonly Media[];
};

export type Reaction = {
	readonly emoji: string;
	readonly senderId: string;
};

export type RepliedToMessage = {
	readonly id: string;
	readonly userId: string;
	readonly username: string;
	readonly text?: string;
	readonly itemType: string;
};

type BaseMessage = {
	/** Unique among all the chats of its service */
	readonly id: string;
	readonly timestamp: Date;
	/** The same moment as the service gives it, to put in order what is close */
	readonly microseconds?: number;
	readonly userId: string;
	readonly username: string;
	readonly isOutgoing: boolean;
	/** A service event shown in history, such as a change of group title. */
	readonly isService?: boolean;
	readonly threadId: string;
	/** For alerts about a chat that has not appeared in the list yet. */
	readonly threadInfo?: Pick<Thread, 'title' | 'isGroup' | 'muted'>;
	readonly reactions?: readonly Reaction[];
	readonly repliedTo?: RepliedToMessage;
	/** Whether who wrote it corrected it later */
	readonly isEdited?: boolean;
	/** Set on what was written here, until the service sends it back */
	readonly delivery?: 'sending' | 'sent';
};

export type TextMessage = BaseMessage & {
	readonly itemType: 'text';
	readonly text: string;
};

export type MediaMessage = BaseMessage & {
	readonly itemType: 'media';
	readonly media: Media;
	/** What was written with it */
	readonly caption?: string;
};

/** Any other file: it can only be saved */
export type FileMessage = BaseMessage & {
	readonly itemType: 'file';
	readonly file: MediaFile;
	readonly name: string;
	/** In bytes */
	readonly size?: number;
	readonly caption?: string;
};

export type LinkMessage = BaseMessage & {
	readonly itemType: 'link';
	readonly link: {readonly url: string; readonly text: string};
};

export type PlaceholderMessage = BaseMessage & {
	readonly itemType: 'placeholder';
	readonly text: string;
	/** Something shown only in the list, such as a like */
	readonly isHidden?: boolean;
};

export type ShareMessage = BaseMessage & {
	readonly itemType: 'share';
	readonly shareKind: 'post' | 'reel' | 'story';
	readonly post: Post;
	/** What was written with it, such as the answer to a story */
	readonly text?: string;
	/** Set when only a preview came with the message: the post to ask for */
	readonly fetchId?: string;
};

/** Photo or video that disappears after being opened */
export type ViewOnceMessage = BaseMessage & {
	readonly itemType: 'view_once';
	/** `replayable` media can be opened a second time */
	readonly viewMode: 'once' | 'replayable';
	readonly mediaKind: Media['kind'];
	/** Missing when it did not come: it may do so if asked again */
	readonly media?: Media;
	/** How many times the current user opened it */
	readonly openCount: number;
	/** Whether it was opened as many times as it could be */
	readonly isOver?: boolean;
};

export type VoiceMessage = BaseMessage & {
	readonly itemType: 'voice';
	readonly file: MediaFile;
	readonly durationMs?: number;
	/** How loud it is from the beginning to the end */
	readonly waveform?: readonly number[];
	/** Nobody listened to it yet, and who sent it can see that */
	readonly isUnheard?: boolean;
};

export type Message =
	| TextMessage
	| MediaMessage
	| FileMessage
	| LinkMessage
	| PlaceholderMessage
	| ShareMessage
	| ViewOnceMessage
	| VoiceMessage;

export type MessagePage = {
	/** The service actually checked the recent history for this page. */
	readonly wasChecked?: boolean;
	/** Some messages may be missing inside the latest page. Try again before marking it read. */
	readonly isIncomplete?: boolean;
	/** Oldest first */
	readonly messages: Message[];
	/** Where the older ones start; missing when there are no more */
	readonly cursor: string | undefined;
	/** Last thing the others did without writing, such as a like */
	readonly activity?: Message;
	/** Whether who writes still waits for a yes, if the service says it here */
	readonly isRequest?: boolean;
};

export type User = {
	readonly id: string;
	readonly username: string;
	readonly fullName: string;
};

export type Thread = {
	readonly id: string;
	readonly title: string;
	readonly users: readonly User[];
	readonly lastMessage?: Message;
	readonly lastActivity: Date;
	readonly unread: boolean;
	/** Put among those to read by hand, on any device */
	readonly isMarkedUnread?: boolean;
	readonly muted: boolean;
	/** Kept above the others by the user */
	readonly isPinned?: boolean;
	/** Whether the user can only read, as in a channel */
	readonly isReadOnly?: boolean;
	/** Message request that has not been accepted yet */
	readonly isRequest?: boolean;
	/** Also when only one other person is left */
	readonly isGroup?: boolean;
	/** The others have seen what was written until this moment */
	readonly seenAt?: Date;
	/** The last message they have seen, if known: many can have the same time */
	readonly seenId?: string;
	/** Someone found by searching: the chat with them is still to be opened */
	readonly personId?: string;
};

export type ThreadPage = {
	/** Some rows or previews could not be loaded. Keep previously known chats. */
	readonly isIncomplete?: boolean;
	readonly threads: Thread[];
	readonly hasMore: boolean;
};

export type ReactionEvent = Reaction & {
	readonly threadId: string;
	readonly messageId: string;
};

export type SeenEvent = {
	readonly threadId: string;
	readonly messageId: string;
};

export type RemovalEvent = {
	readonly threadId: string;
	readonly messageIds: readonly string[];
};
