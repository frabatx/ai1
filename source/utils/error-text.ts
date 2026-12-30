import {getSystemErrorMap} from 'node:util';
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

// An error can go around in circles, one the cause of the other
const MAX_CAUSES = 3;
/** The codes that can be written: one of a service could say anything */
const KNOWN_CODES = new Set([
	...[...getSystemErrorMap().values()].map(([name]) => name),
	...OFFLINE_CODES,
	...INTERRUPTED_CODES,
	'CERT_HAS_EXPIRED',
	'CERT_NOT_YET_VALID',
	'CERT_UNTRUSTED',
	'DEPTH_ZERO_SELF_SIGNED_CERT',
	'ERR_HTTP2_GOAWAY_SESSION',
	'ERR_HTTP2_INVALID_SESSION',
	'ERR_HTTP2_SESSION_ERROR',
	'ERR_HTTP2_STREAM_CANCEL',
	'ERR_HTTP2_STREAM_ERROR',
	'ERR_INVALID_URL',
	'ERR_SOCKET_CLOSED',
	'ERR_STREAM_PREMATURE_CLOSE',
	'ERR_TLS_CERT_ALTNAME_INVALID',
	'ERR_UNKNOWN_SERVER',
	'ERR_WRONG_CERTIFICATE_OWNER',
	'SELF_SIGNED_CERT_IN_CHAIN',
	'UNABLE_TO_GET_ISSUER_CERT',
	'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
	'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
	'UND_ERR_ABORTED',
	'UND_ERR_BODY_TIMEOUT',
	'UND_ERR_HEADERS_TIMEOUT',
]);

/**
 * `IgResponseError 400`, with nothing that a service or a file can have written:
 * not the message, that says who and what, nor the name, that can be changed.
 */
export function describeError(error: unknown, depth = 0): string {
	if (!(error instanceof Error)) return typeof error;

	const {code, status, response} = error as {
		code?: unknown;
		status?: unknown;
		response?: {statusCode?: unknown};
	};
	const {constructor} = Object.getPrototypeOf(error) as Error;
	const parts = [constructor.name];
	if (typeof code === 'string' && KNOWN_CODES.has(code)) parts.push(code);
	const number = response?.statusCode ?? status;
	if (typeof number === 'number') parts.push(String(number));
	const kind = parts.join(' ');
	return error.cause instanceof Error && depth < MAX_CAUSES
		? `${kind}, because of ${describeError(error.cause, depth + 1)}`
		: kind;
}
