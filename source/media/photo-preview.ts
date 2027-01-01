import {Buffer} from 'node:buffer';
import {execFile} from 'node:child_process';
import process from 'node:process';
import {promisify} from 'node:util';
import {imageSize} from 'image-size';

const run = promisify(execFile);
const MAX_INPUT = 4 * 1024 * 1024;
const MAX_SIDE = 2048;

// A whole chat can arrive together. Only start one decoder at a time.
let previous = Promise.resolve();

async function decodeWebp(
	data: Uint8Array,
	signal: AbortSignal,
	animated: boolean,
): Promise<Uint8Array> {
	signal.throwIfAborted();
	const request = run(
		'ffmpeg',
		[
			'-nostdin',
			'-v',
			'error',
			'-protocol_whitelist',
			'pipe',
			'-threads',
			'1',
			'-max_pixels',
			String(MAX_SIDE ** 2),
			'-f',
			animated ? 'webp_anim' : 'webp_pipe',
			'-i',
			'pipe:0',
			'-frames:v',
			'1',
			'-threads',
			'1',
			'-c:v',
			'png',
			'-f',
			'image2pipe',
			'pipe:1',
		],
		{
			encoding: 'buffer',
			env: {...process.env, FFREPORT: undefined},
			windowsHide: true,
			timeout: 5000,
			maxBuffer: 17 * 1024 * 1024,
			signal,
		},
	);
	// FFmpeg can close its input early after the first frame or a decoding error.
	request.child.stdin?.on('error', () => {}).end(data);
	try {
		const {stdout} = await request;
		if (stdout.length > 0) return stdout;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new Error('Viewing WebP pictures needs FFmpeg on PATH', {
				cause: error,
			});
		}
	}

	throw new Error('Could not show this WebP picture with the installed FFmpeg');
}

/** Ink reads PNG, JPEG and GIF directly. Only the displayed copy of a WebP changes. */
export async function preparePreview(
	data: Uint8Array,
	signal: AbortSignal,
): Promise<Uint8Array> {
	const header = Buffer.from(data.subarray(0, 21));
	if (
		header.toString('latin1', 0, 4) !== 'RIFF' ||
		header.toString('latin1', 8, 12) !== 'WEBP'
	) {
		return data;
	}

	const {width, height} = imageSize(data);
	if (data.length > MAX_INPUT || width > MAX_SIDE || height > MAX_SIDE) {
		throw new Error('This WebP picture is too big to preview');
	}

	// The second bit of the VP8X flags distinguishes animations from stills.
	const animated =
		header.toString('latin1', 12, 16) === 'VP8X' && (header[20]! & 2) !== 0;
	const result = previous.then(async () => decodeWebp(data, signal, animated));
	previous = result.then(
		() => {},
		() => {},
	);
	return result;
}
