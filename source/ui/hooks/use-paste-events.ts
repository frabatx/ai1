import process from 'node:process';
import {useEffect, useRef} from 'react';
import {useStdin, useStdout} from 'ink';

const enablePasteEvents = '\u001B[?5522h';
const disablePasteEvents = '\u001B[?5522l';
// How long to wait for the rest: the beginning may also be a key on its own.
// Ink waits as much for the other sequences that start with an escape
const KEY_TIME_MS = 20;
const REPORT_TIME_MS = 250;
const ESCAPE = '\u001B';
// The same key, in a form that Ink does not hold back once more
const ESCAPE_KEY = '\u001B[27u';
const REPORT_START = '\u001B]5522;';
// eslint-disable-next-line no-control-regex
const report = /\u001B]5522;([^\u0007\u001B]*)(?:\u0007|\u001B\\)/g;

const TEXT_START = '\u001B[200~';
const TEXT_END = '\u001B[201~';

/** Follows what is read, to know if it is in the middle of a pasted text. */
function makeTextWatcher() {
	let isInText = false;
	let last = '';
	return {
		isInText: () => isInText,
		read(chunk: string) {
			const text = last + chunk;
			const start = text.lastIndexOf(TEXT_START);
			const end = text.lastIndexOf(TEXT_END);
			if (start !== end) isInText = start > end;
			// Enough to recognise one cut in two, not to find it twice
			last = text.slice(1 - TEXT_START.length);
		},
	};
}

/** Where a report starts whose end has not arrived yet */
function findUnfinishedReport(text: string): number {
	const start = text.lastIndexOf(REPORT_START);
	if (start !== -1) return start;
	for (let length = REPORT_START.length - 1; length > 1; length--) {
		if (text.endsWith(REPORT_START.slice(0, length))) {
			return text.length - length;
		}
	}

	// Escape may also have been pressed more than once
	let end = text.length;
	while (text[end - 1] === ESCAPE) end--;
	return end;
}

/**
 * Takes the paste reports out of what comes from the terminal.
 *
 * @returns the rest, the beginning of a report still to be completed, and
 * whether the user has pasted
 */
export function takePasteReports(input: string): {
	rest: string;
	pending: string;
	hasPasted: boolean;
} {
	let hasPasted = false;
	const rest = input.replaceAll(report, (_, body: string) => {
		hasPasted ||= body.includes('status=DONE');
		return '';
	});
	const start = findUnfinishedReport(rest);
	return {rest: rest.slice(0, start), pending: rest.slice(start), hasPasted};
}

/**
 * With only a picture in the clipboard, a terminal has no text to paste and
 * stays silent. The ones that know the clipboard protocol of Kitty, such as
 * Ghostty, can tell instead that the user has pasted, whatever it is.
 *
 * Only for programs on this same computer, since they have to read the
 * clipboard themselves.
 */
export function usePasteEvents(
	onPaste: () => void,
	{isActive}: {isActive: boolean},
): void {
	const {stdin} = useStdin();
	const {stdout} = useStdout();
	const onPasteRef = useRef(onPaste);
	onPasteRef.current = onPaste;

	useEffect(() => {
		if (!isActive || process.platform !== 'darwin' || !stdout.isTTY) return;
		if (process.env['SSH_CONNECTION']) return;

		// Ink would write these reports in the message as if they were typed
		const read = stdin.read.bind(stdin);
		let pending = '';
		let released = '';
		const text = makeTextWatcher();
		let timer: NodeJS.Timeout | undefined;
		const stopWaiting = () => {
			// A report cut by the terminal is no text, anything else was typed
			if (!pending.startsWith(REPORT_START)) {
				const isKey =
					!text.isInText() &&
					[...pending].every(character => character === ESCAPE);
				released = isKey ? pending.replaceAll(ESCAPE, ESCAPE_KEY) : pending;
				text.read(pending);
			}

			pending = '';
			if (released) stdin.emit('readable');
		};

		const readWithoutReports = (size?: number): unknown => {
			if (released) {
				const typed = released;
				released = '';
				return typed;
			}

			const chunk = read(size) as unknown;
			if (typeof chunk !== 'string') return chunk;

			const taken = takePasteReports(pending + chunk);
			// What is typed meanwhile must not make the wait longer
			const isSameReport =
				pending.startsWith(REPORT_START) && taken.pending.startsWith(pending);
			pending = taken.pending;
			if (!isSameReport) {
				clearTimeout(timer);
				if (pending) {
					timer = setTimeout(
						stopWaiting,
						pending.startsWith(REPORT_START) ? REPORT_TIME_MS : KEY_TIME_MS,
					);
				}
			}

			text.read(taken.rest);
			if (taken.hasPasted) onPasteRef.current();
			return taken.rest;
		};

		Object.assign(stdin, {read: readWithoutReports});

		// Left on, the shell would show these reports as text
		const disable = () => {
			stdout.write(disablePasteEvents);
		};

		process.once('exit', disable);
		stdout.write(enablePasteEvents);

		return () => {
			clearTimeout(timer);
			Object.assign(stdin, {read});
			process.off('exit', disable);
			disable();
		};
	}, [stdin, stdout, isActive]);
}
