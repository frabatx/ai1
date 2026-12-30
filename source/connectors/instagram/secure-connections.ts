import {
	allowOnly,
	canUseOnlyPublicAuthorities,
	describeServers as describe,
	isUntrustedServerError,
	isWrongOwnerError,
	requireCertificates,
	ServerCheck,
	type VerifiedServer,
} from '../secure-connections.js';
import {isGifHost, isInstagramHost} from './known-servers.js';
import {areGifsShown} from './settings.js';

const INSTAGRAM_OWNER = 'Meta Platforms, Inc.';

/** Nothing of a conversation has a reason to go anywhere but to Instagram */
const check = new ServerCheck({
	name: 'Instagram',
	isKnown: host => isInstagramHost(host) || (isGifHost(host) && areGifsShown()),
	getOwner: host => (isInstagramHost(host) ? INSTAGRAM_OWNER : undefined),
});

/** The servers of Instagram that proved who they are since the app was opened. */
export const getVerifiedServers = (): VerifiedServer[] => check.getVerified();

/** Who the app is talking to, in a few words. */
export const describeServers = (servers = getVerifiedServers()): string =>
	describe(servers);

const oldNodeMessage =
	'The checks on who answers need Node.js 22.19, 24.5 or later: update it, or run "ai1 config instagram.strictConnection false"';

let isActive = false;

/** Whether this run of the app talks only to Instagram. */
export const isConnectionStrict = () => isActive;

/**
 * What every request with the session key must have. An answer can say to ask
 * somewhere else, and the key would go there too.
 */
export const secureRequestOptions = {
	strictSSL: true,
	followRedirect: false,
	followAllRedirects: false,
	// Not even the one in the settings of the computer
	proxy: null,
	timeout: 60_000,
} as const;

/** Why the app must not talk to a server, if so. */
export const checkServer = (
	...answer: Parameters<ServerCheck['checkCertificate']>
): Error | undefined => check.checkCertificate(...answer);

/**
 * Makes every connection of the app refuse a server that cannot prove who it is.
 * When strict, that means to be of Instagram and to belong to Meta.
 */
export function secureConnections({isStrict}: {isStrict: boolean}): void {
	requireCertificates();
	if (!isStrict || isActive) return;

	// Without it the certificates added to this computer would still be accepted
	if (!canUseOnlyPublicAuthorities()) throw new TypeError(oldNodeMessage);

	allowOnly(check);
	isActive = true;
}

export {isUntrustedServerError} from '../secure-connections.js';

export const untrustedServerMessage =
	'Blocked: who answered did not prove to be Instagram. Something may be in the middle, such as a company proxy, an antivirus or a public Wi-Fi';

const changedOwnerMessage =
	'Blocked: this server has a valid certificate, but not one of Meta. If it happens on every network Instagram may have changed it: look for a new version of the app before turning the check off';

/** Why a connection was refused, for who uses the app. */
export function getRefusalText(error: unknown): string | undefined {
	if (!isUntrustedServerError(error)) return undefined;
	return isWrongOwnerError(error)
		? changedOwnerMessage
		: untrustedServerMessage;
}

/** Runs `work`, saying clearly if it was refused because of who answered. */
export async function explainUntrustedServer<T>(
	work: () => Promise<T>,
): Promise<T> {
	try {
		return await work();
	} catch (error) {
		const reason = getRefusalText(error);
		throw reason ? new Error(reason, {cause: error}) : error;
	}
}
