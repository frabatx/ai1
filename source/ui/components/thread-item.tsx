import React from 'react';
import {Box, Text} from 'ink';
import {formatChatText, formatMessageText} from '../../utils/chat-settings.js';
import type {ServiceInfo} from '../../chat/connector.js';
import type {Thread} from '../../chat/types.js';
import {getMessagePreviewText} from '../../chat/thread-utils.js';
import {formatDay, formatTime, isSameDay} from '../../utils/dates.js';
import ServiceBadge from './service-badge.js';

type ThreadItemProperties = {
	readonly thread: Thread;
	readonly isSelected: boolean;
	readonly isHovered: boolean;
	/** Told only where there are chats of others too */
	readonly service?: ServiceInfo;
	/** Width of the title column, shared by all rows so previews line up */
	readonly titleWidth?: number;
	/** Text written here and not sent yet */
	readonly draft?: string;
	readonly typing?: string;
};

/** One row per thread: markers, title, last message, time on the far right. */
export default function ThreadItem({
	thread,
	isSelected,
	isHovered,
	service,
	titleWidth = 24,
	draft,
	typing,
}: ThreadItemProperties) {
	const {lastMessage, lastActivity} = thread;
	const isGroup = thread.users.length > 1;
	const sender = lastMessage?.isOutgoing
		? 'You'
		: isGroup
			? lastMessage?.username
			: undefined;
	const text = draft ?? (lastMessage ? getMessagePreviewText(lastMessage) : '');
	const preview =
		!draft && lastMessage?.itemType === 'file'
			? formatChatText(text)
			: formatMessageText(text);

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
			{service && (
				<Box flexShrink={0} marginRight={1}>
					<ServiceBadge service={service} />
				</Box>
			)}
			<Box width={titleWidth} flexShrink={0} marginRight={2}>
				<Text
					bold={thread.unread}
					color={isSelected ? 'cyan' : undefined}
					wrap="truncate"
				>
					{formatChatText(thread.title)}
				</Text>
			</Box>
			<Box flexGrow={1} flexShrink={1} flexBasis={0}>
				{typing ? (
					<Text color="cyan" wrap="truncate">
						{formatChatText(typing)}
					</Text>
				) : (
					<Text dimColor={!thread.unread} wrap="truncate">
						{draft === undefined ? (
							sender && (
								<Text dimColor>
									{formatChatText(sender)}
									{'  '}
								</Text>
							)
						) : (
							<Text color="yellow">Draft{'  '}</Text>
						)}
						{preview.replaceAll(/\s+/g, ' ')}
					</Text>
				)}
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
