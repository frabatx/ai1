import React from 'react';
import {Box, Text, useWindowSize} from 'ink';
import Image, {type ImageProtocolName} from 'ink-picture';
import type {Media} from '../../chat/types.js';
import {pickFile} from '../../chat/viewable.js';
import {usePhotoFile} from '../hooks/use-photo-file.js';

type MediaPaneProperties = {
	readonly media: Media | undefined;
	readonly protocol?: ImageProtocolName;
	/** Which one of the album it is, and how many there are */
	readonly index: number;
	readonly count: number;
};

const MIN_WIDTH = 1080;

/** One of the photos of a post, or a still of the video. */
export default function MediaPane({
	media,
	protocol,
	index,
	count,
}: MediaPaneProperties) {
	const {columns, rows} = useWindowSize();
	const file = media && pickFile(media.photos, MIN_WIDTH);
	const {data, problem} = usePhotoFile(file);
	const isVideo = media?.kind === 'video';

	const renderPhoto = () => {
		if (data && file) {
			const size = getPaneSize(file, columns, rows);
			return (
				<Box borderStyle="round" borderColor="cyan" {...size}>
					<Image
						key={file.ref}
						src={data}
						alt="Loading..."
						objectFit="contain"
						protocol={{full: protocol}}
					/>
				</Box>
			);
		}

		if (problem) return <Text color="red">{problem}</Text>;
		if (file) return <Text dimColor>Loading...</Text>;
		return <Text dimColor>{isVideo ? 'No preview' : 'No photo'}</Text>;
	};

	return (
		<Box
			flexDirection="column"
			flexShrink={0}
			overflow="hidden"
			alignItems="center"
			justifyContent="flex-start"
			width="50%"
		>
			{renderPhoto()}
			<Text>{isVideo ? '▶ Video ' : ' '}</Text>
			{count > 1 && (
				<Text dimColor>
					← {index + 1}/{count} →
				</Text>
			)}
		</Box>
	);
}

function getPaneSize(
	{
		width: photoWidth = 1,
		height: photoHeight = 1,
	}: Partial<Record<'width' | 'height', number>>,
	columns: number,
	rows: number,
): {width: number; height: number} {
	const ratio = photoWidth / photoHeight;
	const factor = ratio < 0.8 ? 0.7 : ratio > 1.5 ? 1.1 : 1;
	const width = Math.floor(Math.min(Math.floor(columns / 3), 80) * factor);
	return {width, height: Math.max(rows, Math.floor((width / ratio) * 0.5))};
}
