import React, {useMemo} from 'react';
import {Box, Text} from 'ink';
import Image from 'ink-picture';
import type {Message, Thread} from '../../types/instagram.js';
import {useImageProtocol} from '../hooks/use-image-protocol.js';
import {useVoicePlayback} from '../hooks/use-voice-player.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {
	countReactions,
	getMediaLabel,
	getSeenMessageId,
	getSenderName,
	getThumbnail,
} from '../../utils/message-display.js';
import {truncateText} from '../../utils/text-utils.js';
import {isHiddenReel, isViewable} from '../../utils/viewable.js';
import MediaPreview from './media-preview.js';
import VoiceNote from './voice-note.js';

type MessageListProperties = {
	readonly messages: Message[];
	readonly currentThread?: Thread;
	readonly selectedMessageId?: string | undefined;
	/** Numbers of the messages that `:view` can open */
	readonly viewNumbers?: ReadonlyMap<string, number>;
};

export default function MessageList({
	messages,
	currentThread,
	selectedMessageId,
	viewNumbers,
}: MessageListProperties) {
	const imageProtocol = useImageProtocol();
	const settings = useMemo(() => getChatSettings(), []);
	const seenMessageId = getSeenMessageId(messages, currentThread);
	const hasVoiceBar = useVoicePlayback(Boolean);

	const formatTime = (date: Date) => {
		return date.toLocaleString('en-US', {
			day: '2-digit',
			month: '2-digit',
			year: 'numeric',
			hour12: false,
			hour: '2-digit',
			minute: '2-digit',
		});
	};

	const renderViewHint = (message: Message) => {
		const viewNumber = viewNumbers?.get(message.id);
		if (viewNumber === undefined || !isViewable(message, settings)) return;
		return (
			<Text dimColor>
				Use{' '}
				<Text bold color="yellow">
					:view {viewNumber}
				</Text>{' '}
				to {message.itemType === 'voice' ? 'play' : 'open'} it
			</Text>
		);
	};

	const renderMessageContent = (message: Message) => {
		switch (message.itemType) {
			case 'text': {
				return <Text>{message.text}</Text>;
			}

			case 'media': {
				const image = getThumbnail(message);
				if (message.media.media_type === 2 || settings.previews === 'off') {
					break;
				}

				if (image && settings.previews === 'small') {
					return (
						<MediaPreview
							label={getMediaLabel(message)}
							image={image}
							size="small"
							footerRows={5}
						/>
					);
				}

				if (image) {
					return (
						<Box
							borderStyle="round"
							borderColor="cyan"
							width={32}
							height={17}
							flexDirection="column"
						>
							<Image
								src={image.url}
								alt="Sent image"
								objectFit="contain"
								protocol={{full: imageProtocol}}
								getVisibility={({
									position,
									terminalHeight,
									defaultVisibility,
								}) => {
									const HEADER_ROWS = hasVoiceBar ? 2 : 1;
									// Heuristic for input box + footer
									const FOOTER_ROWS = 9;
									if (position.row < HEADER_ROWS) {
										return 'partial';
									}

									const visibleBottom = Math.max(
										0,
										terminalHeight - FOOTER_ROWS,
									);
									if (position.row + position.height > visibleBottom) {
										return 'partial';
									}

									return defaultVisibility;
								}}
							/>
						</Box>
					);
				}

				break;
			}

			case 'media_share': {
				if (isHiddenReel(message, settings)) {
					return <Text dimColor>[Reel hidden]</Text>;
				}

				return (
					<Text dimColor>
						[Shared {message.shareKind ?? 'post'} by{' '}
						<Text bold color="cyan">
							@{message.mediaSharePost.user.username}
						</Text>
						]
					</Text>
				);
			}

			case 'view_once': {
				break;
			}

			case 'voice': {
				return <VoiceNote message={message} />;
			}

			case 'link': {
				return (
					<Text>
						{message.link.text}
						{!message.link.text.includes(message.link.url) && (
							<Text color="gray"> ({message.link.url})</Text>
						)}
					</Text>
				);
			}

			default: {
				return <Text dimColor>{message.text}</Text>;
			}
		}

		return <Text dimColor>[{getMediaLabel(message)}]</Text>;
	};

	if (messages.length === 0) {
		return (
			<Box flexGrow={1} justifyContent="center" alignItems="center">
				<Text dimColor>
					{currentThread
						? 'No messages in this thread. Be the first to say hi!'
						: 'Select a thread to view messages'}
				</Text>
			</Box>
		);
	}

	return (
		<Box flexShrink={0} flexDirection="column" flexGrow={1} paddingX={1}>
			{messages.map(message => {
				const isSelected = message.id === selectedMessageId;
				const reactionCounts = countReactions(message);

				return (
					<Box
						key={message.id}
						flexDirection="column"
						flexShrink={0}
						marginBottom={1}
						borderStyle={isSelected ? 'round' : undefined}
						borderColor={isSelected ? 'yellow' : undefined}
						paddingX={isSelected ? 1 : 0}
					>
						<Box justifyContent="space-between">
							<Text bold color={message.isOutgoing ? 'cyan' : 'greenBright'}>
								{getSenderName(message)}
							</Text>
							<Text dimColor>
								{message.delivery === 'sending'
									? 'Sending...'
									: `${message.id === seenMessageId ? 'Seen  ' : ''}${formatTime(message.timestamp)}`}
							</Text>
						</Box>
						<Box flexDirection="column">
							{message.repliedTo && (
								<Box
									flexDirection="column"
									borderLeftColor="gray"
									paddingLeft={1}
									marginBottom={1}
								>
									<Text dimColor>
										Replying to <Text bold>{message.repliedTo.username}</Text>
									</Text>
									<Text dimColor>
										{message.repliedTo.itemType === 'text'
											? `"${truncateText(message.repliedTo.text ?? '', 40)}"`
											: `[A ${message.repliedTo.itemType}]`}
									</Text>
								</Box>
							)}
							{renderMessageContent(message)}
							{renderViewHint(message)}
							{reactionCounts.size > 0 && (
								<Box rowGap={1}>
									{[...reactionCounts].map(([emoji, count]) => (
										<Text key={emoji}>
											{emoji} <Text dimColor>{count}</Text>
										</Text>
									))}
								</Box>
							)}
						</Box>
					</Box>
				);
			})}
		</Box>
	);
}
