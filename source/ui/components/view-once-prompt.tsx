import React from 'react';
import {Box, Text, useInput} from 'ink';
import {useTerminalInfo} from 'ink-picture';
import type {ViewOnceMessage} from '../../types/instagram.js';

type ViewOncePromptProperties = {
	readonly message: ViewOnceMessage;
	readonly isOpening: boolean;
	/** Told whether this terminal can show videos: it can turn out to be one */
	readonly onConfirm: (canShowVideos: boolean) => void;
	readonly onCancel: () => void;
};

/**
 * Asks before opening view-once media, since the sender is told and there is no
 * way back. Only `o` confirms: Enter is too easy to press twice, and does
 * nothing.
 */
export default function ViewOncePrompt({
	message,
	isOpening,
	onConfirm,
	onCancel,
}: ViewOncePromptProperties) {
	const {supportsKittyGraphics} = useTerminalInfo();
	const canShow = message.mediaKind === 'photo' || supportsKittyGraphics;
	const {username} = message;

	useInput((input, key) => {
		if (key.escape) onCancel();
		else if (isOpening || !canShow) return;
		else if (input === 'o' && !key.ctrl && !key.meta) {
			onConfirm(supportsKittyGraphics);
		}
	});

	return (
		<Box flexShrink={0}>
			<Text color="yellow">
				{isOpening
					? 'Opening... Esc to leave it.'
					: canShow
						? `Open this ${message.mediaKind}? ${username} will be told, and ${
								message.viewMode === 'replayable' && message.openCount === 0
									? 'you can open it once more'
									: 'you cannot open it again'
							}. Press o to open it, Esc to leave it.`
						: `This terminal cannot show videos. ${username} was not told.`}
			</Text>
		</Box>
	);
}
