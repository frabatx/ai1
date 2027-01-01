import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Box, Text, measureElement, type DOMElement} from 'ink';
import {imageSize} from 'image-size';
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
	readonly children?: React.ReactNode;
	readonly image?: MediaFile;
	/** Number to pass to `:view`; missing when the media cannot be opened */
	readonly viewNumber?: number;
	/** Rows between the chat header and the composer */
	readonly viewportRows: number;
	readonly size: ChatSettings['previews'];
	/** Those of the frame, when there is room for one */
	readonly colors: readonly string[];
};

const MAX_CELLS = {
	small: {columns: 8, rows: 2},
	medium: {columns: 34, rows: 12},
	large: {columns: 40, rows: 16},
};
/** About three rows next to a picture */
const CAPTION_LENGTH = 140;
const HEADER_ROWS = 1;
// Leave room for the number, label and the gap next to the frame.
const LABEL_COLUMNS = 12;
const GAP = 1;

function thumbnailSize(data: Uint8Array | undefined) {
	if (!data) return undefined;
	try {
		const {width, height, orientation} = imageSize(data);
		// Jimp rotates the picture for these EXIF orientations.
		return orientation && orientation >= 5 && orientation <= 8
			? {width: height, height: width}
			: {width, height};
	} catch {
		// Use the dimensions supplied by the chat while the image is unavailable.
		return undefined;
	}
}

/** A photo or video inside a chat: a thumbnail and how to open it. */
export default function MediaPreview({
	label,
	caption,
	children,
	image,
	viewNumber,
	viewportRows,
	size,
	colors,
}: MediaPreviewProperties) {
	const imageProtocol = getImageProtocol();
	const headerRows = useVoicePlayback(Boolean) ? HEADER_ROWS + 1 : HEADER_ROWS;
	const {cellWidth, cellHeight} = useTerminalInfo();
	const {data, problem} = usePhotoFile(size === 'off' ? undefined : image);
	const thumbnail = useMemo(() => thumbnailSize(data), [data]);
	const dimensions = thumbnail ?? image;
	const container = useRef<DOMElement>(null);
	const [available, setAvailable] = useState(0);
	// MessageList already listens for resizes. Avoid another listener per photo.
	// eslint-disable-next-line react-hooks/exhaustive-deps -- sibling widths can change on any render, even with the same props
	useLayoutEffect(() => {
		if (!container.current) return;
		const {width} = measureElement(container.current);
		if (width !== available) setAvailable(width);
	});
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
			{children}
		</Box>
	);

	if (size === 'off' || !image || problem) {
		return description;
	}

	const sides = hasFrame ? 2 : 0;
	const columns = Math.min(
		MAX_CELLS[size].columns,
		available - LABEL_COLUMNS - GAP - sides,
	);
	const rows = Math.min(MAX_CELLS[size].rows, viewportRows - sides);
	if (columns < 1 || rows < 1) {
		return (
			<Box ref={container} width="100%">
				{description}
			</Box>
		);
	}

	const fitted = fitInArea(
		dimensions?.width && dimensions.height
			? {width: dimensions.width, height: dimensions.height}
			: {width: 1, height: 1},
		{columns, rows, cellWidth, cellHeight},
	);

	// Ink and the terminal must both reserve exactly this many cells.
	const width = Math.min(columns, Math.ceil(fitted.width / cellWidth));
	const height = Math.min(rows, Math.ceil(fitted.height / cellHeight));
	const picture = data && (
		<Image
			key={`${image.ref}:${width}x${height}`}
			width={width}
			height={height}
			src={data}
			alt=" "
			objectFit="contain"
			protocol={{full: imageProtocol}}
			getVisibility={({position, defaultVisibility}) =>
				position.row < headerRows ||
				position.row + position.height > headerRows + viewportRows
					? 'partial'
					: defaultVisibility
			}
		/>
	);

	return (
		<Box
			ref={container}
			width="100%"
			columnGap={GAP}
			alignItems={hasFrame ? 'center' : 'flex-start'}
		>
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
