import React, {useState, useEffect, useRef, useCallback} from 'react';
import {Box, Text, useInput, usePaste, type DOMElement, useApp} from 'ink';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import {
	getFilePathSuggestions,
	getCommandSuggestions,
	isCompleteCommand,
} from '../../utils/autocomplete.js';
import {useMouse} from '../context/mouse-context.js';
import {measureAbsoluteLayout} from '../hooks/layout.js';
import {useEscapeLock} from '../hooks/use-escape.js';
import {usePasteEvents} from '../hooks/use-paste-events.js';
import {sanitizeText} from '../../utils/safe-content.js';
import {AutocompleteView} from './autocomplete-view.js';
import TextInput from './text-input.js';

/**
 * Convert a click position (line index + column within that line) into a
 * character (code-point) index in `text`.
 *
 * Uses the same wrapping strategy as Ink (`wrap-ansi` with hard wrapping)
 * so cursor placement matches visual line breaks for unicode text.
 */
export function clickToCharOffset(
	text: string,
	lineWidth: number,
	lineIndex: number,
	colInLine: number,
): number {
	const safeWidth = Math.max(1, lineWidth);
	const safeLineIndex = Math.max(0, lineIndex);
	const safeColInLine = Math.max(0, colInLine);
	const chars = [...text];
	const wrappedLines = wrapAnsi(text, safeWidth, {
		trim: false,
		hard: true,
	}).split('\n');

	if (safeLineIndex >= wrappedLines.length) {
		return chars.length;
	}

	let currentLine = 0;
	let currentCol = 0;

	for (const [index, char] of chars.entries()) {
		if (char === '\n') {
			if (currentLine === safeLineIndex) {
				return index;
			}

			currentLine++;
			currentCol = 0;
			continue;
		}

		const width = stringWidth(char);

		// Hard-wrap moves wide characters to the next line if they do not fit.
		if (width > 0 && currentCol > 0 && currentCol + width > safeWidth) {
			if (currentLine === safeLineIndex) {
				return index;
			}

			currentLine++;
			currentCol = 0;
		}

		if (
			currentLine === safeLineIndex &&
			width > 0 &&
			safeColInLine < currentCol + width
		) {
			return index;
		}

		currentCol += width;

		if (currentCol >= safeWidth) {
			if (currentLine === safeLineIndex) {
				return index + 1;
			}

			currentLine++;
			currentCol = 0;
		}
	}

	return chars.length;
}

type InputBoxProperties = {
	readonly onSend: (message: string) => void;
	/** Text already there, such as a draft */
	readonly initialValue?: string;
	readonly onChange?: (value: string) => void;
	/** Called with the key pressed right after it, when there is one */
	readonly onEscape?: (next: string) => void;
	/** Letters with Alt are Escape and a letter pressed too close, as in vim */
	readonly isAltEscape?: boolean;
	readonly onTab?: () => void;
	/** Takes what is in the clipboard, or returns it when it is text */
	readonly onPaste?: () => Promise<string | undefined>;
	/** Something goes with the text, so it can be sent even without one */
	readonly hasAttachment?: boolean;
	readonly isDisabled?: boolean;
	/** One row without the frame */
	readonly isCompact?: boolean;
	readonly placeholder?: string;
};

// Cells around the text, needed to know where a click falls
const FRAME = {left: 2, right: 2, top: 1};
const NO_FRAME = {left: 0, right: 0, top: 0};
const PROMPT_WIDTH = 2;

type AutocompleteState = {
	readonly type: 'command' | 'filePath' | undefined;
	readonly isActive: boolean;
	readonly suggestions: readonly string[];
	readonly selectedIndex: number;
	readonly triggerIndex: number; // Position where the trigger starts
	readonly query: string;
};

const initialAutocompleteState: AutocompleteState = {
	type: undefined,
	isActive: false,
	suggestions: [],
	selectedIndex: 0,
	triggerIndex: -1,
	query: '',
};

export default function InputBox({
	onSend,
	initialValue = '',
	onChange,
	onEscape,
	isAltEscape = false,
	onTab,
	onPaste,
	hasAttachment = false,
	isDisabled = false,
	isCompact = false,
	placeholder = 'Message, : for commands, # for files',
}: InputBoxProperties) {
	const {exit} = useApp();
	const [message, setMessage] = useState(initialValue);
	const [autocomplete, setAutocomplete] = useState<AutocompleteState>(
		initialAutocompleteState,
	);

	// Ref for measuring our own layout for mouse click-to-cursor
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
	const boxRef = useRef<DOMElement | null>(null);

	// Keep a ref to the current message so the memoized mouse handler always
	// sees the latest value without being recreated on every keystroke.
	const messageRef = useRef(message);
	messageRef.current = message;

	// Cursor offset state driven by mouse clicks
	const [cursorOffset, setCursorOffset] = useState<
		{offset: number} | undefined
	>(undefined);

	// By changing the key, we force the TextInput to re-mount, which resets its internal state (including cursor position after autocomplete selection)
	const [inputKey, setInputKey] = useState(0);

	const changeMessage = (value: string) => {
		setMessage(value);
		onChange?.(value);
	};

	const handleSubmit = (value: string) => {
		if (value.trim() || hasAttachment) {
			// First, so that a text that cannot be sent can come back
			changeMessage('');
			onSend(value.trim());
		}

		setAutocomplete(initialAutocompleteState); // Reset on submit
	};

	const handleAutocompleteSelection = (suggestion: string) => {
		if (autocomplete.type === 'command') {
			const commandName = suggestion.split(' ')[0];
			const newMessage = `:${commandName} `;
			changeMessage(newMessage);
		} else if (autocomplete.type === 'filePath') {
			const textBefore = message.slice(0, autocomplete.triggerIndex);
			// If triggerIndex is 0, we're at the start of the message
			// added auto append of quots.
			const newMessage =
				autocomplete.triggerIndex === 0
					? `#"${suggestion}"`
					: `${textBefore}#"${suggestion}"`;
			changeMessage(newMessage);
		}

		setAutocomplete(initialAutocompleteState);
		// Force re-mount of TextInput to ensure cursor is at the end
		setInputKey(previous => previous + 1);
	};

	// Effect to fetch suggestions for file paths (async)
	useEffect(() => {
		if (!autocomplete.isActive || autocomplete.type !== 'filePath') {
			return;
		}

		let isCancelled = false;

		const fetchSuggestions = async () => {
			const newSuggestions = await getFilePathSuggestions(autocomplete.query);
			if (!isCancelled) {
				setAutocomplete(previous => ({
					...previous,
					suggestions: newSuggestions,
					selectedIndex: 0,
				}));
			}
		};

		void fetchSuggestions();

		// Cleanup function to cancel stale requests
		return () => {
			isCancelled = true;
		};
	}, [autocomplete.isActive, autocomplete.type, autocomplete.query]);

	const handleInputChange = (value: string) => {
		changeMessage(value);

		const commandMatch = /^:(\w*)$/.exec(value);
		// Updated regex to match # at the beginning of string or after whitespace
		// modified regex to match files which contains spaces.
		const filePathMatch = /(^(#"|#)([^"#]*)(")?$)|(\s(#"|#)([^#"]*)(")?$)/.exec(
			value,
		);

		if (commandMatch) {
			const query = commandMatch[1] ?? '';
			// This is sync, so no need for useEffect
			const commandSuggestions = getCommandSuggestions(query);
			setAutocomplete({
				type: 'command',
				isActive: true,
				suggestions: commandSuggestions.map(
					s => `${s.name} - ${s.description}`,
				),
				query,
				triggerIndex: 0,
				selectedIndex: 0,
			});
		} else if (filePathMatch && typeof filePathMatch.index === 'number') {
			// Handle both cases: #path at start (group 2) or after space (group 4)
			const query = filePathMatch[3] ?? filePathMatch[7] ?? '';
			const triggerIndex = filePathMatch[3] ? 0 : filePathMatch.index + 1;
			setAutocomplete(previous => ({
				...previous, // Preserve existing suggestions while typing
				type: 'filePath',
				isActive: true,
				query,
				triggerIndex,
				selectedIndex: 0,
			}));
		} else if (autocomplete.isActive) {
			setAutocomplete(initialAutocompleteState);
		}
	};

	/** @param before - What was there when the text was asked for */
	const insertText = (text: string, before = messageRef.current) => {
		const {current} = messageRef;
		// What was typed while waiting goes after it
		const position = current.startsWith(before)
			? before.length
			: current.length;
		handleInputChange(
			current.slice(0, position) + text + current.slice(position),
		);
		// Move the cursor to the end
		setCursorOffset({offset: current.length + text.length});
	};

	const isPastingRef = useRef(false);
	const isMountedRef = useRef(true);
	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	const pasteFromClipboard = async () => {
		if (!onPaste || isPastingRef.current) return;
		isPastingRef.current = true;
		const before = messageRef.current;
		const text = await onPaste();
		isPastingRef.current = false;
		// The chat may have been left meanwhile
		if (text && isMountedRef.current) insertText(sanitizeText(text), before);
	};

	usePasteEvents(
		() => {
			void pasteFromClipboard();
		},
		{isActive: onPaste !== undefined && !isDisabled},
	);

	const {isLocked, lock} = useEscapeLock();

	// This single useInput hook handles all key presses, creating a clear priority
	useInput((_input, key) => {
		if (isDisabled || isLocked()) {
			return;
		}

		// Escape and another key pressed too close look like that key with Alt
		const isAlt =
			key.meta && !key.escape && (key.return || key.tab || _input !== '');
		if (key.escape || key.meta) lock();

		// Ctrl+C: clear the input if it has text, otherwise exit the app
		if (key.ctrl && _input === 'c') {
			if (message.length > 0) {
				changeMessage('');
				setAutocomplete(initialAutocompleteState);
				setInputKey(previous => previous + 1);
			} else {
				exit();
			}

			return;
		}

		if (key.ctrl && _input === 'v') {
			void pasteFromClipboard();
			return;
		}

		if (isAlt) {
			// Nobody who presses Escape wants to send
			if (!isAltEscape) return;
			if (autocomplete.isActive) setAutocomplete(initialAutocompleteState);
			else onEscape?.(key.return || key.tab ? '' : _input);
			return;
		}

		// Sent now, it would leave without what is being pasted
		if (key.return && isPastingRef.current) return;

		// Priority 1: Autocomplete handling
		if (autocomplete.isActive && autocomplete.suggestions.length > 0) {
			if (key.upArrow) {
				setAutocomplete(previous => ({
					...previous,
					selectedIndex:
						(previous.selectedIndex - 1 + previous.suggestions.length) %
						previous.suggestions.length,
				}));
				return; // Consume event
			}

			if (key.downArrow) {
				setAutocomplete(previous => ({
					...previous,
					selectedIndex:
						(previous.selectedIndex + 1) % previous.suggestions.length,
				}));
				return; // Consume event
			}

			if (key.escape) {
				setAutocomplete(initialAutocompleteState);
				return; // Consume event
			}

			const isReady =
				key.return &&
				autocomplete.type === 'command' &&
				isCompleteCommand(message.slice(1));

			if (key.tab || (key.return && !isReady)) {
				const selectedSuggestion =
					autocomplete.suggestions[autocomplete.selectedIndex];
				if (selectedSuggestion) {
					handleAutocompleteSelection(selectedSuggestion);
				}

				return; // Consume event, preventing submission
			}
		}

		// Priority 2: Default submission on Enter

		if (key.return) {
			handleSubmit(message);
		} else if (key.escape) {
			onEscape?.('');
		} else if (key.tab) {
			onTab?.();
		}
	});

	// Handle paste events via Ink v7's usePaste hook.
	// Bracketed paste mode is enabled automatically — pasted text arrives as a
	// single string instead of firing individual useInput keypress events.
	usePaste(pastedText => {
		if (!isDisabled && !isLocked()) insertText(pastedText);
	});

	useMouse(
		useCallback(
			event => {
				if (isDisabled) return false;
				if (event.name !== 'left-press') return false;

				const node = boxRef.current;
				if (!node) return false;

				const clickX = event.col - 1;
				const clickY = event.row - 1;
				const layout = measureAbsoluteLayout(node);

				const frame = isCompact ? NO_FRAME : FRAME;
				const inputTextY = layout.y + frame.top;
				if (
					clickY < inputTextY ||
					clickY >= layout.y + layout.height - frame.top
				) {
					return false;
				}

				// Text starts right after the prompt
				const inputTextX = layout.x + frame.left + PROMPT_WIDTH;
				const lineWidth = Math.max(
					1,
					layout.width - frame.left - frame.right - PROMPT_WIDTH,
				);
				const lineIndex = clickY - inputTextY;
				const colInLine = Math.max(0, clickX - inputTextX);
				const cursorPos = clickToCharOffset(
					messageRef.current,
					lineWidth,
					lineIndex,
					colInLine,
				);
				// From characters to a position in the string
				const before = [...messageRef.current].slice(0, cursorPos).join('');
				setCursorOffset({offset: before.length});
				return true;
			},
			[isDisabled, isCompact],
		),
	);

	const modeTag = autocomplete.isActive
		? autocomplete.type === 'command'
			? ' CMD '
			: ' FILE '
		: undefined;

	return (
		<Box flexDirection="column" flexShrink={0}>
			<Box
				ref={boxRef}
				alignItems={isCompact ? undefined : 'center'}
				borderStyle={isCompact ? undefined : 'round'}
				borderColor={isDisabled ? 'gray' : 'magenta'}
				paddingX={isCompact ? 0 : 1}
			>
				<Box width={PROMPT_WIDTH} flexShrink={0}>
					<Text bold color={isDisabled ? 'gray' : 'magenta'}>
						{isCompact ? '> ' : isDisabled ? '⊘ ' : '❯ '}
					</Text>
				</Box>
				<Box flexGrow={1} flexShrink={1} flexBasis={0}>
					<TextInput
						key={inputKey}
						cursorOffset={cursorOffset}
						focus={!isDisabled}
						showCursor={!isDisabled}
						value={message}
						placeholder={placeholder}
						isIgnored={(input, key) =>
							isLocked() || (isAltEscape && key.meta && input !== '')
						}
						onChange={handleInputChange}
						// OnSubmit is now handled by the master useInput hook
						onSubmit={() => {}}
					/>
				</Box>
				{!isCompact && modeTag && (
					<Text bold backgroundColor="magenta" color="white">
						{modeTag}
					</Text>
				)}
			</Box>
			{autocomplete.isActive && (
				<AutocompleteView
					isCompact={isCompact}
					suggestions={autocomplete.suggestions}
					selectedIndex={autocomplete.selectedIndex}
				/>
			)}
		</Box>
	);
}
