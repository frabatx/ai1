import React from 'react';
import {Box, Text} from 'ink';
import type {Thread} from '../../types/instagram.js';
import {getMessagePreviewText} from '../../utils/thread-utils.js';
import {formatDay, formatTime, isSameDay} from '../../utils/dates.js';

type CompactThreadItemProperties = {
	readonly thread: Thread;
	readonly isSelected: boolean;
	readonly isHovered: boolean;
	/** Width of the title column, shared by all rows so previews line up */
	readonly titleWidth?: number;
	/** Text written here and not sent yet */
	readonly draft?: string;
};

/** One row per thread: markers, title, last message, time on the far right. */
export default function CompactThreadItem({
	thread,
	isSelected,
	isHovered,
	titleWidth = 24,
	draft,
}: CompactThreadItemProperties) {
	const {lastMessage, lastActivity} = thread;
	const isGroup = thread.users.length > 1;
	const sender = lastMessage?.isOutgoing
		? 'You'
		: isGroup
			? lastMessage?.username
			: undefined;
	const text = draft ?? (lastMessage ? getMessagePreviewText(lastMessage) : '');

	return (
		<Box
			width="100%"
			height={1}
			backgroundColor={isSelected ? '#3a3a3a' : isHovered ? 'gray' : undefined}
		>
			<Box width={4} flexShrink={0}>
				<Text bold color="cyan">
					{isSelected ? '>' : ' '}
				</Text>
				<Text bold color="green">
					{thread.unread ? '*' : ' '}
				</Text>
				<Text dimColor>{thread.muted ? 'm' : ' '}</Text>
			</Box>
			<Box width={titleWidth} flexShrink={0} marginRight={2}>
				<Text
					bold={thread.unread}
					color={isSelected ? 'cyan' : undefined}
					wrap="truncate"
				>
					{thread.title}
				</Text>
			</Box>
			<Box flexGrow={1} flexShrink={1} flexBasis={0}>
				<Text dimColor={!thread.unread} wrap="truncate">
					{draft === undefined ? (
						sender && (
							<Text dimColor>
								{sender}
								{'  '}
							</Text>
						)
					) : (
						<Text color="yellow">Draft{'  '}</Text>
					)}
					{text.replaceAll(/\s+/g, ' ')}
				</Text>
			</Box>
			<Box flexShrink={0} marginLeft={2} marginRight={1}>
				<Text dimColor>
					{isSameDay(lastActivity, new Date())
						? formatTime(lastActivity)
						: formatDay(lastActivity, 'short')}
				</Text>
			</Box>
		</Box>
	);
}
