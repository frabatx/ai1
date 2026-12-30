import {
	MtArgumentError,
	MtcuteError,
	MtPeerNotFoundError,
	MtUnsupportedError,
	tl,
} from '@mtcute/core';
import {getFloodWait} from './request-guard.js';

export const loginAgainMessage =
	'Telegram asks you to log in again: quit and run "ai1 login telegram"';

/** Something Telegram refused, in words to show */
export class TelegramError extends Error {
	override name = 'TelegramError';
	/** What Telegram calls it, such as `CHAT_WRITE_FORBIDDEN` */
	readonly kind: string;
	/** For the logs */
	readonly status: number;

	constructor(message: string, {code, text}: tl.RpcError) {
		super(message);
		this.kind = getKind(text);
		this.status = code;
	}
}

/** It never left this computer: there is no connection */
export class NotConnectedError extends Error {
	override name = 'NotConnectedError';

	constructor() {
		super('There is no connection to Telegram');
	}

	get code() {
		return 'ENETUNREACH';
	}
}

/** Telegram did not answer: it may have done what it was asked */
export class NoAnswerError extends Error {
	override name = 'NoAnswerError';

	constructor(cause: unknown) {
		super('Telegram did not answer', {cause});
	}

	get code() {
		return 'ETIMEDOUT';
	}
}

/** Whether Telegram no longer knows the key that was saved. */
export const isLoggedOut = (error: unknown): boolean =>
	error instanceof TelegramError && error.message === loginAgainMessage;

/** Without what changes each time, such as how long to wait */
const getKind = (text: string): string =>
	/^[\w%]{1,80}$/.test(text)
		? text.replaceAll('%d', 'N').replaceAll(/\d+/g, 'N')
		: 'UNKNOWN';

const formatWait = (seconds: number): string => {
	const [amount, unit] =
		seconds < 60
			? [seconds, 'second']
			: seconds < 3600
				? [Math.ceil(seconds / 60), 'minute']
				: [Math.ceil(seconds / 3600), 'hour'];
	return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
};

const explanations: ReadonlyArray<[kinds: RegExp, text: string]> = [
	[
		/^AUTH_KEY|^SESSION_(?:REVOKED|EXPIRED)|^USER_DEACTIVATED/,
		loginAgainMessage,
	],
	[
		/^API_ID/,
		'Telegram does not know these app codes: check them on my.telegram.org',
	],
	[
		/^PEER_FLOOD$/,
		'Telegram limited this account: write to @SpamBot to know until when',
	],
	[/^USER_IS_BLOCKED$/, 'This person does not want messages from you'],
	[/^YOU_BLOCKED_USER$/, 'You blocked this person'],
	[/^INPUT_USER_DEACTIVATED$/, 'This account no longer exists'],
	[
		/^PRIVACY_PREMIUM_REQUIRED$/,
		'This person gets messages only from contacts and who has Premium',
	],
	[
		/^ALLOW_PAYMENT_REQUIRED/,
		'Writing here has a price: do it from the app of Telegram',
	],
	[/^MESSAGE_TOO_LONG$/, 'Too long: Telegram takes up to 4096 characters'],
	[/^MEDIA_CAPTION_TOO_LONG$/, 'What is written with it is too long'],
	[/^MESSAGE_DELETE_FORBIDDEN$/, 'This message cannot be taken back'],
	[
		/^(?:MESSAGE_ID|MSG_ID|REPLY_MESSAGE_ID|REPLY_TO)_INVALID$/,
		'This message is no longer there',
	],
	[/^REACTION/, 'This reaction cannot be used here'],
	[
		/^(?:CHANNEL_PRIVATE|CHANNEL_INVALID|CHAT_FORBIDDEN|CHAT_ID_INVALID|PEER_ID_INVALID|USER_NOT_PARTICIPANT)$/,
		'You are no longer in this chat',
	],
	[
		/_FORBIDDEN$|^USER_BANNED_IN_CHANNEL$|^CHAT_RESTRICTED$|^CHAT_ADMIN_REQUIRED$/,
		'This chat does not allow it',
	],
	[
		/^(?:PHOTO|IMAGE|VIDEO|MEDIA|FILE|TTL|MULTI_MEDIA)_/,
		'Telegram did not take this file',
	],
];

const explainRefusal = (error: tl.RpcError): string => {
	const {code, text} = error;
	// The library takes the number out of the text
	const {seconds} = error as {seconds?: number};
	const wait = getFloodWait(text) ?? seconds;
	if (wait !== undefined) {
		return text.startsWith('SLOWMODE')
			? `In this group you can write only now and then: wait ${formatWait(wait)}`
			: `Telegram asks to wait ${formatWait(wait)} before trying again`;
	}

	const known = explanations.find(([kinds]) => kinds.test(text));
	if (known) return known[1];
	return code >= 500 || code < 0
		? 'Telegram has a problem of its own: try again later'
		: `Telegram refused it (${getKind(text)})`;
};

/** Reasons that can be written whole in the logs, each as Telegram calls it */
const loggedKinds: ReadonlySet<string> = new Set([
	'ALLOW_PAYMENT_REQUIRED',
	'ALLOW_PAYMENT_REQUIRED_N',
	'API_ID_INVALID',
	'API_ID_PUBLISHED_FLOOD',
	'AUTH_KEY_DUPLICATED',
	'AUTH_KEY_INVALID',
	'AUTH_KEY_PERM_EMPTY',
	'AUTH_KEY_UNREGISTERED',
	'CHANNEL_INVALID',
	'CHANNEL_PRIVATE',
	'CHAT_ADMIN_REQUIRED',
	'CHAT_FORBIDDEN',
	'CHAT_GUEST_SEND_FORBIDDEN',
	'CHAT_ID_INVALID',
	'CHAT_RESTRICTED',
	'CHAT_SEND_MEDIA_FORBIDDEN',
	'CHAT_SEND_PHOTOS_FORBIDDEN',
	'CHAT_SEND_PLAIN_FORBIDDEN',
	'CHAT_SEND_VIDEOS_FORBIDDEN',
	'CHAT_WRITE_FORBIDDEN',
	'FILE_PARTS_INVALID',
	'FILE_PART_N_MISSING',
	'FILE_REFERENCE_EXPIRED',
	'FILE_REFERENCE_INVALID',
	'FLOOD_PREMIUM_WAIT_N',
	'FLOOD_WAIT_N',
	'IMAGE_PROCESS_FAILED',
	'INPUT_USER_DEACTIVATED',
	'MEDIA_EMPTY',
	'MEDIA_INVALID',
	'MESSAGE_DELETE_FORBIDDEN',
	'MESSAGE_ID_INVALID',
	'MESSAGE_TOO_LONG',
	'MSG_ID_INVALID',
	'MULTI_MEDIA_TOO_LONG',
	'PEER_FLOOD',
	'PEER_ID_INVALID',
	'PHOTO_EXT_INVALID',
	'PHOTO_INVALID',
	'PHOTO_INVALID_DIMENSIONS',
	'PHOTO_SAVE_FILE_INVALID',
	'PRIVACY_PREMIUM_REQUIRED',
	'RANDOM_ID_DUPLICATE',
	'REACTIONS_TOO_MANY',
	'REACTION_EMPTY',
	'REACTION_INVALID',
	'REPLY_MESSAGE_ID_INVALID',
	'REPLY_TO_INVALID',
	'SESSION_EXPIRED',
	'SESSION_REVOKED',
	'SLOWMODE_WAIT_N',
	'TTL_MEDIA_INVALID',
	'USER_BANNED_IN_CHANNEL',
	'USER_DEACTIVATED',
	'USER_DEACTIVATED_BAN',
	'USER_IS_BLOCKED',
	'USER_NOT_PARTICIPANT',
	'VIDEO_CONTENT_TYPE_INVALID',
	'VIDEO_FILE_INVALID',
	'YOU_BLOCKED_USER',
]);

/** For the logs: a service could say anything, and only what is known goes in */
export const describeRefusal = ({kind}: TelegramError): string =>
	loggedKinds.has(kind) ? kind : 'another reason';

/** An error of the library, as something that can be shown. */
export function explain(error: unknown): unknown {
	// The library says it as if Telegram had refused, and nobody knows
	if (tl.RpcError.is(error, 'TIMEOUT')) return new NoAnswerError(error);
	if (tl.RpcError.is(error)) {
		return new TelegramError(explainRefusal(error), error);
	}

	if (error instanceof MtPeerNotFoundError) {
		return new Error('This chat is not known here yet: refresh the list', {
			cause: error,
		});
	}

	if (error instanceof MtArgumentError || error instanceof MtUnsupportedError) {
		return new Error('This cannot be done from here', {cause: error});
	}

	// It took too long, or the connection closed in the middle
	return error instanceof MtcuteError ? new NoAnswerError(error) : error;
}
