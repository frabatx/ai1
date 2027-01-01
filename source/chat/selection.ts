import type {Message} from './types.js';
import {isHiddenReel} from './viewable.js';

/** Only the body the sender wrote. Never include a quote, a media reference
 * or text from a post that the chat may be hiding or truncating. */
export function getCopyText(
	message: Message,
	reels: boolean,
): string | undefined {
	switch (message.itemType) {
		case 'text': {
			return message.text;
		}

		case 'link': {
			const {text, url} = message.link;
			if (!text) return url;
			return text.includes(url) ? text : `${text} (${url})`;
		}

		case 'file':
		case 'media': {
			return message.caption;
		}

		case 'share': {
			return isHiddenReel(message, {reels}) ? undefined : message.text;
		}

		default: {
			return undefined;
		}
	}
}

export type Line = {readonly id: string; readonly line: number};
export type Selection = {readonly anchor: Line; readonly cursor: Line};
export type Highlight = {first: number; last: number; cursor?: number};

export function getLines(messages: readonly Message[], reels: boolean) {
	return messages.flatMap(message => {
		const text = getCopyText(message, reels);
		return text
			? text.split('\n').map((value, line) => ({id: message.id, line, value}))
			: [];
	});
}

/** Positions stay on the same message when another page arrives above it. */
export function getRange(
	lines: ReturnType<typeof getLines>,
	{anchor, cursor}: Selection,
) {
	const indexOf = (point: Line) =>
		lines.findIndex(({id, line}) => id === point.id && line === point.line);
	const start = indexOf(anchor);
	const end = indexOf(cursor);
	if (start === -1 || end === -1) return undefined;
	const selected = lines.slice(Math.min(start, end), Math.max(start, end) + 1);
	const highlights = new Map<string, Highlight>();
	for (const {id, line} of selected) {
		const first = highlights.get(id)?.first ?? line;
		highlights.set(id, {
			first,
			last: line,
			cursor: id === cursor.id ? cursor.line : undefined,
		});
	}

	return {end, highlights, selected};
}
