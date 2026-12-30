import {globalAgent} from 'node:https';
import process from 'node:process';
import tls, {type PeerCertificate} from 'node:tls';
import {isGifHost, isInstagramHost} from './known-servers.js';
import {areGifsShown} from './settings.js';

const INSTAGRAM_OWNER = 'Meta Platforms, Inc.';

/** What Node says when a certificate cannot be trusted */
const CERTIFICATE_PROBLEMS = new Set([
	'CERT_HAS_EXPIRED',
	'CERT_NOT_YET_VALID',
	'CERT_UNTRUSTED',
	'DEPTH_ZERO_SELF_SIGNED_CERT',
	'ERR_TLS_CERT_ALTNAME_INVALID',
	'SELF_SIGNED_CERT_IN_CHAIN',
	'UNABLE_TO_GET_ISSUER_CERT',
	'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
	'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);
const WRONG_OWNER = 'ERR_WRONG_CERTIFICATE_OWNER';
const UNKNOWN_SERVER = 'ERR_UNKNOWN_SERVER';

export type VerifiedServer = {
	readonly host: string;
	/** Company the certificate was given to */
	readonly owner: string;
	/** Company that checked who they are */
	readonly issuer: string;
};

const verifiedServers = new Map<string, VerifiedServer>();

/** The servers of Instagram that proved who they are since the app was opened. */
export function getVerifiedServers(): VerifiedServer[] {
	return [...verifiedServers.values()];
}

const SHOWN_SERVERS = 4;

/** Who the app is talking to, in a few words. */
export function describeServers(servers = getVerifiedServers()): string {
	if (servers.length === 0) return 'no server reached yet';

	const names = servers.slice(0, SHOWN_SERVERS).map(({host}) => host);
	const others = servers.length - names.length;
	const list = others > 0 ? [...names, `${others} more`] : names;
	const unique = (values: string[]) => [...new Set(values)].join(' and ');
	return `${list.join(', ')}. They belong to ${unique(servers.map(({owner}) => owner))}, says ${unique(servers.map(({issuer}) => issuer))}`;
}

const oldNodeMessage =
	'The checks on who answers need Node.js 22.19, 24.5 or later: update it, or run "ai1 config instagram.strictConnection false"';

const proxyMessage =
	'Node.js is told to send everything through a proxy, which would see who you talk to: open the app without NODE_USE_ENV_PROXY and --use-env-proxy';

/** Whether Node was started to use the proxies of the environment, if any. */
const isProxyInUse = () => {
	const {proxyEnv} = globalAgent.options as {proxyEnv?: NodeJS.ProcessEnv};
	return Object.entries(proxyEnv ?? {}).some(
		([name, value]) => /^https?_proxy$/i.test(name) && value,
	);
};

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

const toText = (value: string | string[] | undefined) =>
	[value ?? 'unknown'].flat().join(', ');

const refuse = (code: string, message: string) =>
	Object.assign(new Error(message), {code});

const isAllowedHost = (host: string) =>
	isInstagramHost(host) || (isGifHost(host) && areGifsShown());

const refuseHost = (host: string) =>
	refuse(UNKNOWN_SERVER, `${host} is not a server of Instagram`);

/** `fetch`, also for the libraries, only from known servers and encrypted */
const createSafeFetch =
	(originalFetch: typeof fetch): typeof fetch =>
	async (input, init) => {
		const address = input instanceof Request ? input.url : input;
		const {protocol, hostname} = new URL(address);
		if (protocol !== 'https:' || !isAllowedHost(hostname)) {
			throw refuseHost(hostname);
		}

		// Photos and videos are where Instagram says they are
		return originalFetch(input, {...init, redirect: 'error'});
	};

/**
 * Why the app must not talk to a server, if so: nothing of a conversation has a
 * reason to go anywhere but to Instagram.
 */
export function checkServer(
	host: string,
	certificate: Pick<PeerCertificate, 'subject' | 'issuer'>,
): Error | undefined {
	if (!isAllowedHost(host)) return refuseHost(host);
	if (!isInstagramHost(host)) return undefined;

	const owner = toText(certificate.subject.O);
	if (owner !== INSTAGRAM_OWNER) {
		return refuse(
			WRONG_OWNER,
			`The certificate of ${host} belongs to ${owner}`,
		);
	}

	verifiedServers.set(host, {
		host,
		owner,
		issuer: toText(certificate.issuer.O),
	});
	return undefined;
}

/**
 * Makes every connection of the app, whichever library opens it, refuse a
 * server that cannot prove who it is, and go straight to it.
 *
 * When strict, a certificate added to this computer is not enough either, as
 * company proxies and antivirus programs do to read the traffic: it must come
 * from a public authority and belong to Meta. Any other server is refused, also
 * when it is a library that tries to reach it.
 */
export function secureConnections({isStrict}: {isStrict: boolean}): void {
	// Setting it to 0 turns every check off
	delete process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
	tls.DEFAULT_MIN_VERSION = 'TLSv1.2';
	if (isProxyInUse()) throw new Error(proxyMessage);
	if (!isStrict || isActive) return;

	// Without it the certificates added to this computer would still be accepted
	if (typeof tls.setDefaultCACertificates !== 'function') {
		throw new TypeError(oldNodeMessage);
	}

	tls.setDefaultCACertificates([...tls.rootCertificates]);

	const checkName = tls.checkServerIdentity;
	// Connections use this one unless they bring their own
	Object.assign(tls, {
		checkServerIdentity: (host: string, certificate: PeerCertificate) =>
			checkName(host, certificate) ?? checkServer(host, certificate),
	});
	globalThis.fetch = createSafeFetch(globalThis.fetch);
	isActive = true;
}

function hasCode(error: unknown, isWanted: (code: string) => boolean): boolean {
	for (
		let current = error, depth = 0;
		current instanceof Error && depth < 5;
		current = current.cause, depth++
	) {
		const {code} = current as {code?: unknown};
		if (typeof code === 'string' && isWanted(code)) return true;
	}

	return false;
}

/** Whether a connection was refused because of who answered. */
export const isUntrustedServerError = (error: unknown): boolean =>
	hasCode(
		error,
		code =>
			code === WRONG_OWNER ||
			code === UNKNOWN_SERVER ||
			CERTIFICATE_PROBLEMS.has(code),
	);

export const untrustedServerMessage =
	'Blocked: who answered did not prove to be Instagram. Something may be in the middle, such as a company proxy, an antivirus or a public Wi-Fi';

const changedOwnerMessage =
	'Blocked: this server has a valid certificate, but not one of Meta. If it happens on every network Instagram may have changed it: look for a new version of the app before turning the check off';

/** Why a connection was refused, for who uses the app. */
export function getRefusalText(error: unknown): string | undefined {
	if (!isUntrustedServerError(error)) return undefined;
	return hasCode(error, code => code === WRONG_OWNER)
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
