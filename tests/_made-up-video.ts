import {Buffer} from 'node:buffer';

/** A part of an MP4, with its size and its name of four letters */
export const makeBox = (name: string, ...content: Uint8Array[]) => {
	const body = Buffer.concat(content);
	const header = Buffer.alloc(8);
	header.writeUInt32BE(body.length + 8);
	header.write(name, 4);
	return Buffer.concat([header, body]);
};

const makeNumbers = (length: number, numbers: Record<number, number>) => {
	const content = Buffer.alloc(length);
	for (const [offset, value] of Object.entries(numbers)) {
		content.writeUInt32BE(value, Number(offset));
	}

	return content;
};

const ONE = 65_536;

/** All that is known of a video before playing it, with nothing to play */
export function makeVideo({
	width = 640,
	height = 360,
	seconds = 5,
	isOnSide = false,
} = {}): Uint8Array {
	// Thousandths of a second, and how many of them
	const header = makeNumbers(100, {12: 1000, 16: seconds * 1000});
	// How it is turned and its size are the last things: 9 numbers and 2
	const turn = isOnSide ? {44: ONE} : {40: ONE};
	const size = {76: width * ONE, 80: height * ONE};
	return Buffer.concat([
		makeBox('ftyp', Buffer.from('isom\0\0\0\0isom')),
		makeBox(
			'moov',
			makeBox('mvhd', header),
			// The sound has no size
			makeBox('trak', makeBox('tkhd', makeNumbers(84, {40: ONE}))),
			makeBox('trak', makeBox('tkhd', makeNumbers(84, {...turn, ...size}))),
		),
		makeBox('mdat', Buffer.from('sound and picture')),
	]);
}
