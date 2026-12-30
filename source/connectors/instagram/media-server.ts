import {explainUntrustedServer} from './secure-connections.js';
import {isTrustedAddress} from './trusted-media.js';

/** Asks the servers of Instagram for a photo, a video or a voice message. */
export async function* fetchMedia(
	address: string,
	signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
	// Also when the strict connection is off
	if (!isTrustedAddress(address)) {
		throw new Error('This media is not on a server of Instagram');
	}

	const response = await explainUntrustedServer(async () =>
		fetch(address, {signal, redirect: 'error'}),
	);
	if (!response.ok || !response.body) {
		const {status} = response;
		// The addresses last a day or so, and the chat gives new ones
		const isExpired = status === 403 || status === 410;
		throw Object.assign(
			new Error(
				`Instagram did not give the media (${status})${isExpired ? ': leave the chat and open it again' : ''}`,
			),
			{status},
		);
	}

	yield* response.body as unknown as AsyncIterable<Uint8Array>;
}
