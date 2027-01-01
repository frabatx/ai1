import React, {useState} from 'react';
import {Box, Text, useInput} from 'ink';
import {formatChatText} from '../../utils/chat-settings.js';

export const quickReactions = ['❤️', '😂', '😮', '😢', '😡', '👍'] as const;

type ReactionPickerProperties = {
	readonly username: string;
	readonly onPick: (emoji: string) => void;
	readonly onCancel: () => void;
};

/** Row to choose a reaction from: the heart is already selected. */
export default function ReactionPicker({
	username,
	onPick,
	onCancel,
}: ReactionPickerProperties) {
	const [selectedIndex, setSelectedIndex] = useState(0);
	const last = quickReactions.length - 1;

	useInput((input, key) => {
		// Escape and Enter pressed too close come as Enter with Alt
		if (key.escape || (key.return && key.meta)) {
			onCancel();
		} else if (key.return) {
			onPick(quickReactions[selectedIndex]!);
		} else if (key.leftArrow || input === 'h') {
			setSelectedIndex(previous => Math.max(0, previous - 1));
		} else if (key.rightArrow || input === 'l') {
			setSelectedIndex(previous => Math.min(last, previous + 1));
		}
	});

	return (
		<Box flexShrink={0} columnGap={1}>
			<Text color="magenta" wrap="truncate">
				React to {formatChatText(username)}
			</Text>
			{quickReactions.map((emoji, index) => (
				<Text key={emoji}>
					{index === selectedIndex
						? `[${formatChatText(emoji)}]`
						: ` ${formatChatText(emoji)} `}
				</Text>
			))}
		</Box>
	);
}
