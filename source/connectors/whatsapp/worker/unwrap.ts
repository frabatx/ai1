import {WAMessageStubType, type proto, type WAMessage} from 'baileys';
import {normalizeJid} from './jid.js';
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
/** What it answers to is of another message, and says nothing of this one */
const OTHER_MESSAGE = 'contextInfo';

export type Unwrapped = {
	readonly content: proto.IMessage | undefined;
	/** Never to treat as any other photo, video or voice */
	readonly isViewOnce: boolean;
	/** It is in a group, but among the statuses and not in its chat */
	readonly isGroupStatus: boolean;
};

/**
 * One sign is enough, wherever it is: also many wrappers down, or in one that
 * nobody here knows. It is not to be wrong about.
 */
function saysOnce(content: proto.IMessage): boolean {
	const left: unknown[] = [content];
	while (left.length > 0) {
		const part = left.pop();
		if (typeof part !== 'object' || part === null) continue;
		if (ArrayBuffer.isView(part)) continue;
		for (const [name, value] of Object.entries(part)) {
			if (name === 'viewOnce' && value === true) return true;
			if (ONCE.has(name) && value) return true;
			if (name !== OTHER_MESSAGE) left.push(value);
		}
	}

	return false;
}

/** The only place that opens what a message is wrapped in. */
export function unwrap(
	message: Pick<
		WAMessage,
		'key' | 'message' | 'messageStubType' | 'messageStubParameters'
	>,
): Unwrapped {
	let content = message.message ?? undefined;
	const parameters: readonly string[] = message.messageStubParameters ?? [];
	let isGroupStatus = false;
	while (content) {
		const current: proto.IMessage = content;
		// Live deliveries have already been unwrapped by the library. A page
		// from the phone can still contain the copy for a linked device.
		const sent = current.deviceSentMessage;
		if (
			sent?.message &&
			message.key.fromMe &&
			(!sent.destinationJid ||
				normalizeJid(sent.destinationJid) ===
					normalizeJid(message.key.remoteJid))
		) {
			content = sent.message;
			continue;
		}

		const wrapper = WRAPPERS.find(name => Boolean(current[name]));
		if (!wrapper) break;
		isGroupStatus ||= GROUP_STATUS.has(wrapper);
		content = current[wrapper]?.message ?? undefined;
	}

	return {
		content,
		isViewOnce:
			message.key.isViewOnce === true ||
			(message.messageStubType === WAMessageStubType.CIPHERTEXT &&
				parameters[1]?.startsWith('view_once') === true) ||
			saysOnce(message.message ?? {}),
		isGroupStatus,
	};
}

/** The same message, that from now on is to view once whatever is in it. */
export const protect = (message: WAMessage): WAMessage => ({
	...message,
	key: {...message.key, isViewOnce: true},
});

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
