import {Buffer} from 'node:buffer';

// Longer than any reel, and still fits in memory
const MAX_BYTES = 300 * 1024 * 1024;
const MAX_SILENCE_MS = 30_000;

export type MediaDownload = {
	/** From the beginning, whatever has arrived so far and then the rest */
	readonly read: () => AsyncGenerator<Uint8Array>;
	readonly stop: () => void;
};

/**
 * Keeps in memory a photo, a video or a sound that comes from a service, so that
 * showing it again or skipping does not ask for it once more.
 *
 * @param ask - Gives its pieces, one after the other, until the signal stops it
 */
export function startDownload(
	ask: (signal: AbortSignal) => AsyncIterable<Uint8Array>,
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
		problem = new Error('It stopped coming before the end');
		controller.abort();
	}, maxSilence);

	silence.unref();

	const run = async () => {
		let size = 0;
		try {
			for await (const chunk of ask(controller.signal)) {
				silence.refresh();
				size += chunk.length;
				if (size > MAX_BYTES) {
					controller.abort();
					throw new Error('This media is too big to play');
				}

				chunks.push(chunk);
				tellReaders();
			}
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

export async function readAll(download: MediaDownload): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	for await (const chunk of download.read()) chunks.push(chunk);
	return Buffer.concat(chunks);
}
