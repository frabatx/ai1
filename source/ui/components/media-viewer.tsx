import {Buffer} from 'node:buffer';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Box, Text, useInput, useStdout, useWindowSize} from 'ink';
import open from 'open';
import Image, {useTerminalInfo, type ImageProtocolName} from 'ink-picture';
import {isOwnRef} from '../../chat/chat-updates.js';
import type {ViewerItem} from '../../chat/viewable.js';
import {
	clearFrames,
	encodeFrame,
	getVideoLayout,
	startPlayback,
} from '../../media/video-player.js';
import {noBrowserMessage} from '../../utils/error-text.js';
import {createContextualLogger} from '../../utils/logger.js';
import type {MediaDownload} from '../../media/media-download.js';
import {useHub} from '../context/hub-context.js';
import {usePhotoFile} from '../hooks/use-photo-file.js';
import FullScreen from './full-screen.js';

type MediaViewerProperties = {
	readonly item: ViewerItem;
	readonly protocol?: ImageProtocolName;
	readonly hasSound: boolean;
	readonly onClose: () => void;
};

const logger = createContextualLogger('MediaViewer');
const SEEK_SECONDS = 5;

const formatPosition = (seconds: number) =>
	`${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Shows a photo, or plays a video, on the whole screen. */
export default function MediaViewer({
	item,
	protocol,
	hasSound: initialHasSound,
	onClose,
}: MediaViewerProperties) {
	const {columns, rows} = useWindowSize();
	const {stdout} = useStdout();
	const terminal = useTerminalInfo();
	const isPlayable = item.kind === 'video';
	const hub = useHub();
	const isNowhereElse = item.isEphemeral === true || isOwnRef(item.file.ref);
	const webAddress = isNowhereElse ? undefined : hub.getWebAddress(item.file);
	// What disappears is already here, and must not stay among the others
	const given = useMemo(() => item.data && Buffer.from(item.data), [item]);
	const photo = usePhotoFile(isPlayable || given ? undefined : item.file);
	const canPlay = terminal.supportsKittyGraphics;

	const [playback, setPlayback] = useState({
		isPlaying: isPlayable && canPlay,
		// Goes up to start again from positionRef
		seekCount: 0,
	});
	const [hasSound, setHasSound] = useState(initialHasSound);
	const [seconds, setSeconds] = useState(0);
	const [error, setError] = useState<string | undefined>(undefined);
	const positionRef = useRef(0);
	const frameNumberRef = useRef(0);
	const downloadRef = useRef<MediaDownload | undefined>(undefined);
	const forgetDownload = useCallback(() => {
		downloadRef.current?.stop();
		downloadRef.current = undefined;
	}, []);

	// One row for the title, one for the keys, one left free by FullScreen
	const areaRows = Math.max(1, rows - 3);
	const layout = useMemo(
		() =>
			getVideoLayout(item.file, {
				row: 2,
				column: 1,
				rows: areaRows,
				columns,
				cellWidth: terminal.cellWidth,
				cellHeight: terminal.cellHeight,
			}),
		[item, areaRows, columns, terminal.cellWidth, terminal.cellHeight],
	);

	const seek = useCallback((position: number, isPlaying: boolean) => {
		positionRef.current = Math.max(0, position);
		setSeconds(Math.floor(positionRef.current));
		setError(undefined);
		setPlayback(previous => ({isPlaying, seekCount: previous.seekCount + 1}));
	}, []);

	useEffect(() => {
		if (!playback.isPlaying) return;

		// Once for the whole time it is on screen
		downloadRef.current ??= item.download ?? hub.download(item.file);
		return startPlayback({
			media: downloadRef.current,
			size: {width: layout.pixelWidth, height: layout.pixelHeight},
			hasSound,
			// Changing the size of the window or the sound goes on from here
			startAt: positionRef.current,
			async onFrame(frame) {
				const data = encodeFrame(frame, layout, frameNumberRef.current++);
				await new Promise<void>(resolve => {
					stdout.write(data, () => {
						resolve();
					});
				});
			},
			onProgress(position) {
				positionRef.current = position;
				setSeconds(Math.floor(position));
			},
			onEnd() {
				if (item.isEphemeral) {
					onClose();
				} else {
					seek(0, false);
				}
			},
			onError(message) {
				logger.error('Playback failed');
				// Playing it again starts over
				forgetDownload();
				seek(0, false);
				setError(message);
			},
		});
	}, [
		hub,
		item,
		layout,
		playback,
		hasSound,
		stdout,
		onClose,
		seek,
		forgetDownload,
	]);

	useEffect(() => forgetDownload, [item, forgetDownload]);

	useEffect(
		() => () => {
			if (item.kind === 'video') {
				stdout.write(clearFrames);
			}
		},
		[item.kind, stdout],
	);

	useInput((input, key) => {
		if (key.escape || input === 'q') {
			onClose();
		} else if (input === 'o' && webAddress) {
			open(webAddress).catch(() => {
				setError(noBrowserMessage);
			});
		} else if (!isPlayable || !canPlay) {
			// The keys below only make sense for something that plays
		} else if (input === ' ') {
			seek(positionRef.current, !playback.isPlaying);
		} else if (input === 'm') {
			setHasSound(previous => !previous);
		} else if (item.isEphemeral) {
			// Going back would be a second viewing
		} else if (key.leftArrow) {
			seek(positionRef.current - SEEK_SECONDS, playback.isPlaying);
		} else if (key.rightArrow) {
			seek(positionRef.current + SEEK_SECONDS, playback.isPlaying);
		}
	});

	const picture = given ?? photo.data;
	const problem = error ?? photo.problem;
	const keys = [
		isPlayable && canPlay
			? `${playback.isPlaying ? '▶' : '⏸'} ${formatPosition(seconds)}   Space ${
					playback.isPlaying ? 'pause' : 'play'
				}`
			: undefined,
		isPlayable && canPlay && !item.isEphemeral
			? `←→ ${SEEK_SECONDS} seconds`
			: undefined,
		isPlayable && canPlay ? `m ${hasSound ? 'mute' : 'unmute'}` : undefined,
		webAddress && 'o open in browser',
		'Esc close',
	]
		.filter(Boolean)
		.join('   ');

	return (
		<FullScreen>
			<Box flexDirection="column" width="100%" height="100%">
				<Box paddingX={1} height={1} flexShrink={0}>
					<Text bold color="magenta">
						{item.title}
					</Text>
				</Box>
				<Box
					height={areaRows}
					width="100%"
					flexShrink={0}
					alignItems="center"
					justifyContent="center"
				>
					{problem ? (
						<Text color="red">{problem}</Text>
					) : picture ? (
						<Image
							src={picture}
							width={columns}
							height={areaRows}
							objectFit="contain"
							alt="Loading..."
							protocol={{full: protocol}}
						/>
					) : canPlay ? null : (
						<Text dimColor>
							{isPlayable ? 'This terminal cannot show videos.' : 'Loading...'}
						</Text>
					)}
				</Box>
				<Box paddingX={1} height={1} flexShrink={0}>
					<Text dimColor wrap="truncate">
						{keys}
					</Text>
				</Box>
			</Box>
		</FullScreen>
	);
}
