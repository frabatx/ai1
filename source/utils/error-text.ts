import {sanitizeText} from './safe-content.js';

// The computer does not find the way to the service
const OFFLINE_CODES = [
	'ENOTFOUND',
	'EAI_AGAIN',
	'ENETUNREACH',
	'ENETDOWN',
	'EHOSTUNREACH',
	'EHOSTDOWN',
	'EADDRNOTAVAIL',
];
// The way was there, and stopped working
const INTERRUPTED_CODES = [
	'ECONNRESET',
	'ECONNREFUSED',
	'ECONNABORTED',
	'ETIMEDOUT',
	'ESOCKETTIMEDOUT',
	'EPIPE',
	'UND_ERR_CONNECT_TIMEOUT',
	'UND_ERR_SOCKET',
];

const offlineMessage = 'No connection: is the network or the VPN down?';
export const interruptedMessage = 'The connection was interrupted';

/** Whether an error only repeats the one inside it: the others have a reason */
const isWrapper = ({name, message}: Error): boolean =>
	name === 'RequestError' || message === 'fetch failed';

/** The code of a network problem, also inside the errors of the libraries */
function getNetworkCode(error: unknown): string | undefined {
	if (!(error instanceof Error)) return undefined;

	const {code} = error as {code?: unknown};
	const known = [...OFFLINE_CODES, ...INTERRUPTED_CODES];
	return (
		known.find(name => name === code) ??
		(isWrapper(error) ? getNetworkCode(error.cause) : undefined)
	);
}

/** Whether something failed because the network did, not because of the service. */
export const isConnectionProblem = (error: unknown): boolean =>
	getNetworkCode(error) !== undefined;

/** Whether a request never left this computer. */
export const isOffline = (error: unknown): boolean =>
	OFFLINE_CODES.includes(getNetworkCode(error) ?? '');

/** What went wrong, in words to show. */
export function getErrorText(error: unknown): string {
	if (isOffline(error)) return offlineMessage;
	if (isConnectionProblem(error)) return interruptedMessage;
	// It can repeat what a server or a file says
	return sanitizeText(error instanceof Error ? error.message : String(error));
}

export const noBrowserMessage = 'The browser did not open';
export const notLoadedMessage = 'Not sent: this chat is not loaded yet.';

/** `IgResponseError 400`, without the message: it can say who and what. */
export function describeError(error: unknown): string {
	if (!(error instanceof Error)) return typeof error;

	const {code, status, response} = error as {
		code?: unknown;
		status?: unknown;
		response?: {statusCode?: unknown};
	};
	const kind = [error.name, code, status ?? response?.statusCode]
		.filter(
			part =>
				typeof part === 'number' ||
				(typeof part === 'string' && /^\w{1,40}$/.test(part)),
		)
		.join(' ');
	return error.cause instanceof Error
		? `${kind}, because of ${describeError(error.cause)}`
		: kind;
}
