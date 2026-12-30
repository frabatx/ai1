/** Those of the app itself: a little of each service */
export const appColors = [
	'#fa7e1e',
	'#d62976',
	'#962fbf',
	'#2aabee',
	'#25d366',
];

const parse = (color: string): number[] =>
	[1, 3, 5].map(start => Number.parseInt(color.slice(start, start + 2), 16));

/**
 * The colour at a point of a line where some of them fade into each other.
 *
 * @param colors - such as `#d62976`
 * @param place - from 0, the first one, to 1, the last one
 */
export function mixColors(colors: readonly string[], place: number): string {
	const position = Math.min(1, Math.max(0, place)) * (colors.length - 1);
	const index = Math.min(Math.floor(position), Math.max(0, colors.length - 2));
	const start = parse(colors[index]!);
	const end = parse(colors[index + 1] ?? colors[index]!);
	const mixed = start.map((value, channel) =>
		Math.round(value + (end[channel]! - value) * (position - index)),
	);
	return `#${mixed.map(value => value.toString(16).padStart(2, '0')).join('')}`;
}
