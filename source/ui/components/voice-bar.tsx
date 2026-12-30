import React, {useCallback, useRef} from 'react';
import {Box, Text, useInput, useWindowSize, type DOMElement} from 'ink';
import stringWidth from 'string-width';
import type {KeyHint} from '../../utils/key-hints.js';
import {getSenderName} from '../../utils/message-display.js';
import {truncateText} from '../../utils/text-utils.js';
import {
	formatVoiceTime,
	getVoiceProgress,
	type VoicePlayer,
} from '../../utils/voice-player.js';
import {useMouse} from '../context/mouse-context.js';
import {measureAbsoluteLayout} from '../hooks/layout.js';
import {useVoicePlayback} from '../hooks/use-voice-player.js';
import {HintRow} from './key-help.js';
import {getWaveWidth} from './voice-note.js';
import Waveform from './waveform.js';

const SKIP_SECONDS = 5;
const GAP = 2;
// With less there is no space for the wave next to the time and the speed
const MIN_COLUMNS = 45;

type VoiceBarProperties = {
	readonly player: VoicePlayer;
	readonly isCompact: boolean;
};

/**
 * The voice message being listened to, on a row that stays there in the list
 * and in any chat. Its keys need Ctrl, so they work also while writing.
 */
export default function VoiceBar({player, isCompact}: VoiceBarProperties) {
	const {columns} = useWindowSize();
	const playback = useVoicePlayback(current => current, player);
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
	const barRef = useRef<DOMElement | null>(null);
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
	const waveRef = useRef<DOMElement | null>(null);
	// eslint-disable-next-line @typescript-eslint/no-restricted-types
	const speedRef = useRef<DOMElement | null>(null);

	useInput((input, key) => {
		if (!key.ctrl) return;
		switch (input) {
			case 'p': {
				player.toggle();
				break;
			}

			case 's': {
				player.changeSpeed();
				break;
			}

			case 'b': {
				player.skip(-SKIP_SECONDS);
				break;
			}

			case 'f': {
				player.skip(SKIP_SECONDS);
				break;
			}

			case 'x': {
				player.close();
				break;
			}

			default: {
				break;
			}
		}
	});

	useMouse(
		useCallback(
			event => {
				if (event.name !== 'left-press') return false;
				/** How far from the start of an element, from 0 to 1 */
				const getPoint = (node: DOMElement | undefined) => {
					if (!node) return undefined;
					const {x, y, width} = measureAbsoluteLayout(node);
					const column = event.col - 1 - x;
					return event.row - 1 === y && column >= 0 && column < width
						? column / width
						: undefined;
				};

				const point = getPoint(waveRef.current ?? undefined);
				if (point !== undefined) {
					player.moveTo(point);
				} else if (getPoint(speedRef.current ?? undefined) !== undefined) {
					player.changeSpeed();
				} else if (getPoint(barRef.current ?? undefined) === undefined) {
					return false;
				} else {
					player.toggle();
				}

				return true;
			},
			[player],
		),
		{isActive: playback !== undefined},
	);

	if (!playback) return null;

	const {message, isPlaying} = playback;
	const name = `${isPlaying ? '▶' : '⏸'} ${truncateText(getSenderName(message), 20, '…')}`;
	const waveWidth = columns < MIN_COLUMNS ? 0 : getWaveWidth(columns);
	const time = formatVoiceTime(message, playback);
	const speed = `${playback.speed}x`;
	const taken = [name, time, speed].map(text => stringWidth(text) + GAP);
	const hints: KeyHint[] = [
		['^P', isPlaying ? 'pause' : 'play'],
		['^S', 'speed'],
		['^B/^F', `±${SKIP_SECONDS}s`],
		['^X', 'close'],
	];

	return (
		<Box
			ref={barRef}
			width="100%"
			height={1}
			flexShrink={0}
			columnGap={GAP}
			paddingLeft={isCompact ? 0 : 1}
			paddingRight={1}
		>
			<Box flexShrink={1} minWidth={1}>
				<Text color={isPlaying ? 'cyan' : undefined} wrap="truncate">
					{name}
				</Text>
			</Box>
			{waveWidth > 0 && (
				<Box ref={waveRef} flexShrink={0}>
					<Waveform
						samples={message.waveform}
						width={waveWidth}
						progress={getVoiceProgress(playback)}
					/>
				</Box>
			)}
			<Box flexShrink={0}>
				<Text>{time}</Text>
			</Box>
			<Box ref={speedRef} flexShrink={0}>
				<Text>{speed}</Text>
			</Box>
			<HintRow
				isAtEnd
				hints={hints}
				space={
					columns -
					2 -
					waveWidth -
					GAP -
					taken.reduce((total, width) => total + width, 0)
				}
			/>
		</Box>
	);
}
