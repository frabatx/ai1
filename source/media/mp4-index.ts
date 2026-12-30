import {Buffer} from 'node:buffer';

// An MP4 is a row of boxes, each with its size and a name of four letters, and
// some of them have others inside. "moov" is the index, that says where each
// piece of "mdat" goes: a player that cannot go back needs it first

const HEADER_LENGTH = 8;
const LONG_HEADER_LENGTH = 16;
/** Those that lead from the index to the lists of positions */
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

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

function readBoxes(data: Uint8Array, start: number, end: number): Box[] {
	const boxes: Box[] = [];
	for (let at = start; at < end; ) {
		const box = readBox(data, at);
		if (!box || box.end < box.contentStart) break;
		boxes.push({...box, end: Math.min(box.end, end)});
		at = box.end;
	}

	return boxes;
}

/** Whether the index is at the end, or nothing if more is needed to know. */
function isIndexLast(data: Uint8Array): boolean | undefined {
	for (let at = 0; ; ) {
		const box = readBox(data, at);
		if (!box) return undefined;
		// Not an MP4, or one that makes no sense: the player says so
		if (at === 0 && box.name !== 'ftyp') return false;
		if (box.name === 'moov' || box.end < box.contentStart) return false;
		if (box.name === 'mdat') return true;
		at = box.end;
	}
}

/** Changes, in an index, the positions of what moves with it. */
function movePositions(
	index: Uint8Array,
	{start, contentStart, end, name}: Box,
	move: (position: number) => number,
): void {
	if (CONTAINERS.has(name)) {
		for (const box of readBoxes(index, contentStart, end)) {
			movePositions(index, box, move);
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
	const boxes = readBoxes(data, 0, data.length);
	const index = boxes.find(({name}) => name === 'moov');
	const content = boxes.find(({name}) => name === 'mdat');
	if (!index || !content || index.start < content.start) return data;

	const moved = data.slice(index.start, index.end);
	const [box] = readBoxes(moved, 0, moved.length);
	try {
		movePositions(moved, box!, position =>
			position >= content.start && position < index.start
				? position + moved.length
				: position,
		);
	} catch {
		// It is broken: the player says so
		return data;
	}

	return Buffer.concat([
		data.subarray(0, content.start),
		moved,
		data.subarray(content.start, index.start),
		data.subarray(index.end),
	]);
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
	let isLast: boolean | undefined;
	for await (const chunk of chunks) {
		if (isLast === false) {
			yield chunk;
			continue;
		}

		waiting.push(chunk);
		if (isLast) continue;
		const start = Buffer.concat(waiting);
		waiting = [start];
		isLast = isIndexLast(start);
		if (isLast === false) yield start;
	}

	if (isLast !== false) yield moveIndexFirst(Buffer.concat(waiting));
}
