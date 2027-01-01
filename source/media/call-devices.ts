import {Buffer} from 'node:buffer';
import {execFile, spawn} from 'node:child_process';
import process from 'node:process';
import type {CallContext} from '../chat/video-call.js';

const environment = () => ({...process.env, FFREPORT: undefined});
const quiet = ['-hide_banner', '-loglevel', 'error'];
const fit =
	'scale=640:480:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=640:480:(ow-iw)/2:(oh-ih)/2,setsar=1';
const audioFormat = ['-f', 's16le', '-ar', '16000'];
const pipeOnly = [
	'-protocol_whitelist',
	'pipe',
	'-probesize',
	'32',
	'-analyzeduration',
	'0',
];

export const cameraEncoding = [
	'-an',
	'-vf',
	fit + ',fps=15',
	'-c:v',
	'libx264',
	'-preset',
	'ultrafast',
	'-tune',
	'zerolatency',
	'-profile:v',
	'baseline',
	'-level',
	'3.1',
	'-pix_fmt',
	'yuv420p',
	'-b:v',
	'600k',
	'-g',
	'15',
	'-bf',
	'0',
	'-flush_packets',
	'1',
	'-f',
	'h264',
	'pipe:1',
];
export const incomingVideo = [
	...pipeOnly,
	'-f',
	'h264',
	'-threads',
	'1',
	'-flags',
	'low_delay',
	'-max_pixels',
	'8294400',
	'-i',
	'pipe:0',
	'-an',
	'-vf',
	fit,
	'-pix_fmt',
	'yuv420p',
	'-f',
	'rawvideo',
	'pipe:1',
];

export function captureInputs(
	platform: NodeJS.Platform,
	listing = '',
	withVideo = true,
) {
	if (platform === 'darwin')
		return {
			camera: ['-f', 'avfoundation', '-framerate', '30', '-i', 'default:none'],
			mic: ['-f', 'avfoundation', '-i', 'none:default'],
		};
	if (platform === 'linux')
		return {
			camera: ['-f', 'v4l2', '-i', '/dev/video0'],
			mic: ['-f', 'pulse', '-i', 'default'],
		};
	if (platform !== 'win32') throw new Error('Unsupported device');
	const video = /"([^":\r\n]+)" \(video\)/.exec(listing)?.[1];
	const audio = /"([^":\r\n]+)" \(audio\)/.exec(listing)?.[1];
	if ((withVideo && !video) || !audio) throw new Error('Missing device');
	return {
		camera: ['-f', 'dshow', '-i', 'video=' + (video ?? '')],
		mic: ['-f', 'dshow', '-i', 'audio=' + audio],
	};
}

async function listDevices(signal: AbortSignal): Promise<string> {
	if (process.platform !== 'win32') return '';
	return new Promise(resolve => {
		execFile(
			'ffmpeg',
			['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
			{env: environment(), timeout: 5000, signal, windowsHide: true},
			(_error, _out, listing) => {
				resolve(listing);
			},
		);
	});
}

/** One reusable frame. The pieces on a pipe rarely end at frame boundaries. */
export function readFrames(show: (pixels: Uint8Array) => void) {
	const frame = Buffer.alloc(640 * 480 * 1.5);
	let offset = 0;
	return (chunk: Uint8Array) => {
		let start = 0;
		while (start < chunk.length) {
			const length = Math.min(chunk.length - start, frame.length - offset);
			frame.set(chunk.subarray(start, start + length), offset);
			start += length;
			offset += length;
			if (offset === frame.length) {
				show(frame);
				offset = 0;
			}
		}
	};
}

export type CallDevices = {
	audio: (data: Uint8Array) => void;
	video: (data: Uint8Array, rotation: number) => void;
};

export async function openDevices(
	{signal, end, picture}: CallContext,
	send: (kind: 'audio' | 'video', data: Uint8Array) => void,
	withVideo = true,
): Promise<CallDevices> {
	const input = captureInputs(
		process.platform,
		await listDevices(signal),
		withVideo,
	);
	signal.throwIfAborted();
	const failure = () => {
		end(
			withVideo
				? 'Check FFmpeg, camera, microphone and speaker permissions.'
				: 'Check FFmpeg, microphone and speaker permissions.',
		);
	};

	const launch = (args: string[], player = false) => {
		const child = spawn(player ? 'ffplay' : 'ffmpeg', [...quiet, ...args], {
			env: environment(),
			stdio: ['pipe', 'pipe', 'ignore'],
			windowsHide: true,
		});
		const stop = () => {
			child.kill('SIGKILL');
		};

		signal.addEventListener('abort', stop, {once: true});
		child.on('error', failure);
		child.stdin.on('error', failure);
		child.stdout.on('error', failure);
		child.once('close', () => {
			signal.removeEventListener('abort', stop);
			if (!signal.aborted) failure();
		});
		return child;
	};

	const speaker =
		process.platform === 'win32'
			? launch(
					[
						'-nodisp',
						'-autoexit',
						...pipeOnly,
						...audioFormat,
						'-ch_layout',
						'mono',
						'-i',
						'pipe:0',
					],
					true,
				)
			: launch([
					...pipeOnly,
					...audioFormat,
					'-ac',
					'1',
					'-i',
					'pipe:0',
					'-f',
					...(process.platform === 'darwin'
						? ['audiotoolbox', '-']
						: ['pulse', 'ai1']),
				]);
	let rotation = 0;
	const decoder = withVideo ? launch(incomingVideo) : undefined;
	decoder?.stdout.on(
		'data',
		readFrames(pixels => {
			picture({pixels, width: 640, height: 480, rotation});
		}),
	);
	const capture = async (kind: 'audio' | 'video', args: string[]) =>
		new Promise<void>((resolve, reject) => {
			const child = launch(args);
			const cancel = () => {
				reject(new Error('Capture stopped'));
			};

			signal.addEventListener('abort', cancel, {once: true});
			child.stdout.once('data', () => {
				signal.removeEventListener('abort', cancel);
				resolve();
			});
			child.stdout.on('data', (data: Uint8Array) => {
				if (!signal.aborted) send(kind, data);
			});
		});
	// Do not ring a contact if either input cannot actually produce samples.
	await Promise.all([
		capture('audio', [
			...input.mic,
			'-vn',
			'-ac',
			'1',
			...audioFormat,
			'-flush_packets',
			'1',
			'pipe:1',
		]),
		withVideo
			? capture('video', [...input.camera, ...cameraEncoding])
			: undefined,
	]);
	return {
		audio(data) {
			if (!signal.aborted && speaker.stdin.writableLength < 16_000)
				speaker.stdin.write(data);
		},
		video(data, angle) {
			rotation = angle;
			if (
				!signal.aborted &&
				decoder &&
				decoder.stdin.writableLength < 1024 * 1024
			)
				decoder.stdin.write(data);
		},
	};
}
