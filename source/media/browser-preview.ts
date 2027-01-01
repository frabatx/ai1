import {randomBytes} from 'node:crypto';
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from 'node:http';
import type {CallContext} from '../chat/video-call.js';
import {previewPage} from './preview-page.js';

const width = 480;
const height = 270;
const bytes = width * height * 4;

/** The local browser owns the call. Only fixed-size raw pixels reach ai1. */
export async function startBrowserPreview(
	context: CallContext,
	thread: string,
	launch: (url: string) => Promise<unknown>,
): Promise<void> {
	const {signal} = context;
	signal.throwIfAborted();
	if (!/^\d{1,50}$/.test(thread)) throw new Error('Invalid conversation');
	const token = randomBytes(32).toString('hex');
	let origin = '';
	let watching = false;
	let connected = false;
	let reading = false;
	const finish = () => {
		if (!signal.aborted)
			context.end('Preview stopped. Hang up in the browser.');
	};

	const receive = (request: IncomingMessage, response: ServerResponse) => {
		if (reading || request.headers['content-length'] !== String(bytes)) {
			response.writeHead(400).end();
			return;
		}

		reading = true;
		response.once('close', () => {
			reading = false;
		});
		const frame = new Uint8Array(bytes);
		let offset = 0;
		request.on('data', (part: Uint8Array) => {
			frame.set(part, offset);
			offset += part.length;
		});
		request.on('end', () => {
			if (offset !== bytes || signal.aborted || response.destroyed) return;
			if (!connected) {
				connected = true;
				context.status('Connected');
			}

			context.picture({
				pixels: frame,
				width,
				height,
				rotation: 0,
				format: 'rgba',
			});
			response.writeHead(204).end();
		});
	};

	const server = createServer(
		{requestTimeout: 10_000, headersTimeout: 5000},
		(request, response) => {
			response.setHeader('Cache-Control', 'no-store');
			response.setHeader('Referrer-Policy', 'same-origin');
			response.setHeader('X-Content-Type-Options', 'nosniff');
			response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
			if (
				signal.aborted ||
				!origin ||
				'http://' + request.headers.host !== origin
			) {
				response.writeHead(403).end();
				return;
			}

			if (request.method === 'GET' && request.url === '/') {
				const nonce = randomBytes(18).toString('base64');
				response
					.writeHead(200, {
						'Content-Type': 'text/html; charset=utf-8',
						'Permissions-Policy':
							'camera=(), microphone=(), display-capture=(self)',
						'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; media-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
					})
					.end(previewPage(nonce, width, height));
				return;
			}

			if (
				request.method !== 'POST' ||
				request.headers.origin !== origin ||
				request.headers.authorization !== 'Bearer ' + token
			) {
				response.writeHead(403).end();
				return;
			}

			switch (request.url) {
				case '/session': {
					response
						.writeHead(200, {'Content-Type': 'text/plain'})
						.end(`https://www.instagram.com/direct/t/${thread}/`);
					return;
				}

				case '/watch': {
					if (watching) {
						response.writeHead(409).end();
						return;
					}

					// Leave the request pending. Closing either end stops capture in the other,
					// even if the user's tab is in the background or still showing the picker.
					watching = true;
					response.once('close', finish);
					response.writeHead(200, {'Content-Type': 'text/plain'});
					response.write('ready');
					return;
				}

				case '/stop': {
					response.writeHead(204).end(finish);
					return;
				}

				case '/frame': {
					if (!watching) {
						response.writeHead(409).end();
						return;
					}

					receive(request, response);
					return;
				}

				default: {
					response.writeHead(404).end();
				}
			}
		},
	);
	server.maxConnections = 12;
	const close = () => {
		server.close();
		server.closeAllConnections();
	};

	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', () => {
				server.off('error', reject);
				resolve();
			});
		});
		server.on('error', finish);
		signal.throwIfAborted();
		signal.addEventListener('abort', close, {once: true});
		const address = server.address();
		if (!address || typeof address === 'string')
			throw new Error('Missing local address');
		origin = `http://127.0.0.1:${address.port}`;
		await launch(origin + '/#' + token);
	} catch (error) {
		close();
		throw error;
	}
}
