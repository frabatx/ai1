import React from 'react';
import {Box, Text} from 'ink';
import Image, {useTerminalInfo} from 'ink-picture';
import type {MediaFile} from '../../chat/types.js';
import type {ChatSettings} from '../../utils/chat-settings.js';
import {fitInArea} from '../../media/video-player.js';
import {truncateText} from '../../utils/text-utils.js';
import {getImageProtocol} from '../image-protocol.js';
import {usePhotoFile} from '../hooks/use-photo-file.js';
import {useVoicePlayback} from '../hooks/use-voice-player.js';
import PixelFrame from './pixel-frame.js';

type MediaPreviewProperties = {
	readonly label: string;
	/** What was published with it */
	readonly caption?: string;
	/** What was written to who receives it */
	readonly text?: string;
	readonly image?: MediaFile;
	/** Number to pass to `:view`; missing when the media cannot be opened */
	readonly viewNumber?: number;
	readonly size: ChatSettings['previews'];
	/** Those of the frame, when there is room for one */
	readonly colors: readonly string[];
};

const MAX_CELLS = {
	small: {columns: 8, rows: 2},
	medium: {columns: 24, rows: 9},
	large: {columns: 40, rows: 16},
};
/** About three rows next to a picture */
const CAPTION_LENGTH = 140;
const HEADER_ROWS = 1;
// Under the messages, where a picture must not end up: composer, help line and
// the row FullScreen leaves free
const FOOTER_ROWS = 3;

/** A photo or video inside a chat: a thumbnail and how to open it. */
export default function MediaPreview({
	label,
	caption,
	text,
	image,
	viewNumber,
	size,
	colors,
}: MediaPreviewProperties) {
	const imageProtocol = getImageProtocol();
	const headerRows = useVoicePlayback(Boolean) ? HEADER_ROWS + 1 : HEADER_ROWS;
	const {cellWidth, cellHeight} = useTerminalInfo();
	const {data} = usePhotoFile(size === 'off' ? undefined : image);
	const hasFrame = size !== 'small';
	const description = (
		<Box flexDirection="column" flexShrink={1}>
			<Text dimColor={viewNumber === undefined}>
				{viewNumber !== undefined && (
					<Text color="yellow">[{viewNumber}] </Text>
				)}
				{label}
			</Text>
			{caption && hasFrame && (
				<Text dimColor>
					{truncateText(caption.replaceAll(/\s+/g, ' '), CAPTION_LENGTH)}
				</Text>
			)}
			{text && <Text>{text}</Text>}
		</Box>
	);

	if (size === 'off' || !image) {
		return description;
	}

	const fitted = fitInArea(
		image.width && image.height
			? {width: image.width, height: image.height}
			: {width: 1, height: 1},
		{...MAX_CELLS[size], cellWidth, cellHeight},
	);

	const width = Math.ceil(fitted.width / cellWidth);
	const height = Math.ceil(fitted.height / cellHeight);
	const picture = data && (
		<Image
			src={data}
			alt=" "
			objectFit="contain"
			protocol={{full: imageProtocol}}
			getVisibility={({position, terminalHeight, defaultVisibility}) => {
				if (position.row < headerRows) {
					return 'partial';
				}

				const visibleBottom = Math.max(0, terminalHeight - FOOTER_ROWS);
				return position.row + position.height > visibleBottom
					? 'partial'
					: defaultVisibility;
			}}
		/>
	);

	return (
		<Box columnGap={1} alignItems={hasFrame ? 'center' : 'flex-start'}>
			{hasFrame ? (
				<PixelFrame width={width} height={height} colors={colors}>
					{picture}
				</PixelFrame>
			) : (
				<Box width={width} height={height} flexShrink={0}>
					{picture}
				</Box>
			)}
			{description}
		</Box>
	);
}
