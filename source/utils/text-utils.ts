import stringWidth from 'string-width';

const segmenter = new Intl.Segmenter();

/**
 * Returns the width, in terminal cells, of a column that fits all `texts`,
 * capped at `maxWidth`.
 */
export function getColumnWidth(texts: string[], maxWidth: number): number {
	let widest = 1;
	for (const text of texts) {
		widest = Math.max(widest, stringWidth(text));
	}

	return Math.min(widest, Math.max(1, maxWidth));
}

/**
 * Returns the number of grapheme clusters in a string.
 *
 * Unlike `String.prototype.length`, which counts UTF-16 code units, this
 * correctly handles multi-codepoint characters (emoji, Arabic, Hindi,
 * Vietnamese combining marks, etc.).
 */
export function graphemeLength(text: string): number {
	return [...segmenter.segment(text)].length;
}

/**
 * Truncates a string to at most `maxGraphemes` grapheme clusters, appending
 * `suffix` when truncation occurs.
 *
 * Safe for all scripts: Arabic, Devanagari, Vietnamese combining characters,
 * emoji, CJK, and all other Unicode ranges.
 *
 * @param text - The string to truncate.
 * @param maxGraphemes - Maximum number of grapheme clusters to keep.
 * @param suffix - Appended when the string is truncated. Defaults to `'...'`.
 */
export function truncateText(
	text: string,
	maxGraphemes: number,
	suffix = '...',
): string {
	const iter = segmenter.segment(text)[Symbol.iterator]();
	const kept: string[] = [];

	for (let i = 0; i < maxGraphemes; i++) {
		const {value, done} = iter.next();
		if (done) return text; // at or under limit — return original
		kept.push(value.segment);
	}

	// One more peek: if exhausted we're exactly at the limit, no suffix needed
	if (iter.next().done) return text;

	return kept.join('') + suffix;
}

/** Where the character before `offset` starts, counting emoji as one. */
export function getPreviousOffset(text: string, offset: number): number {
	return segmenter.segment(text).containing(offset - 1)?.index ?? 0;
}

/** Where the character after the one at `offset` starts. */
export function getNextOffset(text: string, offset: number): number {
	const current = segmenter.segment(text).containing(offset);
	return current ? current.index + current.segment.length : text.length;
}

/** Splits a text into characters as people see them, with their position. */
export function splitCharacters(
	text: string,
): Array<{segment: string; index: number}> {
	return [...segmenter.segment(text)];
}

/** `820 KB`, `3.4 MB`: how big a file is, as the Finder says it */
export function formatSize(bytes: number): string {
	const units = ['bytes', 'KB', 'MB', 'GB'];
	const power = Math.min(
		units.length - 1,
		Math.floor(Math.log10(Math.max(1, bytes)) / 3),
	);
	const value = bytes / 1000 ** power;
	const digits = power > 1 && value < 100 ? 1 : 0;
	return `${value.toFixed(digits)} ${units[power]!}`;
}
