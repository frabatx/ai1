import {useEffect, useMemo, useRef, useState, type RefObject} from 'react';
import type {DOMElement, Key} from 'ink';
import type {Message} from '../../chat/types.js';
import {
	getCopyText,
	getLines,
	getRange,
	type Selection,
} from '../../chat/selection.js';
import {getSelectionStep} from '../../utils/key-hints.js';
import type {ScrollViewRef} from '../components/scroll-view.js';

type Options = {
	readonly messages: readonly Message[];
	readonly reels: boolean;
	readonly select: (id: string) => void;
	readonly scroll: RefObject<ScrollViewRef | undefined>;
	readonly loadOlder: () => void;
	readonly writeClipboard: (text: string) => Promise<void>;
	readonly showMessage: (text: string) => void;
	readonly showError: (text: string) => void;
	readonly getVisit: () => number;
};

export function useVisualSelection({
	messages,
	reels,
	select,
	scroll,
	loadOlder,
	writeClipboard,
	showMessage,
	showError,
	getVisit,
}: Options) {
	const [selection, setSelection] = useState<Selection>();
	const current = useRef(selection);
	const copying = useRef(false);
	const cursor = useRef<DOMElement>(null);
	const change = (next?: Selection) => {
		current.current = next;
		setSelection(next);
	};

	const active = Boolean(selection);
	const lines = useMemo(
		() => (active ? getLines(messages, reels) : []),
		[active, messages, reels],
	);
	const range = selection && getRange(lines, selection);
	const lost = active && !range;
	useEffect(() => {
		if (lost) {
			change();
			showError('Selection no longer available');
		}
	}, [lost, showError]);

	useEffect(() => {
		if (selection && cursor.current)
			scroll.current?.scrollToElement(cursor.current);
	}, [selection, scroll]);

	const copy = async (text: string) => {
		if (copying.current) return;
		if (!text) {
			showError('No text to copy');
			return;
		}

		const visit = getVisit();
		const before = current.current;
		copying.current = true;
		try {
			await writeClipboard(text);
			if (visit !== getVisit()) return;
			if (current.current !== before) return;
			change();
			const count = text.split('\n').length;
			showMessage(`Copied ${count} ${count === 1 ? 'line' : 'lines'}`);
		} catch {
			if (visit === getVisit()) showError('Could not copy to the clipboard');
		} finally {
			copying.current = false;
		}
	};

	const handleKey = (
		input: string,
		key: Partial<Key>,
		isEscape: boolean,
		selected?: Message,
	) => {
		const previous = current.current;
		if (!previous) {
			if (isEscape || !selected || (input !== 'v' && input !== 'y'))
				return false;
			const text = getCopyText(selected, reels);
			if (!text) showError('No text to copy');
			else if (input === 'y') void copy(text);
			else {
				const point = {id: selected.id, line: 0};
				change({anchor: point, cursor: point});
			}

			return true;
		}

		if (isEscape || input === 'v') {
			change();
			return true;
		}

		// v, movement and y can all arrive before the next render.
		const rows = active ? lines : getLines(messages, reels);
		const result = previous === selection ? range : getRange(rows, previous);
		if (!result) return true;
		const step = getSelectionStep(input, key, rows.length);
		if (step !== undefined) {
			const index = Math.max(0, Math.min(rows.length - 1, result.end + step));
			const {id, line} = rows[index]!;
			change({anchor: previous.anchor, cursor: {id, line}});
			select(id);
			if (index === 0) loadOlder();
		} else if (input === 'o') {
			change({anchor: previous.cursor, cursor: previous.anchor});
			select(previous.anchor.id);
		} else if (input === 'y') {
			void copy(result.selected.map(row => row.value).join('\n'));
		}

		return true;
	};

	return {
		range,
		cursor,
		handleKey,
		cancel() {
			change();
		},
	};
}
