/**
 * Custom TextInput component with cursor control and mask support.
 *
 * Drop-in replacement for `ink-text-input` with an additional `cursorOffset`
 * prop that allows setting the cursor position directly (used by InputBox's
 * internal mouse click-to-cursor handler), and a `mask` prop for password-style
 * inputs that renders each character as the mask character.
 */
import React, {useState, useEffect} from 'react';
import {Text, useInput, type Key} from 'ink';
import chalk from 'chalk';
import {
	getNextOffset,
	getPreviousOffset,
	graphemeLength,
	splitCharacters,
} from '../../utils/text-utils.js';

type Preview = ReadonlyArray<{segment: string; index: number}>;

type TextInputProperties = {
	/** Display characters with their offsets in the original editable string. */
	readonly preview?: Preview;
	/** Current text value (controlled). */
	readonly value: string;
	/** Ranges in the text, in order, e.g. people chosen in the composer. */
	readonly highlights?: ReadonlyArray<{offset: number; length: number}>;
	/** Called when the text value changes. */
	readonly onChange: (value: string, cursor: number) => void;
	/** Called when Enter is pressed. */
	readonly onSubmit?: (value: string) => void;
	/** Text shown when value is empty. */
	readonly placeholder?: string;
	/** Whether this input is focused and accepting input. */
	readonly focus?: boolean;
	/** Whether to show the cursor. */
	readonly showCursor?: boolean;
	/** Mask character for password-style inputs (e.g. '*'). When set, each character is displayed as this character instead of its actual value. */
	readonly mask?: string;
	/** Keys that whoever uses this wants for something else */
	readonly isIgnored?: (input: string, key: Key) => boolean;
	/**
	 * External cursor offset. When set, overrides the internal cursor position.
	 * A new object reference on every call is enough to re-trigger the effect —
	 * no timestamp or counter needed.
	 */
	readonly cursorOffset?: {offset: number};
};

// The characters shown in a preview may span several typed characters.
function adjacentOffset(
	text: string,
	cursor: number,
	forward: boolean,
	preview?: Preview,
) {
	if (!preview)
		return forward
			? getNextOffset(text, cursor)
			: getPreviousOffset(text, cursor);
	return forward
		? (preview.find(({index}) => index > cursor)?.index ?? text.length)
		: (preview.findLast(({index}) => index < cursor)?.index ?? 0);
}

/** What a key deletes: a character, or more together with Ctrl. */
const getDeletedRange = (
	text: string,
	cursor: number,
	{isForward, control}: {isForward: boolean; control: string | undefined},
	preview?: Preview,
): [start: number, end: number] => {
	if (control === 'u') return [0, cursor];
	if (control === 'w') {
		return [text.slice(0, cursor).search(/\S*\s*$/), cursor];
	}

	// Any other key with Ctrl does nothing
	if (control) return [cursor, cursor];
	return isForward
		? [cursor, adjacentOffset(text, cursor, true, preview)]
		: [adjacentOffset(text, cursor, false, preview), cursor];
};

export default function TextInput({
	value: originalValue,
	preview,
	highlights,
	onChange,
	onSubmit,
	placeholder = '',
	focus = true,
	showCursor = true,
	mask,
	isIgnored,
	cursorOffset: externalCursorOffset,
}: TextInputProperties) {
	const [internalCursorOffset, setInternalCursorOffset] = useState(
		originalValue.length,
	);

	// Apply external cursor offset when provided
	useEffect(() => {
		if (externalCursorOffset !== undefined) {
			const clamped = Math.max(
				0,
				Math.min(externalCursorOffset.offset, originalValue.length),
			);
			setInternalCursorOffset(clamped);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [externalCursorOffset]);

	// Keep cursor in bounds when value shrinks
	useEffect(() => {
		setInternalCursorOffset(previous => {
			if (!focus || !showCursor) return previous;
			if (previous > originalValue.length) {
				return originalValue.length;
			}

			return previous;
		});
	}, [originalValue, focus, showCursor]);

	// Regex to detect mouse escape sequences that Ink's input pipeline delivers
	// to useInput with the leading ESC already stripped.
	// SGR format: [<button;col;row[mM]   X11 format: [M + 3 raw bytes
	// The terminal window gaining or losing focus arrives the same way: [I and [O

	const TERMINAL_REPORT_RE = /^\[(<\d+;\d+;\d+[Mm]|M[\s\S]{3}|[IO]$)/;

	useInput(
		(input, key) => {
			if (
				key.upArrow ||
				key.downArrow ||
				(key.ctrl && input === 'c') ||
				key.tab ||
				(key.shift && key.tab)
			) {
				return;
			}

			if (isIgnored?.(input, key)) return;

			if (key.return) {
				onSubmit?.(originalValue);
				return;
			}

			// Discard reports of the terminal that leak through Ink's input pipeline
			if (TERMINAL_REPORT_RE.test(input)) {
				return;
			}

			let nextCursorOffset = internalCursorOffset;
			let nextValue = originalValue;

			if (key.leftArrow) {
				if (showCursor) {
					nextCursorOffset = adjacentOffset(
						originalValue,
						nextCursorOffset,
						false,
						preview,
					);
				}
			} else if (key.rightArrow) {
				if (showCursor) {
					nextCursorOffset = adjacentOffset(
						originalValue,
						nextCursorOffset,
						true,
						preview,
					);
				}
			} else if (key.home || (key.ctrl && input === 'a')) {
				nextCursorOffset = 0;
			} else if (key.end || (key.ctrl && input === 'e')) {
				nextCursorOffset = originalValue.length;
			} else if (key.backspace || key.delete || key.ctrl) {
				const [start, end] = getDeletedRange(
					originalValue,
					nextCursorOffset,
					{
						isForward: key.delete,
						control: key.ctrl ? input : undefined,
					},
					preview,
				);
				nextValue = originalValue.slice(0, start) + originalValue.slice(end);
				nextCursorOffset = start;
			} else {
				// An Enter that comes together with a text is not a request to send it
				const text = input.replace(/\r$/, '').replaceAll('\r', '\n');
				nextValue =
					originalValue.slice(0, internalCursorOffset) +
					text +
					originalValue.slice(internalCursorOffset);
				nextCursorOffset = internalCursorOffset + text.length;
			}

			// Clamp
			if (nextCursorOffset < 0) nextCursorOffset = 0;
			if (nextCursorOffset > nextValue.length)
				nextCursorOffset = nextValue.length;

			setInternalCursorOffset(nextCursorOffset);

			if (nextValue !== originalValue) {
				onChange(nextValue, nextCursorOffset);
			}
		},
		{isActive: focus},
	);

	// ── Rendering ──────────────────────────────────────────────────────────

	const value = originalValue;
	// If a mask character is provided, replace every character for display only.
	// The real value is unchanged and still passed to onChange/onSubmit.
	const displayValue = mask ? mask.repeat(graphemeLength(value)) : value;
	const characters = mask ? undefined : preview;
	let renderedValue =
		characters?.map(({segment}) => segment).join('') ?? displayValue;
	let renderedPlaceholder: string | undefined = placeholder
		? chalk.grey(placeholder)
		: undefined;

	if (showCursor && focus) {
		renderedPlaceholder =
			placeholder.length > 0
				? chalk.inverse(placeholder[0]) + chalk.grey(placeholder.slice(1))
				: chalk.inverse(' ');

		renderedValue = displayValue.length > 0 ? '' : chalk.inverse(' ');

		// A masked value has one mark per character, whatever its length
		const displayOffset = mask
			? graphemeLength(value.slice(0, internalCursorOffset))
			: internalCursorOffset;
		let next = 0;
		const shown = characters ?? splitCharacters(displayValue);
		for (const [position, {segment, index}] of shown.entries()) {
			const end = shown[position + 1]?.index ?? displayValue.length;
			const range = highlights?.[next];
			const isHighlighted =
				!mask &&
				range &&
				index >= range.offset &&
				index < range.offset + range.length;
			if (range && end >= range.offset + range.length) next++;
			const isUnderCursor = index <= displayOffset && displayOffset < end;
			// An inverted line break would not be visible
			renderedValue += isUnderCursor
				? segment === '\n'
					? `${chalk.inverse(' ')}\n`
					: chalk.inverse(segment)
				: isHighlighted
					? chalk.cyan(segment)
					: segment;
		}

		if (displayValue.length > 0 && internalCursorOffset === value.length) {
			renderedValue += chalk.inverse(' ');
		}
	}

	return (
		<Text>
			{placeholder
				? value.length > 0
					? renderedValue
					: renderedPlaceholder
				: renderedValue}
		</Text>
	);
}
