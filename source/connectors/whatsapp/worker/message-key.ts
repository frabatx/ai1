import zod from 'zod';
import type {FilePart} from './message-parser.js';
import type {Maybe} from './maybe.js';

/** What tells a message from the others of its chat */
export type MessageKey = {
	readonly id?: Maybe<string>;
	readonly fromMe?: Maybe<boolean>;
};

/** Before the id of a message, that can have anything in it */
const THEIRS = '/';
const MINE = '|';

/**
 * A message in its chat. Who writes chooses the id, and can take the one of
 * something that was sent to them: so it also says who of the two wrote it.
 */
export const toName = ({id, fromMe}: MessageKey): string =>
	`${fromMe ? MINE : THEIRS}${id ?? ''}`;

/** @returns what comes before the name of a message, and the name */
export function splitName(text: string): [string, string] {
	const start = text.search(/[/|]/);
	return start === -1 ? [text, ''] : [text.slice(0, start), text.slice(start)];
}

/** A normal download must stop if it turns out to be for one view only. */
type Part = FilePart | 'once';

/** To find something in memory: only this process has to understand it. */
export const makeRef = (chatId: string, key: MessageKey, part: Part): string =>
	JSON.stringify([chatId, toName(key), part]);

export function readRef(ref: string): [string, string, Part] | undefined {
	const {data} = zod
		.tuple([zod.string(), zod.string(), zod.enum(['file', 'still', 'once'])])
		.safeParse(JSON.parse(ref));
	return data;
}
