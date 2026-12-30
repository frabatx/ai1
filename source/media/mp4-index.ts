import {Buffer} from 'node:buffer';

// An MP4 is a row of boxes, each with its size and a name of four letters, and
// some of them have others inside. "moov" is the index, that says where each
// piece of "mdat" goes: a player that cannot go back needs it first

const HEADER_LENGTH = 8;
const LONG_HEADER_LENGTH = 16;
/** Those that lead from the index to the lists of positions */
const CONTAINERS = ['moov', 'trak', 'mdia', 'minf', 'stbl'];
/** Before the index or the content there are only a few, and small */
const MAX_START_LENGTH = 1024 * 1024;
/** Far more than any video has, one next to the other */
const MAX_BOXES = 1000;

type Box = {
	readonly name: string;
	readonly start: number;
	readonly contentStart: number;
	readonly end: number;
};

const view = (data: Uint8Array) =>
	new DataView(data.buffer, data.byteOffset, data.byteLength);

/** The box at a point, or nothing if its header is not all there. */
function readBox(data: Uint8Array, start: number): Box | undefined {
	const nameStart = start + 4;
	const headerEnd = start + HEADER_LENGTH;
	if (headerEnd > data.length) return undefined;
	const name = String.fromCodePoint(...data.subarray(nameStart, headerEnd));
	const size = view(data).getUint32(start);
	if (size !== 1) {
		// Zero means up to the end of the file
		const end = size === 0 ? Infinity : start + size;
		return {name, start, contentStart: headerEnd, end};
	}

	const contentStart = start + LONG_HEADER_LENGTH;
	if (contentStart > data.length) return undefined;
	const end = start + Number(view(data).getBigUint64(headerEnd));
	return {name, start, contentStart, end};
}

/** Throws if they make no sense: then the player says what is wrong. */
function readBoxes(data: Uint8Array, start: number, end: number): Box[] {
	const boxes: Box[] = [];
	// A few bytes can be left after the last one
	for (let at = start; at + HEADER_LENGTH <= end; ) {
		const box = readBox(data, at);
		const boxEnd = box?.end === Infinity ? end : box?.end;
		const isBroken =
			!box || !boxEnd || boxEnd < box.contentStart || boxEnd > end;
		if (isBroken || boxes.length === MAX_BOXES) {
			throw new RangeError(`Not a box at ${at}`);
		}

		boxes.push({...box, end: boxEnd});
		at = boxEnd;
	}

	return boxes;
}

/**
 * Whether the index is at the end.
 *
 * @returns how much of the file is needed to know, when what is here is not
 * enough
 */
function isIndexLast(data: Uint8Array): boolean | number {
	for (let at = 0; ; ) {
		// Not an MP4, or one that makes no sense: the player says so
		if (at > MAX_START_LENGTH) return false;
		const box = readBox(data, at);
		if (!box) return at + LONG_HEADER_LENGTH;
		if (at === 0 && box.name !== 'ftyp') return false;
		if (box.name === 'moov' || box.end < box.contentStart) return false;
		if (box.name === 'mdat') return true;
		at = box.end;
	}
}

/**
 * Changes, in an index, the positions of what moves with it.
 *
 * @param depth - How many boxes it is in: each kind has its own place
 */
function movePositions(
	index: Uint8Array,
	{start, contentStart, end, name}: Box,
	move: (position: number) => number,
	depth = 0,
): void {
	if (name === CONTAINERS[depth]) {
		for (const box of readBoxes(index, contentStart, end)) {
			movePositions(index, box, move, depth + 1);
		}
	}

	if (name !== 'stco' && name !== 'co64') return;
	const numbers = view(index);
	const length = name === 'stco' ? 4 : 8;
	// Version and flags, how many they are, and then the positions
	const first = contentStart + 8;
	const last = first + numbers.getUint32(contentStart + 4) * length;
	if (last > end) throw new RangeError(`Too many positions at ${start}`);
	for (let at = first; at < last; at += length) {
		if (name === 'stco') {
			numbers.setUint32(at, move(numbers.getUint32(at)));
		} else {
			const moved = move(Number(numbers.getBigUint64(at)));
			numbers.setBigUint64(at, BigInt(moved));
		}
	}
}

/** The same video with its index before what it is about. */
export function moveIndexFirst(data: Uint8Array): Uint8Array {
	try {
		return moveIndex(data);
	} catch (error) {
		// It is broken: the player says so
		if (error instanceof RangeError) return data;
		throw error;
	}
}

function moveIndex(data: Uint8Array): Uint8Array {
	const boxes = readBoxes(data, 0, data.length);
	const index = boxes.find(({name}) => name === 'moov');
	const content = boxes.find(({name}) => name === 'mdat');
	if (!index || !content || index.start < content.start) return data;

	const moved = data.slice(index.start, index.end);
	// Up to the end of the file is no longer true
	if (view(moved).getUint32(0) === 0) view(moved).setUint32(0, moved.length);
	const [box] = readBoxes(moved, 0, moved.length);
	movePositions(moved, box!, position =>
		position >= content.start && position < index.start
			? position + moved.length
			: position,
	);
	return Buffer.concat([
		data.subarray(0, content.start),
		moved,
		data.subarray(content.start, index.start),
		data.subarray(index.end),
	]);
}

export type VideoInfo = {
	/** As it is seen, also when it is kept on its side */
	readonly width: number;
	readonly height: number;
	readonly durationMs: number;
};

/** The size and the length of a video, or nothing if it does not say them. */
export function getVideoInfo(data: Uint8Array): VideoInfo | undefined {
	try {
		return readInfo(data);
	} catch (error) {
		if (error instanceof RangeError) return undefined;
		throw error;
	}
}

function readInfo(data: Uint8Array): VideoInfo | undefined {
	const numbers = view(data);
	const find = (boxes: Box[], name: string) =>
		boxes.filter(box => box.name === name);
	const open = ({contentStart, end}: Box) => readBoxes(data, contentStart, end);

	const [index] = find(readBoxes(data, 0, data.length), 'moov');
	if (!index) return undefined;
	const [header] = find(open(index), 'mvhd');
	if (!header) return undefined;

	// Version and flags, two dates, how many units are in a second, and how many
	// the video lasts. In the newer version the dates and the last one are longer
	const isLong = numbers.getUint8(header.contentStart) === 1;
	const scaleStart = header.contentStart + (isLong ? 20 : 12);
	const scale = numbers.getUint32(scaleStart);
	const length = isLong
		? Number(numbers.getBigUint64(scaleStart + 4))
		: numbers.getUint32(scaleStart + 4);

	for (const track of find(open(index), 'trak')) {
		const [size] = find(open(track), 'tkhd');
		if (!size) continue;
		const {end} = size;
		// It ends with how the picture is turned, in 9 numbers, and its size
		const width = Math.round(numbers.getUint32(end - 8) / 65_536);
		const height = Math.round(numbers.getUint32(end - 4) / 65_536);
		// The sound has a track too, with no size
		if (!width || !height || !scale) continue;
		const isOnSide = numbers.getInt32(end - 44) === 0;
		return {
			width: isOnSide ? height : width,
			height: isOnSide ? width : height,
			durationMs: Math.round((length / scale) * 1000),
		};
	}

	return undefined;
}

/**
 * Gives a video to a player that cannot go back in what it reads. It starts at
 * once when the index is at the beginning, as almost always; if not, once it is
 * all here. Nothing is written on the disk meanwhile.
 */
export async function* readForPlayer(
	chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
	let waiting: Uint8Array[] = [];
	let length = 0;
	// Until it is known, how much is needed to know it
	let isLast: boolean | number = HEADER_LENGTH;
	for await (const chunk of chunks) {
		if (isLast === false) {
			yield chunk;
			continue;
		}

		waiting.push(chunk);
		length += chunk.length;
		if (isLast === true || length < isLast) continue;
		const start = Buffer.concat(waiting);
		waiting = [start];
		isLast = isIndexLast(start);
		if (isLast === false) yield start;
	}

	if (isLast !== false) yield moveIndexFirst(Buffer.concat(waiting));
}
