import React, {useMemo, useState} from 'react';
import {Box, Text, useInput, useWindowSize} from 'ink';
import wrapAnsi from 'wrap-ansi';
import {chatCommands} from '../../chat/chat-commands.js';
import {getSelectionStep, type KeyHint} from '../../utils/key-hints.js';
import FullScreen from './full-screen.js';
import KeyHelp from './key-help.js';

type Section = readonly [title: string, shortcuts: readonly KeyHint[]];

function sections(vim: boolean): Section[] {
	return [
		[
			'Chat list',
			[
				[
					'Ctrl+Y',
					'Incoming call options. Use a for audio, v for video, d to decline',
				],
				['h', 'Show this guide. Use :help while writing'],
				['List symbols', '> selected   * unread   m muted'],
				['j / k, ↓ / ↑', 'Move down or up. Click a chat to open it'],
				['PgUp / PgDn', 'Move one page at a time'],
				['Enter', 'Open the selected chat or search result'],
				['1 – 9', 'Choose a service or folder by number'],
				['Tab / Shift+Tab', 'Next or previous folder'],
				['/ or @', 'Search chats or people. Use ↑ ↓, Enter or Esc'],
				['u', 'Mark read or unread. Reading can send a receipt'],
				['r', 'Reconnect and refresh the list'],
				['s', 'Open settings. /settings works too'],
				['q / Ctrl+C', 'Quit. Repeat to confirm if still sending'],
			],
		],
		[
			'Writing',
			[
				['Enter', 'Send, or recover a waiting message on an empty line'],
				['Tab', 'Move to messages when no attachments are waiting'],
				[
					':videocall',
					'c call, o open chat, b browser preview, m mute, Esc close',
				],
				[':help', 'Show this guide. A plain h stays in your text'],
				[
					'Esc',
					vim
						? 'Cancel suggestions, attachments or reply, then go to messages'
						: 'Cancel suggestions, attachments or reply, then go to the list',
				],
				['@name', 'Mention someone in this chat'],
				['<3  :)  ;)', 'Preview and send a heart, smile or wink'],
				[':smi', 'Find emoji. A full name like :smile: works too'],
				['↑ / ↓', 'Move through suggestions'],
				['Tab / Enter', 'Insert a suggestion. Enter runs a complete command'],
				['← / →', 'Move by one character, or click in the draft'],
				['Home / Ctrl+A', 'Start of text'],
				['End / Ctrl+E', 'End of text'],
				['Backspace / Del', 'Remove the previous or next character'],
				['Ctrl+W / Ctrl+U', 'Erase a word or everything before the cursor'],
				['Ctrl+C', 'Clear the draft text, or quit if empty'],
				['PgUp / PgDn', 'Scroll the conversation'],
			],
		],
		[
			'Messages',
			[
				['j / k, ↓ / ↑', 'Choose a message, or click it'],
				['g / G', 'First or last message. Home and End work too'],
				['Enter', 'Open, play, or choose for a command'],
				['r', 'Reply'],
				['a', 'React. Choose with h/l or ←/→, then Enter. Esc cancels'],
				['d', 'Save the selected photo, sticker, video or file'],
				[':', 'Start a command for this message'],
				['v / y', 'Select lines or copy this entire message'],
				['i / Tab', 'Resume writing'],
				['Esc', vim ? 'Return to the chat list' : 'Resume writing'],
				['PgUp / PgDn', 'Scroll the conversation'],
				['h', 'Show help without losing your selection'],
			],
		],
		[
			'Visual selection',
			[
				['j / k, ↓ / ↑', 'Extend or shrink by one line, across messages'],
				['o', 'Move the other end of the selection'],
				['g / G', 'First or last loaded line. Home and End work too'],
				['y', 'Copy selected text in reading order'],
				['Esc / v', 'Cancel the selection'],
			],
		],
		[
			'Commands',
			[
				...Object.entries(chatCommands).map(
					([name, {description}]): KeyHint => {
						const [summary, usage] = description.split('. Usage: ');
						return [
							`:${name}`,
							`${summary}${usage?.includes(' ') ? ` · ${usage.split(/[,.] /)[0]}` : ''}`,
						];
					},
				),
				['::', 'Start a message with a literal colon'],
			],
		],
		[
			'Attachments',
			[
				['Ctrl+V', 'Paste text or attach media. You can also drop files'],
				['#path', 'Attach a local photo or video by path'],
				['Ctrl+G', 'Switch between standard and full resolution'],
				['Tab', 'Change how long attached media stays visible'],
				['Backspace', 'Remove the last attachment if the text is empty'],
				['Esc', 'Remove all attachments'],
			],
		],
		[
			'Voice playback',
			[
				['Ctrl+P', 'Pause or resume, even while writing'],
				['Ctrl+S', 'Change playback speed'],
				['Ctrl+B / Ctrl+F', 'Skip back or forward 5 seconds'],
				['Ctrl+X', 'Close the player'],
			],
		],
		[
			'Photos, video and posts',
			[
				['o', 'Confirm opening view-once media. The sender is told'],
				['Space / m', 'Pause or resume video / toggle sound'],
				['← / →', 'Skip 5 seconds in a regular video'],
				['h / l, ← / →', 'Previous or next item in a post'],
				['o', 'In a viewer, open in browser when available'],
				['Esc / q', 'Close the viewer. Esc cancels a view-once prompt'],
			],
		],
		[
			'Settings',
			[
				['j / k, ↓ / ↑', 'Choose a setting'],
				['← / →', 'Previous or next value, saved immediately'],
				['Enter / Space', 'Choose the next value'],
				['Esc / q', 'Return to the previous screen'],
			],
		],
		[
			'This guide',
			[
				['Tab / Shift+Tab', 'Next or previous section'],
				['j / k, ↓ / ↑', 'Scroll by one line'],
				['PgUp / PgDn', 'Scroll by one page'],
				['g / G', 'Top or bottom. Home and End work too'],
				['Esc / h / q', 'Close the guide'],
			],
		],
	];
}

type Row = {title: string} | {key: string; action: string};

function makeRows(vim: boolean, columns: number, left: number) {
	const rows: Row[] = [];
	const starts: number[] = [];
	const wrap = (text: string, width: number) =>
		wrapAnsi(text, Math.max(1, width), {hard: true}).split('\n');
	for (const [title, shortcuts] of sections(vim)) {
		starts.push(rows.length);
		rows.push({title});
		for (const [key, action] of shortcuts) {
			const keys = wrap(key, left);
			const lines = wrap(action, columns - left - 3);
			for (let i = 0; i < Math.max(keys.length, lines.length); i++) {
				rows.push({key: keys[i] ?? '', action: lines[i] ?? ''});
			}
		}
	}

	return {rows, starts};
}

export default function HelpView({
	vim,
	onClose,
}: {
	readonly vim: boolean;
	readonly onClose: () => void;
}) {
	const {columns, rows: height} = useWindowSize();
	const left = Math.min(17, Math.max(1, Math.floor(columns * 0.4)));
	const {rows, starts} = useMemo(
		() => makeRows(vim, columns, left),
		[vim, columns, left],
	);
	const page = Math.max(1, height - 4);
	const last = Math.max(0, rows.length - page);
	const [position, setPosition] = useState(0);
	const top = Math.min(last, position);
	useInput((input, key) => {
		if (key.ctrl || key.meta) return;
		if (key.escape || input === 'q' || input === 'h') {
			onClose();
			return;
		}

		const step = key.pageUp
			? -page
			: key.pageDown
				? page
				: getSelectionStep(input, key, rows.length);
		setPosition(previous => {
			const from = Math.min(previous, last);
			if (key.tab) {
				if (key.shift) return starts.findLast(start => start < from) ?? last;
				if (from === last) return 0;
				return Math.min(last, starts.find(start => start > from) ?? 0);
			}

			return Math.max(0, Math.min(last, from + (step ?? 0)));
		});
	});

	return (
		<FullScreen>
			<Box flexDirection="column" width="100%" height="100%">
				<Box paddingRight={1} justifyContent="space-between">
					<Text bold color="magenta" wrap="truncate">
						Keyboard shortcuts
					</Text>
					<Text dimColor>
						{top + 1}–{Math.min(top + page, rows.length)} / {rows.length}
					</Text>
				</Box>
				<Box columnGap={2}>
					<Box width={left}>
						<Text bold>Key</Text>
					</Box>
					<Text bold>Action</Text>
				</Box>
				<Box flexDirection="column" flexGrow={1} overflow="hidden">
					{rows.slice(top, top + page).map((row, index) =>
						'title' in row ? (
							<Text key={top + index} bold color="greenBright" wrap="truncate">
								{row.title}
							</Text>
						) : (
							<Box key={top + index} columnGap={2} height={1}>
								<Box width={left}>
									<Text bold color="cyan" wrap="truncate">
										{row.key}
									</Text>
								</Box>
								<Text wrap="truncate">{row.action}</Text>
							</Box>
						),
					)}
				</Box>
				<KeyHelp
					hints={[
						['j/k', 'scroll'],
						['Tab', 'section'],
						['PgUp/PgDn', 'page'],
						['g/G', 'first/last'],
					]}
					back={['Esc', 'close']}
				/>
			</Box>
		</FullScreen>
	);
}
