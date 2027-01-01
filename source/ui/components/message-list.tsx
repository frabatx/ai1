import React, {useMemo} from 'react';
import {Box, Text, useWindowSize, type DOMElement} from 'ink';
import type {Message, Thread} from '../../chat/types.js';
import {getCopyText, type Highlight} from '../../chat/selection.js';
import {
	getChatSettings,
	formatChatText,
	formatMessageText,
} from '../../utils/chat-settings.js';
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
	readonly viewportRows?: number;
	readonly selectedMessageId?: string | undefined;
	readonly highlights?: ReadonlyMap<string, Highlight>;
	readonly cursorRef?: React.Ref<DOMElement>;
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
	viewportRows,
	selectedMessageId,
	highlights,
	cursorRef,
	viewNumbers,
	colors = appColors,
}: MessageListProperties) {
	const {columns, rows} = useWindowSize();
	const settings = useMemo(() => getChatSettings(), []);
	const isWide = columns >= WIDE_COLUMNS;
	const seenMessageId = getSeenMessageId(messages, currentThread);

	const renderBody = (message: Message, text: string) => {
		const range = highlights?.get(message.id);
		const rendered = formatMessageText(text);
		if (!range) return <Text>{rendered}</Text>;
		return (
			<Box flexDirection="column">
				{rendered.split('\n').map((line, index) => {
					const selected = index >= range.first && index <= range.last;
					const atCursor = index === range.cursor;
					return (
						<Box
							key={`${message.id}-${index}`}
							ref={atCursor ? cursorRef : undefined}
							backgroundColor={
								selected ? (atCursor ? '#21607a' : '#354769') : undefined
							}
						>
							<Text bold={atCursor} underline={atCursor}>
								{line || ' '}
							</Text>
						</Box>
					);
				})}
			</Box>
		);
	};

	const renderMedia = (message: Message) => {
		const {label, caption, text} = getMediaTexts(message);
		return (
			<MediaPreview
				label={formatChatText(label)}
				caption={caption && formatMessageText(caption)}
				colors={colors}
				image={getThumbnail(message)}
				viewNumber={
					isViewable(message, settings)
						? viewNumbers?.get(message.id)
						: undefined
				}
				viewportRows={viewportRows ?? rows}
				size={isWide ? settings.previews : 'off'}
			>
				{text && renderBody(message, text)}
			</MediaPreview>
		);
	};

	const renderMessageContent = (message: Message) => {
		switch (message.itemType) {
			case 'text': {
				return renderBody(message, message.text);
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
					<>
						<Text>
							{formatChatText(message.name)}
							<Text dimColor>
								{'  '}
								{message.size !== undefined && `${formatSize(message.size)}, `}
								press d to save it
							</Text>
						</Text>
						{message.caption && renderBody(message, message.caption)}
					</>
				);
			}

			case 'link': {
				if (highlights?.has(message.id))
					return renderBody(message, getCopyText(message, settings.reels)!);
				return (
					<Text>
						{formatMessageText(message.link.text)}
						{!message.link.text.includes(message.link.url) && (
							<Text dimColor> ({formatChatText(message.link.url)})</Text>
						)}
					</Text>
				);
			}

			default: {
				return <Text dimColor>{formatChatText(message.text)}</Text>;
			}
		}
	};

	const senderWidth = getColumnWidth(
		messages.map(message => formatChatText(getSenderName(message))),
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
						<Box
							backgroundColor={
								isSelected && !highlights ? '#3a3a3a' : undefined
							}
						>
							<Box width={isWide ? 4 : 2} flexShrink={0}>
								<Text bold color="cyan">
									{isSelected ? '>' : highlights?.has(message.id) ? '|' : ' '}
								</Text>
							</Box>
							<Box width={senderWidth} flexShrink={0} marginRight={2}>
								{!isSameGroup(message, previous) && (
									<Text
										bold
										color={message.isOutgoing ? 'cyan' : 'greenBright'}
										wrap="truncate"
									>
										{formatChatText(getSenderName(message))}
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
										↪ {formatChatText(message.repliedTo.username)}:{' '}
										{message.repliedTo.itemType === 'text'
											? truncateText(
													formatMessageText(message.repliedTo.text ?? ''),
													40,
												)
											: `[A ${message.repliedTo.itemType}]`}
									</Text>
								)}
								{renderMessageContent(message)}
							</Box>
							{reactionCounts.size > 0 && (
								<Box
									flexShrink={0}
									marginLeft={2}
									maxWidth="30%"
									overflow="hidden"
									columnGap={1}
								>
									{[...reactionCounts].map(([emoji, count]) => (
										<Text key={emoji} wrap="truncate">
											{formatChatText(emoji.replaceAll(/\s+/g, ' '))}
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
