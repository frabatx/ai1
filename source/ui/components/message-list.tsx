import React, {useMemo} from 'react';
import {Box, Text, useWindowSize} from 'ink';
import type {Message, Thread} from '../../chat/types.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {isHiddenReel, isViewable} from '../../chat/viewable.js';
import {
	countReactions,
	getMediaTexts,
	getSeenMessageId,
	getSenderName,
	getThumbnail,
} from '../../chat/message-display.js';
import {formatDay, formatTime, isSameDay} from '../../utils/dates.js';
import {
	formatSize,
	getColumnWidth,
	truncateText,
} from '../../utils/text-utils.js';
import {appColors} from '../../utils/colors.js';
import MediaPreview from './media-preview.js';
import VoiceNote from './voice-note.js';

type MessageListProperties = {
	readonly messages: Message[];
	readonly currentThread?: Thread;
	readonly selectedMessageId?: string | undefined;
	/** Numbers of the messages that `:view` can open */
	readonly viewNumbers?: ReadonlyMap<string, number>;
	/** Those of the service, around photos and videos */
	readonly colors?: readonly string[];
};

// Below this width the space goes to the text
const WIDE_COLUMNS = 70;
// Messages of the same person this close show the name only once
const SAME_GROUP_MS = 10 * 60_000;

const isSameGroup = (message: Message, previous: Message | undefined) =>
	previous?.isOutgoing === message.isOutgoing &&
	(message.isOutgoing || previous.userId === message.userId) &&
	getSenderName(previous) === getSenderName(message) &&
	isSameDay(previous.timestamp, message.timestamp) &&
	message.timestamp.getTime() - previous.timestamp.getTime() < SAME_GROUP_MS;

/** Sender, message, reactions and time on the same row. */
export default function MessageList({
	messages,
	currentThread,
	selectedMessageId,
	viewNumbers,
	colors = appColors,
}: MessageListProperties) {
	const {columns} = useWindowSize();
	const settings = useMemo(() => getChatSettings(), []);
	const isWide = columns >= WIDE_COLUMNS;
	const seenMessageId = getSeenMessageId(messages, currentThread);

	const renderMedia = (message: Message) => (
		<MediaPreview
			{...getMediaTexts(message)}
			colors={colors}
			image={getThumbnail(message)}
			viewNumber={
				isViewable(message, settings) ? viewNumbers?.get(message.id) : undefined
			}
			size={isWide ? settings.previews : 'off'}
		/>
	);

	const renderMessageContent = (message: Message) => {
		switch (message.itemType) {
			case 'text': {
				return <Text>{message.text}</Text>;
			}

			case 'share': {
				return isHiddenReel(message, settings) ? (
					<Text dimColor>Reel hidden</Text>
				) : (
					renderMedia(message)
				);
			}

			case 'media':
			case 'view_once': {
				return renderMedia(message);
			}

			case 'voice': {
				return (
					<VoiceNote
						message={message}
						viewNumber={viewNumbers?.get(message.id)}
					/>
				);
			}

			case 'file': {
				return (
					<Text>
						{message.name}
						<Text dimColor>
							{'  '}
							{message.size !== undefined && `${formatSize(message.size)}, `}
							press d to save it
						</Text>
						{message.caption && `\n${message.caption}`}
					</Text>
				);
			}

			case 'link': {
				return (
					<Text>
						{message.link.text}
						{!message.link.text.includes(message.link.url) && (
							<Text dimColor> ({message.link.url})</Text>
						)}
					</Text>
				);
			}

			default: {
				return <Text dimColor>{message.text}</Text>;
			}
		}
	};

	const senderWidth = getColumnWidth(
		messages.map(message => getSenderName(message)),
		isWide ? 18 : 10,
	);

	// The messages are the direct children: ScrollView finds them by index
	return (
		<Box flexShrink={0} flexDirection="column" width="100%">
			{messages.map((message, index) => {
				const previous = messages[index - 1];
				const isNewDay =
					!previous || !isSameDay(previous.timestamp, message.timestamp);
				const isSelected = message.id === selectedMessageId;

				const reactionCounts = countReactions(message);

				return (
					<Box key={message.id} flexShrink={0} flexDirection="column">
						{isNewDay && (
							<Box paddingLeft={isWide ? 2 : 1}>
								<Text dimColor>{formatDay(message.timestamp)}</Text>
							</Box>
						)}
						<Box backgroundColor={isSelected ? '#3a3a3a' : undefined}>
							<Box width={isWide ? 4 : 2} flexShrink={0}>
								<Text bold color="cyan">
									{isSelected ? '>' : ' '}
								</Text>
							</Box>
							<Box width={senderWidth} flexShrink={0} marginRight={2}>
								{!isSameGroup(message, previous) && (
									<Text
										bold
										color={message.isOutgoing ? 'cyan' : 'greenBright'}
										wrap="truncate"
									>
										{getSenderName(message)}
									</Text>
								)}
							</Box>
							<Box
								flexDirection="column"
								flexGrow={1}
								flexShrink={1}
								flexBasis={0}
							>
								{message.repliedTo && (
									<Text dimColor wrap="truncate">
										↪ {message.repliedTo.username}:{' '}
										{message.repliedTo.itemType === 'text'
											? truncateText(message.repliedTo.text ?? '', 40)
											: `[A ${message.repliedTo.itemType}]`}
									</Text>
								)}
								{renderMessageContent(message)}
							</Box>
							{reactionCounts.size > 0 && (
								<Box flexShrink={0} marginLeft={2} columnGap={1}>
									{[...reactionCounts].map(([emoji, count]) => (
										<Text key={emoji}>
											{emoji.replaceAll(/\s+/g, ' ')}
											{count > 1 && <Text dimColor> {count}</Text>}
										</Text>
									))}
								</Box>
							)}
							<Box flexShrink={0} marginLeft={2} marginRight={1}>
								<Text dimColor>
									{message.isEdited && 'edited  '}
									{message.delivery === 'sending'
										? 'Sending'
										: `${message.id === seenMessageId ? 'Seen  ' : ''}${formatTime(message.timestamp)}`}
								</Text>
							</Box>
						</Box>
					</Box>
				);
			})}
		</Box>
	);
}
