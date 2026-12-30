const BARS = '▁▂▃▄▅▆▇█';

/**
 * Draws how loud a voice message is from the beginning to the end, one
 * character for each part of it.
 *
 * @param samples - What Instagram sends, about ten for each second
 */
export function getWaveBars(
	samples: readonly number[] | undefined,
	width: number,
): string {
	const peaks = Array.from({length: width}, (_, index) => {
		if (!samples) return 0;
		const start = Math.floor((index * samples.length) / width);
		const end = Math.floor(((index + 1) * samples.length) / width);
		return Math.max(0, ...samples.slice(start, Math.max(start + 1, end)));
	});
	const loudest = Math.max(...peaks);
	// Without its shape it still shows how much was heard
	if (!(loudest > 0)) return '▂'.repeat(width);
	return peaks
		.map(peak => BARS[Math.round((peak / loudest) * (BARS.length - 1))])
		.join('');
}
