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

/** For the logs: only the reasons known here, as a service could say anything */
export const describeRefusal = ({kind}: TelegramError): string =>
	/^[A-Z_]{1,60}$/.test(kind) &&
	(kind.endsWith('_WAIT_N') || explanations.some(([kinds]) => kinds.test(kind)))
		? kind
		: 'another reason';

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
