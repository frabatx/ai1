import {Buffer} from 'node:buffer';
import http2 from 'node:http2';
import zlib from 'node:zlib';
import {createContextualLogger} from '../../utils/logger.js';

/**
 * Minimal HTTP/2 client for the CAA login requests.
 *
 * Instagram's edge answers `send_login_request` with an empty 429 unless the
 * TLS ClientHello resembles the Android app's: TLS 1.3 only, a single cipher
 * suite, X25519/P-256 and no TLS 1.2-era extensions, over HTTP/2.
 * See subzeroid/instagrapi#2852 and #2862.
 */

// OpenSSL still offers TLS 1.2-era extensions with a TLS 1.3-only range:
// SSL_OP_NO_EXTENDED_MASTER_SECRET | SSL_OP_NO_TICKET | SSL_OP_NO_ENCRYPT_THEN_MAC
// (Node does not export the first constant)
const noLegacyExtensions = 0x1 | 0x40_00 | 0x8_00_00;

export type CaaResponse = {
	statusCode: number;
	headers: http2.IncomingHttpHeaders;
	body: string;
};

type RequestOptions = {readonly timeoutMs?: number};

export class CaaHttpError extends Error {
	readonly statusCode: number;

	constructor(method: string, path: string, response: CaaResponse) {
		let detail = '';
		try {
			const parsed = JSON.parse(response.body) as Record<string, unknown>;
			if (typeof parsed['message'] === 'string') detail = parsed['message'];
		} catch {}

		super(
			`${method} ${path} - ${response.statusCode}${detail ? `; ${detail}` : ''}`,
		);
		this.name = 'CaaHttpError';
		this.statusCode = response.statusCode;
	}
}

function decode(raw: Uint8Array, encoding: unknown): string {
	if (encoding === 'gzip') return zlib.gunzipSync(raw).toString('utf8');
	if (encoding === 'deflate') return zlib.inflateSync(raw).toString('utf8');
	return Buffer.from(raw).toString('utf8');
}

export class CaaTransport {
	private readonly origin: string;
	private session: http2.ClientHttp2Session | undefined;
	private readonly logger = createContextualLogger('CaaTransport');

	constructor(host: string) {
		this.origin = `https://${host}`;
	}

	async post(
		path: string,
		form: Record<string, string>,
		headers: Record<string, string>,
		options?: RequestOptions,
	): Promise<CaaResponse> {
		const body = new URLSearchParams(form).toString();
		const length = String(Buffer.byteLength(body));
		return this.send(
			['POST', path],
			{...headers, 'content-length': length},
			{...options, body},
		);
	}

	async get(
		path: string,
		headers: Record<string, string>,
		options?: RequestOptions,
	): Promise<CaaResponse> {
		return this.send(['GET', path], headers, options);
	}

	close(): void {
		if (this.session) {
			try {
				if (!this.session.closed && !this.session.destroyed) {
					this.logger.debug(`Closing HTTP/2 session to ${this.origin}`);
					this.session.close();
				}
			} catch {}

			this.session = undefined;
		}
	}

	private async send(
		[method, path]: [method: string, path: string],
		headers: Record<string, string>,
		{timeoutMs = 30_000, body}: RequestOptions & {body?: string} = {},
	): Promise<CaaResponse> {
		const name = `${method} ${path}`;
		const session = this.connect();
		this.logger.debug(`Starting ${name} (timeout ${timeoutMs}ms)`);
		return new Promise((resolve, reject) => {
			const stream = session.request({
				[http2.constants.HTTP2_HEADER_METHOD]: method,
				[http2.constants.HTTP2_HEADER_PATH]: path,
				...Object.fromEntries(
					Object.entries(headers).map(([header, value]) => [
						header.toLowerCase(),
						value,
					]),
				),
			});
			const chunks: Uint8Array[] = [];
			let responseHeaders: http2.IncomingHttpHeaders = {};
			// The next request must not go through a connection that is stuck
			const fail = (error: Error) => {
				this.logger.warn(`${name} failed: closing the connection`, error);
				this.close();
				reject(error);
			};

			stream.setTimeout(timeoutMs, () => {
				stream.close(http2.constants.NGHTTP2_CANCEL);
				fail(new Error(`${name} timed out`));
			});
			stream.on('response', received => {
				responseHeaders = received;
			});
			stream.on('data', (chunk: Uint8Array) => chunks.push(chunk));
			stream.on('error', fail);
			stream.on('end', () => {
				try {
					const statusCode = Number(responseHeaders[':status']);
					const encoding = responseHeaders['content-encoding'];
					resolve({
						statusCode,
						headers: responseHeaders,
						body: decode(Buffer.concat(chunks), encoding),
					});
				} catch (error) {
					reject(error instanceof Error ? error : new Error(String(error)));
				}
			});
			stream.end(body);
		});
	}

	private connect(): http2.ClientHttp2Session {
		if (this.session && !this.session.closed && !this.session.destroyed) {
			return this.session;
		}

		this.close();

		this.logger.debug(`Connecting HTTP/2 session to ${this.origin}`);
		const session = http2.connect(this.origin, {
			ALPNProtocols: ['h2'],
			minVersion: 'TLSv1.3',
			maxVersion: 'TLSv1.3',
			ciphers: 'TLS_AES_128_GCM_SHA256',
			ecdhCurve: 'X25519:P-256',
			sigalgs:
				'ecdsa_secp256r1_sha256:ecdsa_secp384r1_sha384:rsa_pss_rsae_sha256',
			secureOptions: noLegacyExtensions,
			settings: {
				headerTableSize: 65_536,
				enablePush: false,
				maxConcurrentStreams: 1000,
				initialWindowSize: 6_291_456,
				maxHeaderListSize: 262_144,
			},
		});

		session.setTimeout(15_000, () => {
			if (session.connecting) {
				this.logger.warn(`HTTP/2 connect timed out for ${this.origin}`);
				session.destroy(new Error('HTTP/2 connect timed out'));
			}
		});

		session.on('connect', () => {
			this.logger.debug(`HTTP/2 session connected to ${this.origin}`);
			session.setTimeout(0);
		});

		session.on('error', error => {
			this.logger.warn(`HTTP/2 session error (${this.origin})`, error);
			if (this.session === session) {
				this.session = undefined;
			}
		});
		session.on('close', () => {
			this.logger.debug(`HTTP/2 session closed (${this.origin})`);
			if (this.session === session) {
				this.session = undefined;
			}
		});
		this.session = session;
		return session;
	}
}
