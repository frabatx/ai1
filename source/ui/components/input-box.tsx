import React, {useState, useEffect, useRef, useCallback, useMemo} from 'react';
import {Box, Text, useInput, usePaste, type DOMElement} from 'ink';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import {emoticons, startsWithEmoticon} from '../../utils/emoticons.js';
import {splitCharacters} from '../../utils/text-utils.js';
import {suggestEmoji} from '../../utils/emoji.js';
import {getAppSetting} from '../../utils/app-settings.js';
import {isChatCommand} from '../../chat/chat-commands.js';
import {suggestMentions, type Mention} from '../../chat/mentions.js';
import type {User} from '../../chat/types.js';
import {
	getFilePathSuggestions,
	getCommandSuggestions,
	isCompleteCommand,
} from '../../utils/autocomplete.js';
import {useMouse} from '../context/mouse-context.js';
import {measureAbsoluteLayout} from '../hooks/layout.js';
import {useEscapeLock} from '../hooks/use-escape.js';
import {usePasteEvents} from '../hooks/use-paste-events.js';
import {isOnlyPaths} from '../../utils/path-utils.js';
import {sanitizeText} from '../../utils/safe-content.js';
import {AutocompleteView} from './autocomplete-view.js';
import TextInput from './text-input.js';

/**
 * Convert a click position (line index + column within that line) into a
 * character index in the displayed text.
 *
 * Uses the same wrapping strategy as Ink (`wrap-ansi` with hard wrapping)
 * so cursor placement matches visual line breaks for unicode text.
 */
export function clickToCharOffset(
	text: string | readonly string[],
	lineWidth: number,
	lineIndex: number,
	colInLine: number,
): number {
	const safeWidth = Math.max(1, lineWidth);
	const safeLineIndex = Math.max(0, lineIndex);
	const safeColInLine = Math.max(0, colInLine);
	const chars = typeof text === 'string' ? [...text] : text;
	const wrappedLines = wrapAnsi(chars.join(''), safeWidth, {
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

// Preserve the draft and its UTF-16 offsets. A preview can change back to
// literal text as soon as the user types another character, e.g. <3 → <30.
function previewEmoticons(text: string, mentions?: readonly Mention[]) {
	if (isChatCommand(text) && !/^:(?:reply|react)\s/.test(text))
		return undefined;
	const matches = [...emoticons(text)].filter(
		({offset}) =>
			!mentions?.some(
				tag => offset >= tag.offset && offset < tag.offset + tag.length,
			),
	);
	if (matches.length === 0 || getAppSetting('chat.emoji') === 'names')
		return undefined;

	const characters = [];
	let next = 0;
	let skipUntil = 0;
	for (const character of splitCharacters(text)) {
		const {index} = character;
		if (index < skipUntil) continue;
		const match = matches[next];
		if (match?.offset === index) {
			characters.push({index, segment: match.emoji});
			skipUntil = index + match.length;
			next++;
		} else {
			characters.push(character);
		}
	}

	return characters;
}

type InputBoxProperties = {
	/** Called with Enter: what was written is no longer here */
	readonly onSend: (message: string) => void;
	/** Called with Enter when there is nothing to send */
	readonly onEmptySend?: () => void;
	/** Text already there, such as a draft */
	readonly initialValue?: string;
	/** Called when the user changes the text, not when it is sent */
	readonly onChange?: (value: string, cursor: number, added?: Mention) => void;
	readonly getMentionUsers?: () => readonly User[];
	readonly getMentions?: () => readonly Mention[] | undefined;
	readonly onMenu?: (menu: 'mention' | 'emoji' | undefined) => void;
	/** Called with the key pressed right after it, when there is one */
	readonly onEscape?: (next: string) => void;
	/** Letters with Alt are Escape and a letter pressed too close, as in vim */
	readonly isAltEscape?: boolean;
	readonly onTab?: () => void;
	readonly onChangeQuality?: () => void;
	/** Takes what is in the clipboard, or returns it when it is text */
	readonly onPaste?: () => Promise<string | undefined>;
	/** Takes the files that the terminal writes when they are dropped on it */
	readonly onDrop?: (text: string) => Promise<boolean>;
	/** Something goes with the text, so it can be sent even without one */
	readonly hasAttachment?: boolean;
	/** Called with Ctrl+C when there is nothing to erase */
	readonly onQuit?: () => void;
	/** Takes away the last thing that goes with the text */
	readonly onRemoveAttachment?: () => void;
	readonly isDisabled?: boolean;
	readonly placeholder?: string;
};

const PROMPT_WIDTH = 2;
// Between two Backspace while the key is held down there is much less
const NEW_PRESS_MS = 400;

type AutocompleteState = {
	readonly type: 'command' | 'filePath' | 'mention' | 'emoji' | undefined;
	readonly emojis?: ReturnType<typeof suggestEmoji>;
	readonly people?: ReturnType<typeof suggestMentions>;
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
	onEmptySend,
	initialValue = '',
	onChange,
	getMentionUsers,
	getMentions,
	onMenu,
	onEscape,
	isAltEscape = false,
	onTab,
	onChangeQuality,
	onPaste,
	onDrop,
	hasAttachment = false,
	onRemoveAttachment,
	onQuit,
	isDisabled = false,
	placeholder = 'Message',
}: InputBoxProperties) {
	const [message, setMessage] = useState(initialValue);
	const [autocomplete, setAutocomplete] = useState<AutocompleteState>(
		initialAutocompleteState,
	);
	const menu =
		autocomplete.isActive &&
		(autocomplete.type === 'mention' || autocomplete.type === 'emoji')
			? autocomplete.type
			: undefined;
	useEffect(() => {
		if (!menu) return;
		onMenu?.(menu);
		return () => {
			onMenu?.(undefined);
		};
	}, [menu, onMenu]);

	// Ref for measuring our own layout for mouse click-to-cursor
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
	const boxRef = useRef<DOMElement | null>(null);

	const mentions = getMentions?.();
	const preview = useMemo(
		() => previewEmoticons(message, mentions),
		[message, mentions],
	);
	// A paste may finish after the next keypress.
	const messageRef = useRef(message);
	messageRef.current = message;

	// Cursor offset state driven by mouse clicks
	const [cursorOffset, setCursorOffset] = useState<
		{offset: number} | undefined
	>(undefined);

	// By changing the key, we force the TextInput to re-mount, which resets its internal state (including cursor position after autocomplete selection)
	const [inputKey, setInputKey] = useState(0);

	const changeMessage = (
		value: string,
		cursor = value.length,
		added?: Mention,
	) => {
		setMessage(value);
		onChange?.(value, cursor, added);
	};

	const handleSubmit = (value: string) => {
		if (value.trim() || hasAttachment) {
			// First, so that a text that cannot be sent can come back
			setMessage('');
			onSend(value.trim());
		} else {
			onEmptySend?.();
		}

		setAutocomplete(initialAutocompleteState); // Reset on submit
		setCursorOffset(undefined);
	};

	const handleAutocompleteSelection = (suggestion: string) => {
		switch (autocomplete.type) {
			case 'mention': {
				const choice = autocomplete.people?.[autocomplete.selectedIndex];
				if (!choice) return;
				const {tag, userId} = choice;
				const offset = autocomplete.triggerIndex;
				const after = message.slice(offset + 1 + autocomplete.query.length);
				const before = message.slice(0, offset) + tag;
				const space = after.startsWith(' ') ? '' : ' ';
				const cursor = before.length + 1;
				changeMessage(before + space + after, cursor, {
					userId,
					offset,
					length: tag.length,
				});
				setCursorOffset({offset: cursor});
				break;
			}

			case 'emoji': {
				const choice = autocomplete.emojis?.[autocomplete.selectedIndex];
				if (!choice) return;
				const start = autocomplete.triggerIndex;
				const after = message.slice(start + 1 + autocomplete.query.length);
				const token =
					getAppSetting('chat.emoji') === 'names'
						? `:${choice.name}:`
						: choice.emoji;
				const before = message.slice(0, start) + token;
				changeMessage(before + after, before.length);
				setCursorOffset({offset: before.length});
				break;
			}

			case 'command': {
				const commandName = suggestion.split(' ')[0];
				const newMessage = `:${commandName} `;
				changeMessage(newMessage);
				break;
			}

			case 'filePath': {
				const textBefore = message.slice(0, autocomplete.triggerIndex);
				changeMessage(`${textBefore}#"${suggestion}"`);
				break;
			}

			default: {
				return;
			}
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

	const handleInputChange = (
		value: string,
		cursor = value.length,
		canSuggest = true,
	) => {
		changeMessage(value, cursor);
		const mention =
			canSuggest &&
			(value.length > message.length || autocomplete.type === 'mention') &&
			getMentionUsers &&
			(!isChatCommand(value) || /^:reply\s/.test(value)) &&
			/(?:^|[\s(])@([\p{L}\p{M}\p{N}_.+~-]*)$/u.exec(value.slice(0, cursor));
		if (mention && getMentionUsers) {
			const query = mention[1] ?? '';
			const people = suggestMentions(getMentionUsers(), query);
			setAutocomplete({
				type: 'mention',
				isActive: people.length > 0,
				people,
				suggestions: people.map(({label}) => label),
				query,
				triggerIndex: cursor - query.length - 1,
				selectedIndex: 0,
			});
			return;
		}

		const commandMatch = /^:(\w*)$/.exec(value);
		const commands =
			commandMatch && getCommandSuggestions(commandMatch[1] ?? '');
		// At the beginning a command wins until the prefix no longer matches.
		const match =
			canSuggest &&
			!commands?.length &&
			(value.length > message.length || menu === 'emoji') &&
			/(?:^|[\s(]):([\w+-]{2,})$/.exec(value.slice(0, cursor));
		if (
			match &&
			!startsWithEmoticon(':' + match[1]!) &&
			(match.index === 0 ||
				!isChatCommand(value) ||
				/^:(?:reply|react)\s/.test(value))
		) {
			const query = match[1]!;
			const emojis = suggestEmoji(query);
			if (emojis.length > 0) {
				const namesOnly = getAppSetting('chat.emoji') === 'names';
				setAutocomplete({
					type: 'emoji',
					isActive: true,
					emojis,
					suggestions: emojis.map(({name, emoji}) =>
						namesOnly ? `:${name}:` : `${emoji}  :${name}:`,
					),
					query,
					triggerIndex: cursor - query.length - 1,
					selectedIndex: 0,
				});
				return;
			}
		}

		// Updated regex to match # at the beginning of string or after whitespace
		// modified regex to match files which contains spaces.
		const filePathMatch = /(^(#"|#)([^"#]*)(")?$)|(\s(#"|#)([^#"]*)(")?$)/.exec(
			value,
		);

		if (commandMatch && commands?.length) {
			const query = commandMatch[1] ?? '';
			setAutocomplete({
				type: 'command',
				isActive: true,
				suggestions: commands.map(s => `${s.name} - ${s.description}`),
				query,
				triggerIndex: 0,
				selectedIndex: 0,
			});
		} else if (filePathMatch && typeof filePathMatch.index === 'number') {
			// Handle both cases: #path at start (group 2) or after space (group 4)
			const query = filePathMatch[3] ?? filePathMatch[7] ?? '';
			const triggerIndex = filePathMatch[3] ? 0 : filePathMatch.index + 1;
			setAutocomplete(previous => ({
				...(previous.type === 'filePath' ? previous : initialAutocompleteState),
				type: 'filePath',
				isActive: true,
				query,
				triggerIndex,
				selectedIndex: 0,
			}));
		} else if (autocomplete.type) {
			setAutocomplete(initialAutocompleteState);
		}
	};

	/** @param before - What was there when the text was asked for */
	const insertText = (pasted: string, before = messageRef.current) => {
		const text = sanitizeText(pasted);
		const {current} = messageRef;
		// What was typed while waiting goes after it
		const position = current.startsWith(before)
			? before.length
			: current.length;
		handleInputChange(
			current.slice(0, position) + text + current.slice(position),
			position + text.length,
			false,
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
		if (text && isMountedRef.current) insertText(text, before);
	};

	usePasteEvents(
		() => {
			void pasteFromClipboard();
		},
		{isActive: onPaste !== undefined && !isDisabled},
	);

	const insertDropped = async (text: string) => {
		const before = messageRef.current;
		const isTaken = await onDrop?.(text);
		if (!isTaken && isMountedRef.current) insertText(text, before);
	};

	// Who holds the key to delete a text does not want to lose the photos too
	const erasedAtRef = useRef(0);
	const handleBackspace = () => {
		const isNewPress = Date.now() - erasedAtRef.current > NEW_PRESS_MS;
		erasedAtRef.current = Date.now();
		if (message === '' && isNewPress) onRemoveAttachment?.();
	};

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
				onQuit?.();
			}

			return;
		}

		if (key.ctrl && _input === 'g') {
			onChangeQuality?.();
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

		if (key.backspace) handleBackspace();
		if (
			menu &&
			(key.leftArrow || key.rightArrow || key.home || key.end || key.ctrl)
		) {
			setAutocomplete(initialAutocompleteState);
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
		if (isDisabled || isLocked()) return;
		if (onDrop && isOnlyPaths(pastedText)) void insertDropped(pastedText);
		else insertText(pastedText);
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

				if (clickY < layout.y || clickY >= layout.y + layout.height) {
					return false;
				}

				// Text starts right after the prompt
				const lineWidth = Math.max(1, layout.width - PROMPT_WIDTH);
				const lineIndex = clickY - layout.y;
				const colInLine = Math.max(0, clickX - layout.x - PROMPT_WIDTH);
				const characters = preview ?? splitCharacters(message);
				const cursorPos = clickToCharOffset(
					characters.map(({segment}) => segment),
					lineWidth,
					lineIndex,
					colInLine,
				);
				setAutocomplete(initialAutocompleteState);
				setCursorOffset({
					offset: characters[cursorPos]?.index ?? message.length,
				});
				return true;
			},
			[isDisabled, message, preview],
		),
	);

	return (
		<Box flexDirection="column" flexShrink={0}>
			<Box ref={boxRef}>
				<Box width={PROMPT_WIDTH} flexShrink={0}>
					<Text bold color={isDisabled ? 'gray' : 'magenta'}>
						{'> '}
					</Text>
				</Box>
				<Box flexGrow={1} flexShrink={1} flexBasis={0}>
					<TextInput
						key={inputKey}
						cursorOffset={cursorOffset}
						highlights={mentions}
						preview={preview}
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
			</Box>
			{autocomplete.isActive && (
				<AutocompleteView
					suggestions={autocomplete.suggestions}
					selectedIndex={autocomplete.selectedIndex}
				/>
			)}
		</Box>
	);
}
