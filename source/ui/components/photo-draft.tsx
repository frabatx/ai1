import {Buffer} from 'node:buffer';
import React, {useMemo} from 'react';
import {Box, Text} from 'ink';
import Image, {useTerminalInfo} from 'ink-picture';
import {PHOTO_VIEWS} from '../../media/photo.js';
import {fitInArea} from '../../media/video-player.js';
import {useImageProtocol} from '../hooks/use-image-protocol.js';
import type {PhotoDraft} from '../hooks/use-photo-draft.js';

type PhotoDraftViewProperties = {
	readonly draft: PhotoDraft;
	readonly hasPreview: boolean;
};

const MAX_CELLS = {columns: 12, rows: 3};

/** The photo about to be sent, and for how long the other person can see it. */
export default function PhotoDraftView({
	draft: {photo, view, isSending, isUncertain},
	hasPreview,
}: PhotoDraftViewProperties) {
	const imageProtocol = useImageProtocol();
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
					{PHOTO_VIEWS.map(option => {
						const isChosen = option.view === view;
						return (
							<Text
								key={option.view}
								bold={isChosen}
								color={isChosen ? 'magenta' : undefined}
								dimColor={!isChosen}
								wrap="truncate"
							>
								{isChosen ? '●' : '○'} {option.label}
							</Text>
						);
					})}
				</Box>
			</Box>
		</Box>
	);
}
