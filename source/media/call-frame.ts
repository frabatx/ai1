import {Buffer} from 'node:buffer';
import type {CallFrame} from '../chat/video-call.js';
import {encodeFrame, getVideoLayout} from './video-player.js';

type Area = Parameters<typeof getVideoLayout>[1];
const clamp = (value: number) => Math.min(255, Math.max(0, value >> 8));

/** Convert just the samples that will be visible, rotating a phone's picture. */
export function drawCallFrame(
	{pixels, width, height, rotation, format}: CallFrame,
	area: Area,
	kitty: boolean,
	index: number,
): string | undefined {
	if (
		!Number.isSafeInteger(width) ||
		!Number.isSafeInteger(height) ||
		width < 2 ||
		height < 2 ||
		width > 4096 ||
		height > 4096 ||
		width % 2 !== 0 ||
		height % 2 !== 0 ||
		pixels.length !== width * height * (format === 'rgba' ? 4 : 1.5)
	)
		return undefined;
	const turned = rotation === 90 || rotation === 270;
	const size = turned ? {width: height, height: width} : {width, height};
	const layout = getVideoLayout(size, area);
	const scale = kitty
		? Math.min(1, 640 / layout.pixelWidth)
		: Math.min(1, 100 / layout.columns, 60 / layout.rows);
	const columns = Math.max(
		1,
		Math.floor((kitty ? layout.pixelWidth : layout.columns) * scale),
	);
	const rows =
		Math.max(
			1,
			Math.floor((kitty ? layout.pixelHeight : layout.rows) * scale),
		) * (kitty ? 1 : 2);
	const rgb = Buffer.alloc(columns * rows * 3);
	const plane = width * height;
	let i = 0;
	for (let row = 0; row < rows; row++) {
		const v = Math.floor((row * size.height) / rows);
		for (let col = 0; col < columns; col++) {
			const u = Math.floor((col * size.width) / columns);
			const x =
				rotation === 180 || rotation === 270
					? width - 1 - (turned ? v : u)
					: turned
						? v
						: u;
			const y =
				rotation === 90 || rotation === 180
					? height - 1 - (turned ? u : v)
					: turned
						? u
						: v;
			if (format === 'rgba') {
				const start = (y * width + x) * 4;
				rgb[i++] = pixels[start]!;
				rgb[i++] = pixels[start + 1]!;
				rgb[i++] = pixels[start + 2]!;
				continue;
			}

			const offset = plane + (y >> 1) * (width >> 1) + (x >> 1);
			const luma = 298 * (pixels[y * width + x]! - 16) + 128;
			const blue = pixels[offset]! - 128;
			const red = pixels[offset + plane / 4]! - 128;
			rgb[i++] = clamp(luma + 409 * red);
			rgb[i++] = clamp(luma - 100 * blue - 208 * red);
			rgb[i++] = clamp(luma + 516 * blue);
		}
	}

	if (kitty)
		return encodeFrame(
			rgb,
			{...layout, pixelWidth: columns, pixelHeight: rows},
			index,
		);
	const color = (at: number) => `${rgb[at]};${rgb[at + 1]};${rgb[at + 2]}`;
	const lines: string[] = [];
	for (let row = 0; row < rows; row += 2) {
		let line = '';
		for (let col = 0; col < columns; col++) {
			const at = (row * columns + col) * 3;
			line += `\u001B[38;2;${color(at)};48;2;${color(at + columns * 3)}m▀`;
		}

		lines.push(line + '\u001B[0m');
	}

	return lines.join('\n');
}
