export type Reaction = {
	emoji: string;
	senderId: string;
};

export type ReactionEvent = {
	threadId: string;
	itemId: string;
	userId: string;
	emoji: string;
	timestamp: Date;
};

export type SeenEvent = {
	threadId: string;
	userId: string;
	itemId: string;
	timestamp: Date;
};

export type Link = {
	url: string;
	text: string;
};

// IMPORTANT: This field is neglected by both the API and MQTT, but apparently exists on both!
export type RepliedToMessage = {
	id: string;
	userId: string;
	username: string;
	text?: string;
	itemType: string;
};

export type Message =
	| TextMessage
	| MediaMessage
	| LinkMessage
	| PlaceholderMessage
	| MediaShareMessage
	| ViewOnceMessage
	| VoiceMessage;

type BaseMessage = {
	id: string;
	timestamp: Date;
	/** The same moment as Instagram gives it, to put in order what is close */
	microseconds?: number;
	userId: string;
	username: string;
	isOutgoing: boolean;
	threadId: string;
	reactions?: Reaction[];
	repliedTo?: RepliedToMessage;
	item_id?: string;
	client_context?: string;
	/** Set on what was written here, until Instagram sends it back */
	delivery?: 'sending' | 'sent';
};

export type TextMessage = {
	itemType: 'text';
	text: string;
} & BaseMessage;

export type MediaMessage = {
	itemType: 'media';
	media: MessageMedia;
} & BaseMessage;

export type LinkMessage = {
	itemType: 'link';
	link: Link;
} & BaseMessage;

export type PlaceholderMessage = {
	itemType: 'placeholder';
	text: string;
	/** Something Instagram shows only in the list, such as a like */
	isHidden?: boolean;
} & BaseMessage;

export type MediaShareMessage = {
	itemType: 'media_share';
	mediaSharePost: Post;
	mediaShareIndex?: number;
	/** What was shared, a post when missing */
	shareKind?: 'post' | 'reel' | 'story';
	/** Set when only a preview came with the message: id of the media to fetch */
	fetchMediaId?: string;
} & BaseMessage;

/** Photo or video that disappears after being opened */
export type ViewOnceMessage = {
	itemType: 'view_once';
	/** `replayable` media can be opened a second time */
	viewMode: 'once' | 'replayable';
	mediaKind: 'photo' | 'video';
	/** Missing when Instagram did not send it: it may do so if asked again */
	media?: MessageMedia;
	/** How many times the current user opened it */
	openCount: number;
	/** Whether it was opened as many times as it could be */
	isOver?: boolean;
} & BaseMessage;

export type VoiceMessage = {
	itemType: 'voice';
	audioUrl: string;
	durationMs?: number;
	/** How loud it is from the beginning to the end */
	waveform?: readonly number[];
} & BaseMessage;

export type MessageMedia = {
	id: string;
	media_type: number; // 1 for image, 2 for video
	image_versions2?: {
		candidates: MediaCandidate[];
	};
	video_versions?: MediaCandidate[];
	original_width: number;
	original_height: number;
};

/** Sections of the inbox, as in the Instagram app */
export type InboxFolder = 'primary' | 'general' | 'requests';

export type Thread = {
	id: string;
	title: string;
	users: User[];
	lastMessage?: Message;
	lastActivity: Date;
	unread: boolean;
	/** Put among those to read by hand, on any device */
	isMarkedUnread?: boolean;
	muted: boolean;
	/** Message request that has not been accepted yet */
	isRequest?: boolean;
	/** Also when only one other person is left */
	isGroup?: boolean;
	/** The others have seen what was written until this moment */
	seenAt?: Date;
};

export type User = {
	pk: string;
	username: string;
	fullName: string;
	profilePicUrl?: string;
	isVerified: boolean;
};

export type ProfileInfo = {
	pk: string;
	username: string;
	fullName: string;
	profilePicUrl?: string;
	isVerified: boolean;
	isPrivate: boolean;
	biography: string;
	followerCount: number;
	followingCount: number;
	mediaCount: number;
	externalUrl?: string;
};

export type ChatState = {
	currentThread?: Thread;
	threads: Thread[];
	messages: Message[];
	loading: boolean;
	loadingMoreThreads?: boolean;
	error?: string;
	messageCursor?: string;
	hasMoreThreads?: boolean;
	/** An id and not a position: messages can be added on both sides */
	selectedMessageId: string | undefined;
	isSelectionMode: boolean;
};

export type AuthState = {
	isLoggedIn: boolean;
	username?: string;
	userId?: string;
	loading: boolean;
	error?: string;
};

export type BaseMedia = {
	id: string;
	media_type: number;
	image_versions2?: {
		candidates: MediaCandidate[];
	};
	video_versions?: MediaCandidate[];
};

export type MediaItemMetadata = {
	user: {
		pk: number;
		username: string;
		full_name?: string;
		profilePicUrl?: string;
	};
	taken_at: number;
};

export type ListMediaItem<
	T extends BaseMedia & MediaItemMetadata = BaseMedia & MediaItemMetadata,
	M = undefined,
> = {
	pk: string;
	label: string;
	fullName?: string;
	content: T[];
	additional_metadata?: M;
};

export type CarouselItem = BaseMedia & MediaItemMetadata;

export type PostMetadata = {
	caption?: {
		text: string;
	};
	like_count: number;
	comment_count: number;
	carousel_media_count?: number;
};

export type Story = BaseMedia &
	MediaItemMetadata & {
		reel_mentions?: ReelMention[];
	};

export type ReelMention = {
	user: {
		pk: number;
		username: string;
		full_name: string;
		profile_pic_url: string;
	};
};

export type Post = BaseMedia &
	MediaItemMetadata &
	PostMetadata & {
		carousel_media?: CarouselItem[];
	};

export type MediaCandidate = {
	url: string;
	width: number;
	height: number;
};
