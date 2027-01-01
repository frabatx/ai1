import React, {useState} from 'react';
import {Box, Text, useInput} from 'ink';
import open from 'open';
import type {ImageProtocolName} from 'ink-picture';
import {formatChatText} from '../../utils/chat-settings.js';
import type {Post} from '../../chat/types.js';
import {toViewerItem} from '../../chat/viewable.js';
import {noBrowserMessage} from '../../utils/error-text.js';
import {useHub} from '../context/hub-context.js';
import MediaPane from './media-pane.js';
import FullScreen from './full-screen.js';

type SinglePostViewProperties = {
	readonly post: Post;
	readonly protocol?: ImageProtocolName;
	readonly onClose: () => void;
};

/** A shared post on the whole screen: its photos and what is written there. */
export default function SinglePostView({
	post,
	protocol,
	onClose,
}: SinglePostViewProperties) {
	const hub = useHub();
	const [index, setIndex] = useState(0);
	const [problem, setProblem] = useState('');
	const {items, author, publishedAt, caption} = post;
	const media = items[index];
	const file = media && toViewerItem(media, author)?.file;
	const webAddress = file && hub.getWebAddress(file);

	useInput((input, key) => {
		if (input === 'h' || key.leftArrow) {
			setIndex(previous => Math.max(previous - 1, 0));
		} else if (input === 'l' || key.rightArrow) {
			setIndex(previous =>
				Math.max(0, Math.min(previous + 1, items.length - 1)),
			);
		} else if (input === 'o' && webAddress) {
			open(webAddress).catch(() => {
				setProblem(noBrowserMessage);
			});
		} else if (key.escape || input === 'q') {
			onClose();
		}
	});

	const keys = [
		items.length > 1 && '←→ photos',
		webAddress && 'o open in browser',
		'Esc close',
	].filter(Boolean);

	return (
		<FullScreen>
			<Box flexDirection="column" height="100%" width="100%">
				<Box borderStyle="round" borderColor="blue" paddingX={1}>
					<Text bold color="blue">
						Shared post by @{formatChatText(author)}
					</Text>
				</Box>

				<Box flexDirection="row" flexGrow={1} overflow="hidden" gap={1}>
					<MediaPane
						media={media}
						protocol={protocol}
						index={index}
						count={items.length}
					/>

					<Box
						flexDirection="column"
						width="50%"
						paddingRight={3}
						overflow="hidden"
						justifyContent="flex-start"
					>
						<Box flexDirection="row" marginBottom={1}>
							<Text color="green">{formatChatText(author)}</Text>
							{publishedAt && (
								<Text color="gray"> ({publishedAt.toLocaleString()})</Text>
							)}
						</Box>
						<Text wrap="wrap">{formatChatText(caption ?? 'No caption')}</Text>

						<Box flexDirection="row" marginTop={1}>
							<Text>♡ {post.likeCount} </Text>
							<Text>💬 {post.commentCount}</Text>
						</Box>
					</Box>
				</Box>

				<Box marginTop={1}>
					{problem ? (
						<Text color="red">{problem}</Text>
					) : (
						<Text dimColor>{keys.join('   ')}</Text>
					)}
				</Box>
			</Box>
		</FullScreen>
	);
}
