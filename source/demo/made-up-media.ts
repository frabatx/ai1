import {Buffer} from 'node:buffer';
import {Jimp, rgbaToInt} from 'jimp';

const SAMPLE_RATE = 8000;

/** A photo with nothing in it but some colors. */
export async function makePhoto(
	width: number,
	height: number,
): Promise<Uint8Array> {
	const image = new Jimp({width, height});
	image.scan((x, y, index) => {
		const color = rgbaToInt(
			Math.round((x / width) * 255),
			Math.round((y / height) * 255),
			160,
			255,
		);
		image.bitmap.data.writeUInt32BE(color, index);
	});
	return image.getBuffer('image/png');
}

/** How loud a made-up voice is at each moment, from 0 to 1 */
export const makeWaveform = (length: number): number[] =>
	Array.from({length}, (_, index) => Math.abs(Math.sin(index / 5)));

/** A low note that goes up and down: a WAV file. */
export function makeSound(seconds: number): Uint8Array {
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
