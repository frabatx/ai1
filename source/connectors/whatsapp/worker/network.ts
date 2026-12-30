import {Socket} from 'node:net';
import process from 'node:process';
import {
	allowOnly,
	requireCertificates,
	ServerCheck,
} from '../../secure-connections.js';

const OWNER = 'Meta Platforms, Inc.';
const DOMAINS = ['whatsapp.com', 'whatsapp.net'];
const SECURE_PORT = 443;

export const isWhatsAppHost = (host: string): boolean =>
	DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`));

export const whatsappServers = new ServerCheck({
	name: 'WhatsApp',
	isKnown: isWhatsAppHost,
	getOwner: () => OWNER,
});

type Address = {host?: string; port?: number | string; path?: string};

/** Where a connection goes, however it was asked for. */
function getAddress([first, second]: readonly unknown[]): Address {
	const target: unknown = Array.isArray(first) ? first[0] : first;
	if (typeof target === 'object' && target !== null) return target;
	return {
		port: target as number,
		host: typeof second === 'string' ? second : undefined,
	};
}

/**
 * Lets this process reach only the servers of WhatsApp, once they prove that they
 * belong to Meta. Unlike for Instagram there is no way to turn it off.
 */
export function guardNetwork(): void {
	requireCertificates();
	allowOnly(whatsappServers);

	// The certificates say nothing of what is not encrypted
	const {connect} = Socket.prototype;
	Object.assign(Socket.prototype, {
		connect(this: Socket, ...values: unknown[]) {
			const {host = 'localhost', port, path} = getAddress(values);
			const isSecure = path === undefined && Number(port) === SECURE_PORT;
			const refusal = isSecure
				? whatsappServers.checkHost(host)
				: Object.assign(new Error('Only secure connections'), {
						code: 'ERR_UNKNOWN_SERVER',
					});
			if (refusal) {
				process.nextTick(() => this.destroy(refusal));
				return this;
			}

			return Reflect.apply(connect, this, values) as Socket;
		},
	});
}
