import React from 'react';
import {Box, Text} from 'ink';
import Image, {useTerminalInfo} from 'ink-picture';
import type {MediaFile} from '../../chat/types.js';
import type {ChatSettings} from '../../utils/chat-settings.js';
import {fitInArea} from '../../media/video-player.js';
import {useImageProtocol} from '../hooks/use-image-protocol.js';
import {usePhotoFile} from '../hooks/use-photo-file.js';
import {useVoicePlayback} from '../hooks/use-voice-player.js';

type MediaPreviewProperties = {
	readonly label: string;
	readonly image?: MediaFile;
	/** Number to pass to `:view`; missing when the media cannot be opened */
	readonly viewNumber?: number;
	readonly size: ChatSettings['previews'];
};

const MAX_CELLS = {
	small: {columns: 8, rows: 2},
	large: {columns: 30, rows: 12},
};
const HEADER_ROWS = 1;
// Under the messages, where a picture must not end up: composer, help line and
// the row FullScreen leaves free
const FOOTER_ROWS = 3;

/** A photo or video inside a chat: a thumbnail and how to open it. */
export default function MediaPreview({
	label,
	image,
	viewNumber,
	size,
}: MediaPreviewProperties) {
	const imageProtocol = useImageProtocol();
	const headerRows = useVoicePlayback(Boolean) ? HEADER_ROWS + 1 : HEADER_ROWS;
	const {cellWidth, cellHeight} = useTerminalInfo();
	const {data} = usePhotoFile(size === 'off' ? undefined : image);
	const description = (
		<Text dimColor={viewNumber === undefined}>
			{viewNumber !== undefined && <Text color="yellow">[{viewNumber}] </Text>}
			{label}
		</Text>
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

	return (
		<Box columnGap={1} alignItems="flex-start">
			<Box
				width={Math.ceil(fitted.width / cellWidth)}
				height={Math.ceil(fitted.height / cellHeight)}
				flexShrink={0}
			>
				{data && (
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
				)}
			</Box>
			{description}
		</Box>
	);
}
