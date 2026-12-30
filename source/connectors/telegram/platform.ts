// What `@mtcute/node` would add to the library, without its database: that
// package keeps names, numbers and contacts in a file, and to do it downloads
// a program when it is installed

import {
	createCipheriv,
	createHash,
	createHmac,
	pbkdf2,
	randomFillSync,
} from 'node:crypto';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import {promisify} from 'node:util';
import {deflateSync, gunzipSync, inflateSync} from 'node:zlib';
import {connectTcp} from '@fuman/node';
import {
	IntermediatePacketCodec,
	type ICorePlatform,
	type TelegramTransport,
} from '@mtcute/core';
import {
	BaseCryptoProvider,
	defaultProductionDc,
	defaultProductionFallbackDcs,
	LogManager,
	type BasicDcOption,
	type ICryptoProvider,
} from '@mtcute/core/utils.js';
import {
	ige256Decrypt,
	ige256Encrypt,
	initSync,
	SIMD_AVAILABLE,
} from '@mtcute/wasm';
import {createContextualLogger} from '../../utils/logger.js';

const logger = createContextualLogger('TelegramLibrary');

/** The operations Telegram protects messages with, done by Node */
class NodeCrypto extends BaseCryptoProvider implements ICryptoProvider {
	public async initialize(): Promise<void> {
		const name = SIMD_AVAILABLE ? 'mtcute-simd.wasm' : 'mtcute.wasm';
		const {resolve} = createRequire(import.meta.url);
		initSync(await fs.readFile(resolve(`@mtcute/wasm/${name}`)));
	}

	public createAesCtr(key: Uint8Array, iv: Uint8Array) {
		const cipher = createCipheriv(`aes-${key.length * 8}-ctr`, key, iv);
		return {process: (data: Uint8Array) => cipher.update(data)};
	}

	public createAesIge(key: Uint8Array, iv: Uint8Array) {
		return {
			encrypt: (data: Uint8Array) => ige256Encrypt(data, key, iv),
			decrypt: (data: Uint8Array) => ige256Decrypt(data, key, iv),
		};
	}

	public async pbkdf2(
		password: Uint8Array,
		salt: Uint8Array,
		iterations: number,
		length = 64,
		algorithm = 'sha512',
	): Promise<Uint8Array> {
		return promisify(pbkdf2)(password, salt, iterations, length, algorithm);
	}

	public sha1(data: Uint8Array): Uint8Array {
		return createHash('sha1').update(data).digest();
	}

	public sha256(data: Uint8Array): Uint8Array {
		return createHash('sha256').update(data).digest();
	}

	public hmacSha256(data: Uint8Array, key: Uint8Array): Uint8Array {
		return createHmac('sha256', key).update(data).digest();
	}

	/** Nothing if it does not get as small as wanted: it goes as it is */
	// eslint-disable-next-line @typescript-eslint/no-restricted-types -- the library wants it
	public gzip(data: Uint8Array, maxSize: number): Uint8Array | null {
		try {
			return deflateSync(data, {maxOutputLength: maxSize});
		} catch (error) {
			const {code} = error as {code?: string};
			if (code === 'ERR_BUFFER_TOO_LARGE') return null;
			throw error;
		}
	}

	public gunzip(data: Uint8Array): Uint8Array {
		return gunzipSync(data);
	}

	public inflate(data: Uint8Array, maxSize: number): Uint8Array {
		return inflateSync(data, {maxOutputLength: maxSize});
	}

	public randomFill(buffer: Uint8Array): void {
		randomFillSync(buffer);
	}
}

const KNOWN_SERVERS = [
	defaultProductionDc.main,
	defaultProductionDc.media,
	...defaultProductionFallbackDcs,
].filter(({ipv6}) => !ipv6);

/**
 * Telegram can suggest other addresses while it talks: only those written in
 * the library are used, so that nobody can send the app anywhere else.
 */
export function findKnownServer(wanted: BasicDcOption): BasicDcOption {
	const servers = KNOWN_SERVERS.filter(({id}) => id === wanted.id);
	const server =
		servers.find(
			({ipAddress, port}) =>
				ipAddress === wanted.ipAddress && port === wanted.port,
		) ?? servers[0];
	if (!server) throw new Error('Telegram asked to use a server nobody knows');
	return server;
}

type ServerSearch = {
	readonly dcId: number;
	readonly allowMedia?: boolean;
	readonly preferMedia?: boolean;
};

/** The servers of one of the places where Telegram is, the best first. */
export const findKnownServers = ({
	dcId,
	allowMedia = false,
	preferMedia = false,
}: ServerSearch) =>
	KNOWN_SERVERS.filter(({id, mediaOnly = false}) =>
		mediaOnly ? id === dcId && allowMedia : id === dcId,
	)
		.sort((a, b) =>
			preferMedia ? Number(b.mediaOnly ?? 0) - Number(a.mediaOnly ?? 0) : 0,
		)
		.map(server => ({_: 'dcOption' as const, ...server}));

const transport: TelegramTransport = {
	async connect(server, signal) {
		const {ipAddress, port} = findKnownServer(server);
		const connection = await connectTcp({address: ipAddress, port}, signal);
		connection.setNoDelay(true);
		connection.setKeepAlive(true);
		return connection;
	},
	packetCodec: () => new IntermediatePacketCodec(),
};

const platform: ICorePlatform = {
	// There is nothing to save when the app closes
	beforeExit: () => () => undefined,
	getDefaultLogLevel: () => LogManager.WARN,
	getDeviceModel: () => 'AI1',
	/** Only which part of the library: its messages can say who and what */
	log(_color, level, part) {
		const report = level === LogManager.ERROR ? logger.error : logger.warn;
		report(`Something went wrong in "${part.replaceAll(/[^\w-]/g, '')}"`);
	},
};

/** How the app is called in the list of devices of the phone */
const initConnectionOptions = {
	deviceModel: 'AI1',
	systemVersion: os.type() === 'Darwin' ? 'macOS' : os.type(),
	appVersion: 'terminal',
};

/** What the library needs to work on this computer */
export const nodeParts = {
	crypto: new NodeCrypto(),
	transport,
	platform,
	initConnectionOptions,
};
