import {globalAgent} from 'node:https';
import process from 'node:process';
import tls, {type PeerCertificate} from 'node:tls';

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

/** The servers a service has a reason to talk to */
export type KnownServers = {
	/** Of the service, to use in a sentence */
	readonly name: string;
	readonly isKnown: (host: string) => boolean;
	/** Company its certificate must belong to, if it is always the same */
	readonly getOwner: (host: string) => string | undefined;
};

export type VerifiedServer = {
	readonly host: string;
	/** Company the certificate was given to */
	readonly owner: string;
	/** Company that checked who they are */
	readonly issuer: string;
};

const toText = (value: string | string[] | undefined) =>
	[value ?? 'unknown'].flat().join(', ');

const refuse = (code: string, message: string) =>
	Object.assign(new Error(message), {code});

const refuseHost = ({name}: KnownServers, host: string) =>
	refuse(UNKNOWN_SERVER, `${host} is not a server of ${name}`);

/** Tells the servers of a service from any other, and remembers who they are. */
export class ServerCheck {
	private readonly servers: KnownServers;
	private readonly verified = new Map<string, VerifiedServer>();

	constructor(servers: KnownServers) {
		this.servers = servers;
	}

	/** Those that proved who they are since the app was opened. */
	public getVerified(): VerifiedServer[] {
		return [...this.verified.values()];
	}

	/** Why the app must not even ask something to a server, if so. */
	public checkHost(host: string): Error | undefined {
		return this.servers.isKnown(host)
			? undefined
			: refuseHost(this.servers, host);
	}

	/** Why the app must not talk to who answered, if so. */
	public checkCertificate(
		host: string,
		certificate: Pick<PeerCertificate, 'subject' | 'issuer'>,
	): Error | undefined {
		const refusal = this.checkHost(host);
		if (refusal) return refusal;

		const expected = this.servers.getOwner(host);
		if (expected === undefined) return undefined;

		const owner = toText(certificate.subject.O);
		if (owner !== expected) {
			return refuse(
				WRONG_OWNER,
				`The certificate of ${host} belongs to ${owner}`,
			);
		}

		this.verified.set(host, {
			host,
			owner,
			issuer: toText(certificate.issuer.O),
		});
		return undefined;
	}
}

const SHOWN_SERVERS = 4;

/** Who the app is talking to, in a few words. */
export function describeServers(servers: readonly VerifiedServer[]): string {
	if (servers.length === 0) return 'no server reached yet';

	const names = servers.slice(0, SHOWN_SERVERS).map(({host}) => host);
	const others = servers.length - names.length;
	const list = others > 0 ? [...names, `${others} more`] : names;
	const unique = (values: string[]) => [...new Set(values)].join(' and ');
	return `${list.join(', ')}. They belong to ${unique(servers.map(({owner}) => owner))}, says ${unique(servers.map(({issuer}) => issuer))}`;
}

const proxyMessage =
	'Node.js is told to send everything through a proxy, which would see who you talk to: open the app without NODE_USE_ENV_PROXY and --use-env-proxy';

/** Whether Node was started to use the proxies of the environment, if any. */
const isProxyInUse = () => {
	const {proxyEnv} = globalAgent.options as {proxyEnv?: NodeJS.ProcessEnv};
	return Object.entries(proxyEnv ?? {}).some(
		([name, value]) => /^https?_proxy$/i.test(name) && value,
	);
};

/** `fetch`, also for the libraries, only from known servers and encrypted */
const createSafeFetch =
	(originalFetch: typeof fetch, check: ServerCheck): typeof fetch =>
	async (input, init) => {
		const address = input instanceof Request ? input.url : input;
		const {protocol, hostname} = new URL(address);
		const refusal = check.checkHost(hostname);
		if (refusal) throw refusal;
		if (protocol !== 'https:') {
			throw refuse(UNKNOWN_SERVER, `${hostname} was not asked with https`);
		}

		// What is asked for is where the service says it is
		return originalFetch(input, {...init, redirect: 'error'});
	};

/**
 * Makes every connection of this process, whichever library opens it, refuse a
 * server that cannot prove who it is, and go straight to it.
 */
export function requireCertificates(): void {
	// Setting it to 0 turns every check off
	delete process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
	tls.DEFAULT_MIN_VERSION = 'TLSv1.2';
	if (isProxyInUse()) throw new Error(proxyMessage);
}

/** Whether this version of Node can leave out the certificates added by hand. */
export const canUseOnlyPublicAuthorities = () =>
	typeof tls.setDefaultCACertificates === 'function';

/**
 * Lets this process talk only to some servers, also when it is a library that
 * tries to reach another one. To be done once, before the library is loaded: it
 * stops mistakes and wrong addresses, not who is written to get around it.
 *
 * A certificate added to this computer is not enough, as company proxies and
 * antivirus programs do to read the traffic: it must come from a public
 * authority and belong to who it should.
 */
export function allowOnly(check: ServerCheck): void {
	tls.setDefaultCACertificates([...tls.rootCertificates]);

	const checkName = tls.checkServerIdentity;
	// Connections use this one unless they bring their own
	Object.assign(tls, {
		checkServerIdentity: (host: string, certificate: PeerCertificate) =>
			checkName(host, certificate) ?? check.checkCertificate(host, certificate),
	});
	globalThis.fetch = createSafeFetch(globalThis.fetch, check);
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

/** Whether who answered has a valid certificate, of someone else. */
export const isWrongOwnerError = (error: unknown): boolean =>
	hasCode(error, code => code === WRONG_OWNER);
