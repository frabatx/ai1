import {explainUntrustedServer} from './secure-connections.js';

// Longer than any reel, and still fits in memory
const MAX_BYTES = 300 * 1024 * 1024;
const MAX_SILENCE_MS = 30_000;

export type MediaDownload = {
	/** From the beginning, whatever has arrived so far and then the rest */
	readonly read: () => AsyncGenerator<Uint8Array>;
	readonly stop: () => void;
};

/**
 * Downloads a video or a voice message for the player. It stays in memory, so
 * that playing it again or skipping does not ask Instagram for it once more.
 */
export function downloadMedia(
	url: string,
	{maxSilence = MAX_SILENCE_MS} = {},
): MediaDownload {
	const controller = new AbortController();
	const chunks: Uint8Array[] = [];
	let isComplete = false;
	let problem: unknown;
	let announce = () => {};
	let news = new Promise<void>(resolve => {
		announce = resolve;
	});
	const tellReaders = () => {
		announce();
		news = new Promise<void>(resolve => {
			announce = resolve;
		});
	};

	const silence = setTimeout(() => {
		problem = new Error('Instagram stopped sending this media');
		controller.abort();
	}, maxSilence);

	silence.unref();

	const download = async () => {
		const response = await fetch(url, {signal: controller.signal});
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

		let size = 0;
		for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
			silence.refresh();
			size += chunk.length;
			if (size > MAX_BYTES) {
				controller.abort();
				throw new Error('This media is too big to play');
			}

			chunks.push(chunk);
			tellReaders();
		}
	};

	const run = async () => {
		try {
			await explainUntrustedServer(download);
		} catch (error) {
			problem ??= error;
		}

		clearTimeout(silence);
		isComplete = true;
		tellReaders();
	};

	void run();

	return {
		async *read() {
			for (let index = 0; ; index++) {
				while (index >= chunks.length) {
					if (problem) throw problem as Error;
					if (isComplete) return;
					// eslint-disable-next-line no-await-in-loop -- one piece after the other
					await news;
				}

				yield chunks[index]!;
			}
		},
		stop() {
			controller.abort();
		},
	};
}
