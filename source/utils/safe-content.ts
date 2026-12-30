import {stripVTControlCharacters} from 'node:util';

// Control characters except the newline, and the ones that reorder the text
// around them: a message must not be able to draw outside its own row
const UNSAFE_CHARACTERS =
	// eslint-disable-next-line no-control-regex
	/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** Makes text written by someone else safe to print in a terminal. */
export function sanitizeText(text: string): string {
	return stripVTControlCharacters(text.replaceAll('\t', ' ')).replaceAll(
		UNSAFE_CHARACTERS,
		'',
	);
}

/** Like `sanitizeText`, for every string inside plain objects and arrays. */
export function sanitizeDeep<T>(value: T): T {
	if (typeof value === 'string') return sanitizeText(value) as T;
	if (Array.isArray(value)) {
		return value.map(item => sanitizeDeep<unknown>(item)) as T;
	}

	if (
		value !== null &&
		typeof value === 'object' &&
		Object.getPrototypeOf(value) === Object.prototype
	) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				sanitizeDeep<unknown>(item),
			]),
		) as T;
	}

	return value;
}
