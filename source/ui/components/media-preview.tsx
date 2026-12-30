import React from 'react';
import {Box, Text} from 'ink';
import Image, {useTerminalInfo} from 'ink-picture';
import type {MediaCandidate} from '../../types/instagram.js';
import type {ChatSettings} from '../../utils/chat-settings.js';
import {fitInArea} from '../../utils/video-player.js';
import {useImageProtocol} from '../hooks/use-image-protocol.js';
import {useVoicePlayback} from '../hooks/use-voice-player.js';

type MediaPreviewProperties = {
	readonly label: string;
	readonly image?: MediaCandidate;
	/** Number to pass to `:view`; missing when the media cannot be opened */
	readonly viewNumber?: number;
	readonly size: ChatSettings['previews'];
	/** Rows under the messages, where a picture must not end up */
	readonly footerRows?: number;
};

const MAX_CELLS = {
	small: {columns: 8, rows: 2},
	large: {columns: 30, rows: 12},
};
const HEADER_ROWS = 1;
// Composer, help line and the row FullScreen leaves free
const COMPACT_FOOTER_ROWS = 3;

/** A photo or video inside a chat: a thumbnail and how to open it. */
export default function MediaPreview({
	label,
	image,
	viewNumber,
	size,
	footerRows = COMPACT_FOOTER_ROWS,
}: MediaPreviewProperties) {
	const imageProtocol = useImageProtocol();
	const headerRows = useVoicePlayback(Boolean) ? HEADER_ROWS + 1 : HEADER_ROWS;
	const {cellWidth, cellHeight} = useTerminalInfo();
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
		image.width && image.height ? image : {width: 1, height: 1},
		{...MAX_CELLS[size], cellWidth, cellHeight},
	);

	return (
		<Box columnGap={1} alignItems="flex-start">
			<Box
				width={Math.ceil(fitted.width / cellWidth)}
				height={Math.ceil(fitted.height / cellHeight)}
				flexShrink={0}
			>
				<Image
					src={image.url}
					alt=" "
					objectFit="contain"
					protocol={{full: imageProtocol}}
					getVisibility={({position, terminalHeight, defaultVisibility}) => {
						if (position.row < headerRows) {
							return 'partial';
						}

						const visibleBottom = Math.max(0, terminalHeight - footerRows);
						return position.row + position.height > visibleBottom
							? 'partial'
							: defaultVisibility;
					}}
				/>
			</Box>
			{description}
		</Box>
	);
}
