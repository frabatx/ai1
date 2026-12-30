import React from 'react';
import {Text, useWindowSize} from 'ink';
import type {VoiceMessage} from '../../types/instagram.js';
import {formatVoiceTime, getVoiceProgress} from '../../utils/voice-player.js';
import {useVoicePlayback} from '../hooks/use-voice-player.js';
import Waveform from './waveform.js';

/** The wave takes less space in a narrow window */
export const getWaveWidth = (columns: number) => (columns < 70 ? 12 : 20);

type VoiceNoteProperties = {
	readonly message: VoiceMessage;
	/** Number to pass to `:view` */
	readonly viewNumber?: number;
};

/** A voice message inside a chat: its sound wave moves while it plays. */
export default function VoiceNote({message, viewNumber}: VoiceNoteProperties) {
	const {columns} = useWindowSize();
	const playback = useVoicePlayback(current =>
		current?.message.id === message.id ? current : undefined,
	);
	return (
		<Text wrap="truncate">
			{viewNumber !== undefined && <Text color="yellow">[{viewNumber}] </Text>}
			<Text color={playback?.isPlaying ? 'cyan' : undefined}>Voice</Text>{' '}
			<Waveform
				samples={message.waveform}
				width={getWaveWidth(columns)}
				progress={playback && getVoiceProgress(playback)}
			/>{' '}
			{formatVoiceTime(message, playback)}
		</Text>
	);
}
