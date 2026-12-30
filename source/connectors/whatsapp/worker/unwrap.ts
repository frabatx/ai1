import type {proto, WAMessage} from 'baileys';
import type {Maybe} from './maybe.js';

/**
 * WhatsApp puts what someone sent inside other messages, each of which says
 * something of it: that it disappears, that it was corrected, that it can be
 * viewed once. They can be one inside the other, in any order.
 */
const WRAPPERS = [
	'ephemeralMessage',
	'viewOnceMessage',
	'viewOnceMessageV2',
	'viewOnceMessageV2Extension',
	'documentWithCaptionMessage',
	'editedMessage',
	'associatedChildMessage',
	'pollCreationOptionImageMessage',
	'groupStatusMessage',
	'groupStatusMessageV2',
	'audioStickerMessage',
] as const satisfies ReadonlyArray<keyof proto.IMessage>;
const ONCE = new Set<string>([
	'viewOnceMessage',
	'viewOnceMessageV2',
	'viewOnceMessageV2Extension',
]);
const GROUP_STATUS = new Set<string>([
	'groupStatusMessage',
	'groupStatusMessageV2',
]);
/** Nobody wraps something this many times: what is left is not shown */
const MAX_DEPTH = 10;

export type Unwrapped = {
	readonly content: proto.IMessage | undefined;
	/** Never to treat as any other photo, video or voice */
	readonly isViewOnce: boolean;
	/** It is in a group, but among the statuses and not in its chat */
	readonly isGroupStatus: boolean;
};

/** Also inside a wrapper that nobody here knows: it is not to be wrong about */
const saysOnce = (content: proto.IMessage, depth = 0): boolean =>
	depth < MAX_DEPTH &&
	Object.entries(content).some(([name, value]) => {
		if (typeof value !== 'object' || value === null) return false;
		const {viewOnce, message} = value as {
			readonly viewOnce?: Maybe<boolean>;
			readonly message?: Maybe<proto.IMessage>;
		};
		if (ONCE.has(name) || viewOnce === true) return true;
		return typeof message === 'object' && message !== null
			? saysOnce(message, depth + 1)
			: false;
	});

/** The only place that opens what a message is wrapped in. */
export function unwrap(message: Pick<WAMessage, 'key' | 'message'>): Unwrapped {
	let content = message.message ?? undefined;
	let isGroupStatus = false;
	for (let depth = 0; content && depth < MAX_DEPTH; depth++) {
		const current: proto.IMessage = content;
		const wrapper = WRAPPERS.find(name => Boolean(current[name]));
		if (!wrapper) break;
		isGroupStatus ||= GROUP_STATUS.has(wrapper);
		content = current[wrapper]?.message ?? undefined;
	}

	return {
		content,
		isViewOnce:
			message.key.isViewOnce === true || saysOnce(message.message ?? {}),
		isGroupStatus,
	};
}

/**
 * What can be kept, or told to others, of something to view once: what it was,
 * and nothing with which to get it again.
 */
export function emptyViewOnce(content: Maybe<proto.IMessage>): proto.IMessage {
	const {imageMessage, audioMessage} = content ?? {};
	const video = content?.videoMessage ?? content?.ptvMessage;
	const {contextInfo} = imageMessage ?? video ?? audioMessage ?? {};
	const left = {viewOnce: true, contextInfo};
	if (audioMessage) return {audioMessage: {...left, ptt: true}};
	return video ? {videoMessage: left} : {imageMessage: left};
}

/** What to put in an answer of the message it is about. */
export function getQuotable(message: WAMessage): proto.IMessage {
	const {content, isViewOnce} = unwrap(message);
	if (isViewOnce) return emptyViewOnce(content);
	// It did not come here, or did not open
	return content ?? {conversation: ''};
}
