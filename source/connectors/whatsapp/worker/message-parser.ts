import {Buffer} from 'node:buffer';
import {
	toNumber,
	WAMessageStubType as Stub,
	type proto,
	type WAMessage,
} from 'baileys';
import type {MediaFile, Message} from '../../../chat/types.js';
import {limits} from '../protocol.js';
import {normalizeJid} from './jid.js';
import type {Maybe} from './maybe.js';
import {unwrap} from './unwrap.js';

type BaseKey =
	| 'id'
	| 'timestamp'
	| 'microseconds'
	| 'userId'
	| 'username'
	| 'isOutgoing'
	| 'threadId'
	| 'reactions'
	| 'repliedTo'
	| 'isEdited'
	| 'delivery';
type ContentOf<Each> = Each extends Message ? Omit<Each, BaseKey> : never;
/** What a message says, without who, where and when */
export type Content = ContentOf<Message>;

/** `file` is what was sent, `still` a small picture that came with it */
export type FilePart = 'file' | 'still';

export type ParserContext = {
	readonly getName: (jid: Maybe<string>) => string;
	readonly makeRef: (part: FilePart) => string;
};

/** Something with a content to download, or already here */
export type DownloadableNode =
	| proto.Message.IImageMessage
	| proto.Message.IVideoMessage
	| proto.Message.IAudioMessage
	| proto.Message.IDocumentMessage
	| proto.Message.IStickerMessage;

const onceOnPhone = 'View once: it can only be opened on your phone';
const onlyOnPhone = 'This can only be seen on your phone';

const clip = (text: Maybe<string>, max = limits.text): string =>
	(text ?? '').slice(0, max);

const placeholder = (text: string): Content => ({
	itemType: 'placeholder',
	text: clip(text),
});

/** Not a path, whoever sent it wrote there. */
export function toFileName(name: Maybe<string>): string {
	const last = clip(name, 1000).split(/[/\\]/).at(-1) ?? '';
	return last.replace(/^\.+/, '').trim().slice(0, limits.name) || 'Document';
}

const toCount = (value: unknown): number | undefined => {
	const number = toNumber(value as number);
	return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

function toLink(address: Maybe<string>): string | undefined {
	if (!address) return undefined;
	try {
		const url = new URL(
			/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`,
		);
		const isWeb = url.protocol === 'https:' || url.protocol === 'http:';
		return isWeb && url.href.length < 10_000 ? url.href : undefined;
	} catch {
		return undefined;
	}
}

/** The names of who is mentioned take the place of their numbers. */
function writeMentions(
	text: Maybe<string>,
	contextInfo: Maybe<proto.IContextInfo>,
	{getName}: ParserContext,
): string {
	let written = clip(text);
	for (const jid of contextInfo?.mentionedJid ?? []) {
		const [user] = normalizeJid(jid).split('@');
		if (user) written = written.replaceAll(`@${user}`, `@${getName(jid)}`);
	}

	return clip(written);
}

function parseText(
	{text, matchedText, contextInfo}: proto.Message.IExtendedTextMessage,
	context: ParserContext,
): Content {
	const written = writeMentions(text, contextInfo, context);
	const url = toLink(matchedText);
	// Where it goes must be the same that is written
	return url && matchedText && written.includes(matchedText)
		? {itemType: 'link', link: {url, text: written}}
		: {itemType: 'text', text: written};
}

const toFile = (
	{width, height}: {width?: Maybe<number>; height?: Maybe<number>},
	{makeRef}: ParserContext,
): MediaFile => ({
	ref: makeRef('file'),
	width: toCount(width),
	height: toCount(height),
});

function parsePhotoOrVideo(
	kind: 'photo' | 'video',
	node: proto.Message.IImageMessage | proto.Message.IVideoMessage,
	context: ParserContext,
): Content {
	const file = toFile(node, context);
	const still = {ref: context.makeRef('still')};
	const media = {
		id: file.ref,
		kind,
		photos:
			kind === 'photo' ? [file] : node.jpegThumbnail?.length ? [still] : [],
		videos: kind === 'video' ? [file] : [],
	} as const;
	const caption = writeMentions(node.caption, node.contextInfo, context);
	return {itemType: 'media', media, caption: caption || undefined};
}

function parseSticker(
	node: proto.Message.IStickerMessage,
	context: ParserContext,
): Content {
	const {pngThumbnail, emojis, accessibilityLabel, mediaKey, directPath, url} =
		node;
	const label = clip([accessibilityLabel, emojis].find(Boolean), 200);
	const photos: MediaFile[] = [];
	if (pngThumbnail?.length) photos.push({ref: context.makeRef('still')});
	const hasFile = Boolean(directPath) || Boolean(url);
	if (
		mediaKey?.length &&
		hasFile &&
		!node.isLottie &&
		(!node.mimetype || node.mimetype === 'image/webp')
	) {
		photos.push(toFile(node, context));
	}

	const [first] = photos;
	if (!first) return placeholder(label ? `Sticker: ${label}` : 'Sticker');
	return {
		itemType: 'media',
		media: {id: first.ref, kind: 'photo', isSticker: true, photos, videos: []},
		caption: label || undefined,
	};
}

function parseAudio(
	{ptt, seconds, waveform, mimetype, fileLength}: proto.Message.IAudioMessage,
	{makeRef}: ParserContext,
): Content {
	const file = {ref: makeRef('file')};
	const durationMs = (toCount(seconds) ?? 0) * 1000 || undefined;
	if (ptt) {
		return {
			itemType: 'voice',
			file,
			durationMs,
			waveform: waveform?.length ? [...waveform].slice(0, 1000) : undefined,
		};
	}

	const type = /^audio\/([a-z\d]+)/.exec(mimetype ?? '')?.[1] ?? 'mpeg';
	const extension = {mpeg: 'mp3', mp4: 'm4a'}[type] ?? type;
	return {
		itemType: 'file',
		file,
		name: `Audio.${extension}`,
		size: toCount(fileLength),
	};
}

function parseLocation(
	{
		degreesLatitude,
		degreesLongitude,
		name,
		address,
	}: proto.Message.ILocationMessage,
	label: string,
): Content {
	const place = [name, address].filter(Boolean).join(', ');
	const text = clip(place ? `${label}: ${place}` : label);
	const isKnown =
		Number.isFinite(degreesLatitude) && Number.isFinite(degreesLongitude);
	return isKnown
		? {
				itemType: 'link',
				link: {
					url: `https://www.openstreetmap.org/?mlat=${degreesLatitude}&mlon=${degreesLongitude}#map=17/${degreesLatitude}/${degreesLongitude}`,
					text,
				},
			}
		: placeholder(text);
}

const getPoll = (
	content: proto.IMessage,
): Maybe<proto.Message.IPollCreationMessage> =>
	content.pollCreationMessage ??
	content.pollCreationMessageV2 ??
	content.pollCreationMessageV3 ??
	content.pollCreationMessageV4?.message?.pollCreationMessage ??
	content.pollCreationMessageV5 ??
	content.pollCreationMessageV6;

/** Texts with buttons and lists, that companies send. */
const getCompanyText = ({
	buttonsMessage,
	templateMessage,
	listMessage,
	interactiveMessage,
	buttonsResponseMessage,
	listResponseMessage,
	templateButtonReplyMessage,
	interactiveResponseMessage,
}: proto.IMessage): string | undefined => {
	const template =
		templateMessage?.hydratedTemplate ??
		templateMessage?.hydratedFourRowTemplate;
	const texts = [
		buttonsMessage?.contentText,
		template?.hydratedContentText,
		listMessage?.description,
		listMessage?.title,
		interactiveMessage?.body?.text,
		buttonsResponseMessage?.selectedDisplayText,
		listResponseMessage?.title,
		templateButtonReplyMessage?.selectedDisplayText,
		interactiveResponseMessage?.body?.text,
	];
	return texts.find(Boolean) ?? undefined;
};

/** What has nothing to show: it changes something else, or is for the apps. */
const SILENT = new Set<string>([
	'albumMessage',
	'chat',
	'encCommentMessage',
	'encEventResponseMessage',
	'encReactionMessage',
	'eventCoverImage',
	'fastRatchetKeySenderKeyDistributionMessage',
	'groupRootKeyShare',
	'keepInChatMessage',
	'messageContextInfo',
	'messageHistoryBundle',
	'pinInChatMessage',
	'placeholderMessage',
	'pollAddOptionMessage',
	'pollUpdateMessage',
	'protocolMessage',
	'reactionMessage',
	'rootSecretDistributeMessage',
	'secretEncryptedMessage',
	'senderKeyDistributionMessage',
	'stickerSyncRmrMessage',
]);

function parseOther(
	content: proto.IMessage,
	context: ParserContext,
): Content | undefined {
	const poll = getPoll(content);
	if (poll) {
		const options = (poll.options ?? []).map(({optionName}) => optionName);
		return placeholder(`Poll: ${poll.name ?? ''} (${options.join(', ')})`);
	}

	const {
		contactMessage,
		contactsArrayMessage,
		groupInviteMessage,
		eventMessage,
		callLogMesssage: call,
		lottieStickerMessage,
	} = content;
	if (contactMessage) {
		return placeholder(`Contact: ${contactMessage.displayName ?? ''}`);
	}

	if (contactsArrayMessage) {
		const names = (contactsArrayMessage.contacts ?? []).map(
			({displayName}) => displayName,
		);
		return placeholder(`Contacts: ${names.join(', ')}`);
	}

	if (groupInviteMessage) {
		return placeholder(
			`Invitation to the group ${groupInviteMessage.groupName ?? ''}`,
		);
	}

	if (eventMessage) return placeholder(`Event: ${eventMessage.name ?? ''}`);
	if (call) return placeholder(call.isVideo ? 'Video call' : 'Voice call');
	if (lottieStickerMessage) return placeholder('Sticker');

	const text = getCompanyText(content);
	if (text) {
		return {itemType: 'text', text: writeMentions(text, undefined, context)};
	}

	const isSilent = Object.entries(content).every(
		([name, value]) =>
			value === null || value === undefined || SILENT.has(name),
	);
	return isSilent ? undefined : placeholder(onlyOnPhone);
}

/** Who a service message is about: written as a name, or as many things. */
function readParticipant(parameter: string): string {
	try {
		const {id, phoneNumber, lid} = JSON.parse(parameter) as Record<
			string,
			string | undefined
		>;
		return id ?? phoneNumber ?? lid ?? '';
	} catch {
		return parameter;
	}
}

/** What happened to a chat, in the words of who reads it. */
function parseServiceMessage(
	{messageStubType: type, messageStubParameters, key}: WAMessage,
	{getName}: ParserContext,
): Content | undefined {
	const parameters: readonly string[] = messageStubParameters ?? [];
	const isUnopened = type === Stub.CIPHERTEXT;
	// WhatsApp gave it only to the phone: the library may leave nothing else
	if (
		key.isViewOnce === true ||
		(isUnopened && parameters[1]?.startsWith('view_once') === true)
	) {
		return placeholder(onceOnPhone);
	}

	const who = getName(key.participant ?? key.remoteJid);
	const others = parameters
		.map(parameter => getName(readParticipant(parameter)))
		.join(', ');
	switch (type) {
		case Stub.CIPHERTEXT: {
			return placeholder(
				parameters[1] === 'sender_drop' || parameters[1] === 'hosted'
					? onlyOnPhone
					: 'Waiting for this message, which may take a while',
			);
		}

		case Stub.GROUP_CREATE: {
			return placeholder(`${who} created the group`);
		}

		case Stub.GROUP_CHANGE_SUBJECT: {
			return placeholder(`${who} named the group ${parameters[0] ?? ''}`);
		}

		case Stub.GROUP_CHANGE_ICON: {
			return placeholder(`${who} changed the picture of the group`);
		}

		case Stub.GROUP_CHANGE_DESCRIPTION: {
			return placeholder(`${who} changed the description of the group`);
		}

		case Stub.GROUP_CHANGE_ANNOUNCE: {
			return placeholder(`${who} changed who can write in the group`);
		}

		case Stub.GROUP_PARTICIPANT_ADD:
		case Stub.GROUP_PARTICIPANT_INVITE:
		case Stub.GROUP_PARTICIPANT_ACCEPT:
		case Stub.GROUP_PARTICIPANT_ADD_REQUEST_JOIN: {
			return placeholder(`${others} joined the group`);
		}

		case Stub.GROUP_PARTICIPANT_REMOVE: {
			return placeholder(`${who} removed ${others} from the group`);
		}

		case Stub.GROUP_PARTICIPANT_LEAVE: {
			return placeholder(`${others} left the group`);
		}

		case Stub.GROUP_PARTICIPANT_PROMOTE: {
			return placeholder(`${others} can now manage the group`);
		}

		case Stub.GROUP_PARTICIPANT_DEMOTE: {
			return placeholder(`${others} can no longer manage the group`);
		}

		case Stub.CHANGE_EPHEMERAL_SETTING: {
			return placeholder(
				Number(parameters[0]) > 0
					? `${who} turned on disappearing messages`
					: `${who} turned off disappearing messages`,
			);
		}

		case Stub.E2E_IDENTITY_CHANGED: {
			return placeholder(`The security code of ${others || who} changed`);
		}

		case Stub.CALL_MISSED_VOICE:
		case Stub.CALL_MISSED_GROUP_VOICE: {
			return placeholder('Missed voice call');
		}

		case Stub.CALL_MISSED_VIDEO:
		case Stub.CALL_MISSED_GROUP_VIDEO: {
			return placeholder('Missed video call');
		}

		default: {
			// Many are only for the apps: nobody would know what they mean
			return undefined;
		}
	}
}

/** The part of a message with something to download. */
export function getDownloadable(message: WAMessage):
	| {
			readonly type: 'image' | 'video' | 'audio' | 'document' | 'sticker';
			readonly node: DownloadableNode;
	  }
	| undefined {
	const {content} = unwrap(message);
	if (!content) return undefined;

	const {imageMessage, videoMessage, ptvMessage} = content;
	const {audioMessage, documentMessage, stickerMessage} = content;
	const video = videoMessage ?? ptvMessage;
	if (imageMessage) return {type: 'image', node: imageMessage};
	if (video) return {type: 'video', node: video};
	if (audioMessage) return {type: 'audio', node: audioMessage};
	if (documentMessage) return {type: 'document', node: documentMessage};
	if (stickerMessage) return {type: 'sticker', node: stickerMessage};
	const vector = content.lottieStickerMessage?.message?.stickerMessage;
	return vector
		? {type: 'sticker', node: {...vector, isLottie: true}}
		: undefined;
}

/** The small picture that came with a message, if there is one. */
export function getStill(message: WAMessage): Uint8Array | undefined {
	const node = getDownloadable(message)?.node;
	if (!node) return undefined;
	const still =
		'pngThumbnail' in node && node.pngThumbnail
			? node.pngThumbnail
			: 'jpegThumbnail' in node
				? node.jpegThumbnail
				: undefined;
	return still?.length ? Buffer.from(still) : undefined;
}

/** What a message answers to, how long it stays and who it names. */
export function getContextInfo(
	message: WAMessage,
): proto.IContextInfo | undefined {
	const {content = {}} = unwrap(message);
	for (const value of Object.values(content) as unknown[]) {
		if (typeof value !== 'object' || value === null) continue;
		const {contextInfo} = value as {contextInfo?: Maybe<proto.IContextInfo>};
		if (contextInfo) return contextInfo;
	}

	return undefined;
}

/**
 * What a message says, for the screen.
 *
 * @returns nothing when there is nothing to show, as for what only changes
 * another message
 */
export function parseContent(
	message: WAMessage,
	context: ParserContext,
): Content | undefined {
	const {content, isViewOnce, isGroupStatus} = unwrap(message);
	if (
		isGroupStatus ||
		message.isGroupStatus === true ||
		message.statusKind === 'group'
	) {
		return undefined;
	}

	if (!content || message.messageStubType === Stub.CIPHERTEXT) {
		return parseServiceMessage(message, context);
	}

	const downloadable = getDownloadable(message);
	const {type: fileType = ''} = downloadable ?? {};
	if (isViewOnce && !['image', 'video', 'audio'].includes(fileType)) {
		return placeholder(onceOnPhone);
	}

	const {conversation, extendedTextMessage} = content;
	const {locationMessage, liveLocationMessage} = content;
	if (conversation) return {itemType: 'text', text: clip(conversation)};
	if (extendedTextMessage) return parseText(extendedTextMessage, context);
	if (locationMessage) return parseLocation(locationMessage, 'Location');
	if (liveLocationMessage) {
		return parseLocation(liveLocationMessage, 'Live location');
	}

	if (!downloadable) return parseOther(content, context);

	const {type, node} = downloadable;
	switch (type) {
		case 'image':
		case 'video': {
			const kind = type === 'image' ? 'photo' : 'video';
			const parsed = parsePhotoOrVideo(kind, node, context);
			if (!isViewOnce || parsed.itemType !== 'media') return parsed;
			// One of mine is not for me to open, and a small copy says too much
			const canOpen = node.mediaKey?.length && message.key.fromMe !== true;
			const {photos} = parsed.media;
			const media = {...parsed.media, photos: kind === 'photo' ? photos : []};
			return {
				itemType: 'view_once',
				viewMode: 'once',
				mediaKind: kind,
				media: canOpen ? media : undefined,
				openCount: 0,
			};
		}

		case 'audio': {
			return isViewOnce
				? placeholder('Voice message to hear once: only on your phone')
				: parseAudio(node, context);
		}

		case 'sticker': {
			return parseSticker(node, context);
		}

		case 'document': {
			const {fileName, title, fileLength, caption, contextInfo} =
				node as proto.Message.IDocumentMessage;
			return {
				itemType: 'file',
				file: {ref: context.makeRef('file')},
				name: toFileName(fileName ?? title),
				size: toCount(fileLength),
				caption: writeMentions(caption, contextInfo, context) || undefined,
			};
		}
	}
}
