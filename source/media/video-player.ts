import {spawn, type ChildProcess} from 'node:child_process';
import {Buffer} from 'node:buffer';
import process from 'node:process';
import {Readable, type Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {getErrorText} from '../utils/error-text.js';
import {sanitizeText} from '../utils/safe-content.js';
import type {MediaDownload} from './media-download.js';
import {readForPlayer} from './mp4-index.js';

export const VIDEO_FPS = 30;

// Outside the id range used by ink-picture
const FRAME_IDS = [901, 902] as const;
const KITTY_CHUNK_SIZE = 4096;
// Taller frames cost bandwidth without looking better in a terminal window
const MAX_PIXEL_HEIGHT = 960;

export type VideoLayout = {
	/** 1-based terminal position of the top left corner */
	row: number;
	column: number;
	/** Size on screen, in cells */
	rows: number;
	columns: number;
	/** Size of the decoded frames */
	pixelWidth: number;
	pixelHeight: number;
};

const toEven = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** The biggest size, in pixels, that fits in an area keeping the proportions. */
export function fitInArea(
	source: {width: number; height: number},
	area: {
		rows: number;
		columns: number;
		cellWidth: number;
		cellHeight: number;
	},
): {width: number; height: number} {
	const scale = Math.min(
		(area.columns * area.cellWidth) / source.width,
		(area.rows * area.cellHeight) / source.height,
	);
	return {width: source.width * scale, height: source.height * scale};
}

/** Fits a video in an area of the screen, centered and with its proportions. */
export function getVideoLayout(
	source: {width?: number; height?: number},
	area: {
		row: number;
		column: number;
		rows: number;
		columns: number;
		cellWidth: number;
		cellHeight: number;
	},
): VideoLayout {
	const {width, height} = fitInArea(
		source.width && source.height
			? {width: source.width, height: source.height}
			: {width: 9, height: 16},
		area,
	);
	const columns = Math.max(1, Math.floor(width / area.cellWidth));
	const rows = Math.max(1, Math.floor(height / area.cellHeight));
	const reduction = Math.min(1, MAX_PIXEL_HEIGHT / height);

	return {
		row: area.row + Math.floor((area.rows - rows) / 2),
		column: area.column + Math.floor((area.columns - columns) / 2),
		rows,
		columns,
		pixelWidth: toEven(width * reduction),
		pixelHeight: toEven(height * reduction),
	};
}

/**
 * Builds the escape sequence that shows a raw RGB frame with the Kitty graphics
 * protocol. Two image ids alternate, so the old frame goes away only once the
 * new one is on screen.
 */
export function encodeFrame(
	frame: Uint8Array,
	layout: VideoLayout,
	frameNumber: number,
): string {
	const id = FRAME_IDS[frameNumber % 2]!;
	const previousId = FRAME_IDS[(frameNumber + 1) % 2]!;
	const payload = Buffer.from(
		frame.buffer,
		frame.byteOffset,
		frame.byteLength,
	).toString('base64');
	const parts = [`\u001B7\u001B[${layout.row};${layout.column}H`];

	for (let start = 0; start < payload.length; start += KITTY_CHUNK_SIZE) {
		const more = start + KITTY_CHUNK_SIZE < payload.length ? 1 : 0;
		const control =
			start === 0
				? `a=T,f=24,s=${layout.pixelWidth},v=${layout.pixelHeight},i=${id},p=1,C=1,q=2,c=${layout.columns},r=${layout.rows},m=${more}`
				: `m=${more},q=2`;
		parts.push(
			`\u001B_G${control};${payload.slice(start, start + KITTY_CHUNK_SIZE)}\u001B\\`,
		);
	}

	parts.push(`\u001B_Ga=d,d=I,i=${previousId},q=2\u001B\\\u001B8`);
	return parts.join('');
}

/** Escape sequence that removes the video from the screen and from memory. */
export const clearFrames = FRAME_IDS.map(
	id => `\u001B_Ga=d,d=I,i=${id},q=2\u001B\\`,
).join('');

export const missingPlayerMessage =
	process.platform === 'darwin'
		? 'Playing this needs ffmpeg (brew install ffmpeg)'
		: 'Playing this needs ffmpeg on PATH';

/** With this set, ffmpeg would write on the disk what it does */
const getPlayerEnvironment = () => ({...process.env, FFREPORT: undefined});

/** Whether ffmpeg is there and starts. */
export async function isPlayerInstalled(): Promise<boolean> {
	return new Promise(resolve => {
		const child = spawn('ffmpeg', ['-version'], {
			stdio: 'ignore',
			env: getPlayerEnvironment(),
		});
		child.once('error', () => {
			resolve(false);
		});
		child.once('close', code => {
			resolve(code === 0);
		});
	});
}

/** Why a video cannot be played, trying its first frame without showing it. */
export async function getPlaybackProblem(
	media: MediaDownload,
): Promise<string | undefined> {
	return new Promise(resolve => {
		const stop = startPlayback({
			media,
			size: {width: 2, height: 2},
			hasSound: false,
			async onFrame() {
				stop();
				resolve(undefined);
			},
			onEnd() {
				resolve('There is nothing to see in it');
			},
			onError: resolve,
		});
	});
}

type PlaybackOptions = {
	readonly media: MediaDownload;
	/** Missing for sound-only media */
	readonly size?: {width: number; height: number};
	readonly hasSound: boolean;
	/** Seconds from the beginning */
	readonly startAt?: number;
	/** Only for sound-only media: 2 is twice as fast, with the same voice */
	readonly speed?: number;
	/** Shows a frame; the ones decoded before it resolves are skipped */
	readonly onFrame?: (frame: Uint8Array) => Promise<void>;
	/** Called with the current position, in seconds */
	readonly onProgress?: (position: number) => void;
	readonly onEnd: () => void;
	readonly onError: (message: string) => void;
};

/** Builds the ffmpeg arguments: frames go to stdout, sound to the speakers. */
export function getFfmpegArguments(
	{
		size,
		hasSound,
		startAt = 0,
		speed = 1,
	}: Pick<PlaybackOptions, 'size' | 'hasSound' | 'startAt' | 'speed'>,
	platform = process.platform,
): string[] {
	const result = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
	if (!size) {
		// Tells how much was played, five times per second
		result.push(
			'-progress',
			platform === 'win32' ? 'pipe:2' : 'pipe:1',
			'-stats_period',
			'0.2',
		);
	}

	if (startAt > 0) {
		result.push('-ss', startAt.toFixed(2));
	}

	// It reads only what the app gives it, never the network or a file: a video
	// can contain addresses of its own
	result.push('-protocol_whitelist', 'pipe');
	if (size) {
		// The speakers keep the pace on their own, the frames don't
		result.push('-re');
	} else if (platform === 'win32') {
		// The second player can buffer audio. Keep the receipt and playhead
		// close to what is actually playing.
		result.push('-readrate', String(speed));
	}

	result.push('-i', 'pipe:0');

	if (size) {
		result.push(
			'-map',
			'0:v:0',
			'-vf',
			`scale=${size.width}:${size.height},fps=${VIDEO_FPS}`,
			'-f',
			'rawvideo',
			'-pix_fmt',
			'rgb24',
			'pipe:1',
		);
	}

	if (hasSound) {
		result.push(
			'-map',
			'0:a:0',
			...(!size && speed !== 1 ? ['-af', `atempo=${speed}`] : []),
		);
		if (platform === 'win32')
			result.push('-f', 'wav', size ? 'pipe:3' : 'pipe:1');
		else if (platform === 'darwin') result.push('-f', 'audiotoolbox', '-');
		else result.push('-f', 'pulse', 'ai1');
	}

	return result;
}

/**
 * Reads what ffmpeg says of its progress, which can come in pieces or more than
 * once at a time, and tells how many seconds it has played.
 */
export function makeProgressReader(
	onSeconds: (seconds: number) => void,
): (chunk: Uint8Array) => void {
	const decoder = new TextDecoder();
	let rest = '';
	return chunk => {
		const text = rest + decoder.decode(chunk);
		const end = text.lastIndexOf('\n') + 1;
		rest = text.slice(end);
		const complete = text.slice(0, end);
		const last = [...complete.matchAll(/^out_time_us=(\d+)$/gm)].at(-1);
		if (last) onSeconds(Number(last[1]) / 1e6);
	};
}

/**
 * Plays a video or a voice message with ffmpeg.
 *
 * @returns a function that stops the playback
 */
export function startPlayback(
	options: PlaybackOptions,
	platform = process.platform,
): () => void {
	const {size, startAt = 0, speed = 1} = options;
	const {onFrame, onProgress, onEnd, onError} = options;
	const frameSize = size ? size.width * size.height * 3 : 0;
	let child: ChildProcess | undefined;
	let speakers: ChildProcess | undefined;
	let isStopped = false;

	const stop = () => {
		isStopped = true;
		process.off('exit', stop);
		child?.kill('SIGKILL');
		speakers?.kill('SIGKILL');
	};

	const feed = async (input: Writable) => {
		let problem: unknown;
		async function* read() {
			try {
				yield* readForPlayer(options.media.read());
			} catch (error) {
				problem = error;
			}
		}

		try {
			await pipeline(Readable.from(read()), input);
		} catch {
			// The player closes when it has enough or fails, and then says why
		}

		if (!problem || isStopped) return;
		stop();
		onError(getErrorText(problem));
	};

	const run = (hasSound: boolean) => {
		let frames = 0;
		let filled = 0;
		let isDrawing = false;
		let errorOutput = '';
		const readProgress = makeProgressReader(played => {
			onProgress?.(startAt + played * speed);
		});
		const frame = new Uint8Array(frameSize);
		const usePlayer = platform === 'win32' && hasSound;
		const current = spawn(
			'ffmpeg',
			getFfmpegArguments({...options, hasSound}, platform),
			{
				stdio: ['pipe', 'pipe', 'pipe', usePlayer && size ? 'pipe' : 'ignore'],
				windowsHide: true,
				env: getPlayerEnvironment(),
			},
		);
		child = current;
		void feed(current.stdin!);

		// FFmpeg builds for Windows have no PulseAudio output. Only decoded
		// WAV goes to ffplay and it can read only its input pipe.
		let playerDone: Promise<boolean> | undefined;
		if (usePlayer) {
			const player = spawn(
				'ffplay',
				[
					'-nodisp',
					'-autoexit',
					'-loglevel',
					'error',
					'-protocol_whitelist',
					'pipe',
					'-f',
					'wav',
					'-i',
					'pipe:0',
				],
				{
					stdio: ['pipe', 'ignore', 'ignore'],
					windowsHide: true,
					env: getPlayerEnvironment(),
				},
			);
			speakers = player;
			playerDone = new Promise(resolve => {
				player.once('error', () => {
					if (!isStopped && player === speakers) {
						stop();
						onError('Playing sound on Windows needs ffplay on PATH');
					}

					resolve(false);
				});
				player.once('close', code => {
					resolve(code === 0);
				});
			});
			const sound = size ? current.stdio[3] : current.stdout;
			if (sound instanceof Readable)
				void pipeline(sound, player.stdin).catch(() => undefined);
			if (!size) current.stderr!.on('data', readProgress);
		}

		const draw = async (complete: Uint8Array) => {
			isDrawing = true;
			await onFrame?.(complete);
			isDrawing = false;
		};

		if (size !== undefined || !usePlayer)
			current.stdout!.on('data', (chunk: Uint8Array) => {
				if (isStopped) return;
				if (!size) {
					readProgress(chunk);
					return;
				}

				let offset = 0;
				while (offset < chunk.length) {
					const copied = Math.min(chunk.length - offset, frameSize - filled);
					frame.set(chunk.subarray(offset, offset + copied), filled);
					offset += copied;
					filled += copied;
					if (filled === frameSize) {
						filled = 0;
						frames++;
						onProgress?.(startAt + frames / VIDEO_FPS);
						if (!isDrawing) void draw(Uint8Array.from(frame));
					}
				}
			});
		current.stderr!.on('data', (chunk: Uint8Array) => {
			errorOutput = (errorOutput + Buffer.from(chunk).toString('utf8')).slice(
				-500,
			);
		});
		current.on('error', error => {
			if (isStopped) return;
			stop();
			onError(
				(error as NodeJS.ErrnoException).code === 'ENOENT'
					? missingPlayerMessage
					: getErrorText(error),
			);
		});
		current.on('close', async code => {
			if (isStopped) return;
			// Videos without sound make ffmpeg fail before the first frame
			if (
				code !== 0 &&
				hasSound &&
				size &&
				frames === 0 &&
				errorOutput.includes('matches no streams')
			) {
				speakers?.kill('SIGKILL');
				speakers = undefined;
				run(false);
				return;
			}

			if (playerDone && code === 0) {
				const played = await playerDone;
				if (isStopped) return;
				if (!played) {
					stop();
					onError('Could not play audio with ffplay');
					return;
				}
			}

			stop();
			if (code === 0 || frames > 0) {
				onEnd();
			} else {
				const lines = errorOutput.split('\n').filter(line => line.trim());
				// It can repeat what is written in the video
				onError(sanitizeText(lines.at(-1) ?? 'Playback failed'));
			}
		});
	};

	process.once('exit', stop);
	try {
		run(options.hasSound);
	} catch (error) {
		stop();
		onError(getErrorText(error));
	}

	return stop;
}
