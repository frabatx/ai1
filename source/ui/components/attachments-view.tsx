import {Buffer} from 'node:buffer';
import React, {useMemo} from 'react';
import {Box, Text, useWindowSize} from 'ink';
import Image, {useTerminalInfo} from 'ink-picture';
import {
	describeMedia,
	getPhotoQuality,
	mediaViewLabels,
	type MediaToSend,
	type MediaView,
} from '../../media/to-send.js';
import type {Photo} from '../../media/photo.js';
import {fitInArea} from '../../media/video-player.js';
import {formatDuration} from '../../utils/dates.js';
import {getImageProtocol} from '../image-protocol.js';
import type {Attachments} from '../../chat/drafts.js';

type AttachmentsViewProperties = {
	readonly attachments: Attachments;
	/** For how long they could be seen */
	readonly views: readonly MediaView[];
	readonly hasPreview: boolean;
};

const MAX_CELLS = {columns: 12, rows: 3};
/** For the words next to the thumbnails */
const TEXT_COLUMNS = 50;

function Thumbnail({photo}: {readonly photo: Photo}) {
	const imageProtocol = getImageProtocol();
	const {cellWidth, cellHeight} = useTerminalInfo();
	const file = useMemo(() => Buffer.from(photo.preview), [photo.preview]);
	const size = fitInArea(photo, {...MAX_CELLS, cellWidth, cellHeight});
	return (
		<Box
			width={Math.max(1, Math.ceil(size.width / cellWidth))}
			height={Math.max(1, Math.ceil(size.height / cellHeight))}
			flexShrink={0}
		>
			<Image
				src={file}
				alt=" "
				objectFit="contain"
				protocol={{full: imageProtocol}}
			/>
		</Box>
	);
}

/** `1200×800`, or `0:12` for a video */
const describeItem = (item: MediaToSend) =>
	item.kind === 'photo'
		? `${item.width}×${item.height}`
		: formatDuration(item.durationMs);

/** What is about to be sent, and for how long the other person can see it. */
export default function AttachmentsView({
	attachments: {media, view, isUncertain},
	views,
	hasPreview,
}: AttachmentsViewProperties) {
	const {columns} = useWindowSize();
	const what = describeMedia(media);
	const room = Math.max(
		1,
		Math.floor((columns - TEXT_COLUMNS) / (MAX_CELLS.columns + 1)),
	);
	const photos = media.filter(item => item.kind === 'photo').slice(-room);

	return (
		<Box columnGap={1} flexShrink={0}>
			{hasPreview &&
				photos.map(photo => <Thumbnail key={photo.sendingId} photo={photo} />)}
			<Box flexDirection="column" flexShrink={1} flexGrow={1} flexBasis={0}>
				<Text wrap="truncate">
					{what[0]!.toUpperCase()}
					{what.slice(1)}{' '}
					<Text dimColor>
						{media.map(item => describeItem(item)).join(', ')}
					</Text>
					{isUncertain && (
						<Text color="yellow"> · may have been sent: check the chat</Text>
					)}
				</Text>
				<Box columnGap={2}>
					{views.map(option => {
						const isChosen = option === view;
						return (
							<Text
								key={option}
								bold={isChosen}
								color={isChosen ? 'magenta' : undefined}
								dimColor={!isChosen}
								wrap="truncate"
							>
								{isChosen ? '●' : '○'} {mediaViewLabels[option]}
							</Text>
						);
					})}
				</Box>
				{photos.length > 0 && (
					<Text wrap="truncate">
						{getPhotoQuality(media) === 'full' ? 'Full resolution' : 'Standard'}{' '}
						{!isUncertain && <Text dimColor>· Ctrl+G change quality</Text>}
					</Text>
				)}
			</Box>
		</Box>
	);
}
