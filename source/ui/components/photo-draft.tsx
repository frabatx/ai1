import {Buffer} from 'node:buffer';
import React, {useMemo} from 'react';
import {Box, Text} from 'ink';
import Image, {useTerminalInfo} from 'ink-picture';
import {mediaViewLabels, type MediaView} from '../../media/to-send.js';
import {fitInArea} from '../../media/video-player.js';
import {getImageProtocol} from '../image-protocol.js';
import type {PhotoDraft} from '../hooks/use-photo-draft.js';

type PhotoDraftViewProperties = {
	readonly draft: PhotoDraft;
	/** For how long it could be seen */
	readonly views: readonly MediaView[];
	readonly hasPreview: boolean;
};

const MAX_CELLS = {columns: 12, rows: 3};

/** The photo about to be sent, and for how long the other person can see it. */
export default function PhotoDraftView({
	draft: {photo, view, isSending, isUncertain},
	views,
	hasPreview,
}: PhotoDraftViewProperties) {
	const imageProtocol = getImageProtocol();
	const {cellWidth, cellHeight} = useTerminalInfo();
	const file = useMemo(() => Buffer.from(photo.data), [photo.data]);
	const size = fitInArea(photo, {...MAX_CELLS, cellWidth, cellHeight});

	return (
		<Box columnGap={1} flexShrink={0}>
			{hasPreview && (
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
			)}
			<Box flexDirection="column" flexShrink={1}>
				<Text wrap="truncate">
					{isSending ? 'Sending the photo...' : 'Photo'}{' '}
					<Text dimColor>
						{photo.width}×{photo.height}
					</Text>
					{isUncertain && !isSending && (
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
			</Box>
		</Box>
	);
}
