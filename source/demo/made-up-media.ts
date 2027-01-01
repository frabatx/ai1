import {Buffer} from 'node:buffer';
import {Jimp, rgbaToInt} from 'jimp';

type Color = readonly [red: number, green: number, blue: number];

const SAMPLE_RATE = 8000;
const SKY: Color = [44, 45, 92];
const HORIZON: Color = [255, 176, 122];
const SUN: Color = [255, 238, 200];
const SUN_SIZE = 0.07;
// The mountains, from the closest
const RIDGES: ReadonlyArray<{top: number; color: Color}> = [
	{top: 0.86, color: [28, 28, 58]},
	{top: 0.72, color: [66, 54, 96]},
	{top: 0.6, color: [116, 78, 118]},
	{top: 0.5, color: [176, 108, 128]},
];

const mix = (from: Color, to: Color, amount: number): Color => {
	const part = Math.min(1, Math.max(0, amount));
	const [red, green, blue] = from.map(
		(value, index) => value + (to[index]! - value) * part,
	);
	return [red!, green!, blue!];
};

/** How much a mountain goes up or down at a point, different for each ridge */
const getSlope = (x: number, ridge: number) =>
	Math.sin(x * 5 + ridge * 2) * 0.06 +
	Math.sin(x * 13 + ridge * 5) * 0.025 +
	Math.sin(x * 37 + ridge * 11) * 0.008;

function getColor(x: number, y: number, ratio: number): Color {
	const ridge = RIDGES.find(
		({top}, index) => y > top + getSlope(x * ratio, index),
	);
	if (ridge) return ridge.color;
	const distance = Math.hypot((x - 0.68) * ratio, y - 0.34);
	const glow = Math.exp((SUN_SIZE - distance) * 6);
	const sky = mix(SKY, HORIZON, y * 1.8);
	return distance < SUN_SIZE ? SUN : mix(sky, SUN, glow * 0.7);
}

/** A view that is nowhere: mountains in front of the sun. */
async function makePhoto(
	width: number,
	height: number,
	isSticker = false,
): Promise<Uint8Array> {
	const image = new Jimp({width, height});
	image.scan((x, y, index) => {
		if (isSticker) {
			const radius = Math.hypot(x / width - 0.5, y / height - 0.5);
			if (radius > 0.49) return;
			if (radius > 0.46) {
				image.bitmap.data.writeUInt32BE(0xff_ff_ff_ff, index);
				return;
			}
		}

		const color = getColor(x / width, y / height, width / height);
		const [red, green, blue] = color.map(value => Math.round(value));
		image.bitmap.data.writeUInt32BE(rgbaToInt(red!, green!, blue!, 255), index);
	});
	return isSticker
		? image.getBuffer('image/png')
		: image.getBuffer('image/jpeg');
}

/** How loud a made-up voice is at each moment, from 0 to 1 */
export const makeWaveform = (length: number): number[] =>
	Array.from({length}, (_, index) => {
		const words = Math.abs(Math.sin(index / 3.1) * Math.cos(index / 7.7));
		return 0.12 + 0.88 * words ** 0.7;
	});

/** A low note that goes up and down: a WAV file. */
function makeSound(seconds: number): Uint8Array {
	const samples = seconds * SAMPLE_RATE;
	const file = Buffer.alloc(44 + samples * 2);
	file.write('RIFF', 0);
	file.writeUInt32LE(file.length - 8, 4);
	file.write('WAVEfmt ', 8);
	file.writeUInt32LE(16, 16);
	// Not compressed, one channel
	file.writeUInt16LE(1, 20);
	file.writeUInt16LE(1, 22);
	file.writeUInt32LE(SAMPLE_RATE, 24);
	file.writeUInt32LE(SAMPLE_RATE * 2, 28);
	file.writeUInt16LE(2, 32);
	file.writeUInt16LE(16, 34);
	file.write('data', 36);
	file.writeUInt32LE(samples * 2, 40);
	for (let index = 0; index < samples; index++) {
		const time = index / SAMPLE_RATE;
		const loudness = Math.abs(Math.sin(time * 2)) * 3000;
		const note = Math.sin(2 * Math.PI * 220 * time);
		file.writeInt16LE(Math.round(note * loudness), 44 + index * 2);
	}

	return file;
}

/** What a `ref` of the demo stands for: `landscape`, `portrait` or `voice-8` */
export async function makeFile(ref: string): Promise<Uint8Array> {
	const [name, seconds] = ref.split('-');
	switch (name) {
		case 'landscape': {
			return makePhoto(1200, 800);
		}

		case 'portrait': {
			return makePhoto(800, 1200);
		}

		case 'sticker': {
			return makePhoto(256, 256, true);
		}

		case 'voice': {
			return makeSound(Number(seconds));
		}

		default: {
			throw new Error('This is not one of the demo');
		}
	}
}
