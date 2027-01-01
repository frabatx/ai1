import React, {useEffect, useRef, useState} from 'react';
import {Box, Text, useInput, useStdout, useWindowSize} from 'ink';
import {useTerminalInfo} from 'ink-picture';
import type {CallPhase, VideoCall} from '../../chat/video-call.js';
import {drawCallFrame} from '../../media/call-frame.js';
import {clearFrames} from '../../media/video-player.js';
import FullScreen from './full-screen.js';

type Properties = {
	readonly plan: VideoCall;
	readonly service: string;
	readonly title: string;
	readonly onClose: () => void;
};

export default function CallView({plan, service, title, onClose}: Properties) {
	const {stdout} = useStdout();
	const {rows, columns} = useWindowSize();
	const {
		cellWidth,
		cellHeight,
		supportsKittyGraphics: kitty,
	} = useTerminalInfo();
	const area = useRef({
		row: 3,
		column: 1,
		rows: 1,
		columns,
		cellWidth,
		cellHeight,
	});
	area.current = {
		...area.current,
		rows: Math.max(1, rows - 5),
		columns,
		cellWidth,
		cellHeight,
	};
	const [phase, setPhase] = useState<CallPhase>();
	const [picture, setPicture] = useState('');
	const [result, setResult] = useState('');
	const [muted, setMuted] = useState(false);
	const [busy, setBusy] = useState(false);
	const control = useRef<((value: boolean) => Promise<void>) | undefined>(
		undefined,
	);
	const controller = useRef<AbortController | undefined>(undefined);
	const external = plan.kind === 'external';
	const simulated = !external && plan.simulated;

	useEffect(
		() => () => {
			controller.current?.abort();
			if (kitty && controller.current) stdout.write(clearFrames);
		},
		[stdout, kitty],
	);

	const begin = () => {
		if (controller.current) return;
		const active = new AbortController();
		controller.current = active;
		const {signal} = active;
		const end = (reason = 'Call ended') => {
			if (signal.aborted) return;
			active.abort();
			if (kitty) stdout.write(clearFrames);
			setPicture('');
			setResult(reason);
		};

		setPhase('Preparing');
		if (plan.kind === 'external') {
			void plan.open().then(
				() => {
					if (!signal.aborted) onClose();
				},
				() => {
					end('Could not open the conversation in your browser');
				},
			);
			return;
		}

		let next = 0;
		let frame = 0;
		const timeout = setTimeout(() => {
			end('No answer or connection timed out');
		}, 60_000);
		signal.addEventListener(
			'abort',
			() => {
				clearTimeout(timeout);
			},
			{once: true},
		);
		void plan
			.start({
				signal,
				end,
				controls(mute) {
					control.current = mute;
				},
				status(value) {
					if (signal.aborted) return;
					if (value === 'Connected') clearTimeout(timeout);
					setPhase(value);
				},
				picture(value) {
					if (
						signal.aborted ||
						performance.now() < next ||
						stdout.writableNeedDrain
					)
						return;
					next = performance.now() + (kitty ? 80 : 155);
					const image = drawCallFrame(value, area.current, kitty, frame);
					if (!image) return;
					frame++;
					if (kitty) stdout.write(image);
					else setPicture(image);
				},
			})
			.catch(() => {
				end(
					'Call failed. Check your connection and camera and microphone permissions.',
				);
			});
	};

	useInput((input, key) => {
		if (key.escape || input === 'q') {
			controller.current?.abort();
			onClose();
			return;
		}

		if (key.ctrl || key.meta || result || controller.current?.signal.aborted)
			return;
		if (input === (external ? 'o' : 'c')) begin();
		if (input === 'm' && phase === 'Connected' && control.current && !busy) {
			setBusy(true);
			void control
				.current(!muted)
				.then(
					() => {
						setMuted(!muted);
					},
					() => {
						controller.current?.abort();
						if (kitty) stdout.write(clearFrames);
						setPicture('');
						setResult('Could not switch microphone. Call ended.');
					},
				)
				.finally(() => {
					setBusy(false);
				});
		}
	});

	const instructions = simulated
		? 'Demo only. No camera, microphone or network.'
		: external
			? 'Open the official conversation, check the account and click the video icon.'
			: 'Start a video call using your camera, microphone and speakers? Headphones recommended.';
	return (
		<FullScreen>
			<Box flexDirection="column" width="100%" height="100%">
				<Text bold color="cyan" wrap="truncate">
					{title} · {service} · Video call
				</Text>
				<Text color="green">
					{result
						? 'Ended'
						: phase
							? external
								? 'Opening…'
								: `${phase} · ${simulated ? 'Demo' : 'Camera + mic'} · ${muted ? 'Muted' : 'Unmuted'}`
							: 'Ready'}
				</Text>
				<Box
					flexGrow={1}
					flexShrink={1}
					alignItems="center"
					justifyContent="center"
					overflow="hidden"
				>
					<Text>{result || (phase ? picture : instructions)}</Text>
				</Box>
				<Text color="yellow">
					{result
						? 'Esc close'
						: phase
							? external
								? 'Esc close'
								: `${phase === 'Connected' ? 'm mute / unmute   ' : ''}Esc hang up`
							: `${external ? 'o open chat' : 'c call'}   Esc cancel`}
				</Text>
			</Box>
		</FullScreen>
	);
}
