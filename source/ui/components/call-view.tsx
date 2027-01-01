import React, {useEffect, useRef, useState} from 'react';
import {Box, Text, useInput, useStdout, useWindowSize} from 'ink';
import {useTerminalInfo} from 'ink-picture';
import type {CallContext, CallPhase, VideoCall} from '../../chat/video-call.js';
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
	const simulated = plan.kind === 'native' && plan.simulated;
	const incoming = plan.kind === 'incoming';
	const [camera, setCamera] = useState(false);
	const [mirroring, setMirroring] = useState(false);

	useEffect(() => {
		if (!incoming || controller.current) return;
		const withdraw = () => {
			if (!controller.current) onClose();
		};

		if (!plan.available) withdraw();
		plan.signal.addEventListener('abort', withdraw, {once: true});
		return () => {
			plan.signal.removeEventListener('abort', withdraw);
		};
	}, [plan, incoming, onClose]);

	useEffect(
		() => () => {
			controller.current?.abort();
			if (kitty && controller.current) stdout.write(clearFrames);
		},
		[stdout, kitty],
	);

	const begin = (video: boolean, mirror = false) => {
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
		setCamera(video);
		setMirroring(mirror);
		if (plan.kind === 'external' && !mirror) {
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

		const start =
			plan.kind === 'native'
				? plan.start
				: plan.kind === 'incoming'
					? async (context: CallContext) => plan.answer(context, video)
					: plan.mirror;
		if (!start) {
			end();
			return;
		}

		let next = 0;
		let frame = 0;
		const timeout = setTimeout(
			() => {
				end(mirror ? 'Preview timed out' : 'No answer or connection timed out');
			},
			mirror ? 180_000 : 60_000,
		);
		signal.addEventListener(
			'abort',
			() => {
				clearTimeout(timeout);
			},
			{once: true},
		);
		void start({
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
		}).catch(() => {
			end(
				mirror
					? 'Could not open the local preview.'
					: 'Call failed. Check your connection and device permissions.',
			);
		});
	};

	useInput((input, key) => {
		if (key.escape || input === 'q') {
			if (incoming && !controller.current) plan.cancel();
			controller.current?.abort();
			onClose();
			return;
		}

		if (key.ctrl || key.meta || result || controller.current?.signal.aborted)
			return;
		if (!controller.current) {
			if (incoming) {
				if (input === 'a') begin(false);
				if (input === 'v' && plan.video) begin(true);
				if (input === 'd') {
					const closing = new AbortController();
					controller.current = closing;
					setResult('Declining…');
					void plan.decline().then(
						() => {
							if (!closing.signal.aborted) onClose();
						},
						() => {
							if (!closing.signal.aborted)
								setResult('Could not decline the call.');
						},
					);
				}
			} else if (external) {
				if (input === 'o') begin(false);
				if (input === 'b' && plan.mirror) begin(false, true);
			} else if (input === 'c') begin(true);
			return;
		}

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
			? plan.mirror
				? 'Open Direct or show a browser tab here. Use the browser to answer and hang up.'
				: 'Check your account and start the call in the browser.'
			: incoming
				? plan.video
					? 'Answer with microphone only or with camera and microphone?'
					: 'Answer with your microphone? The camera stays off.'
				: 'Start a video call using your camera, microphone and speakers? Headphones recommended.';
	const actions = incoming
		? 'a audio   ' + (plan.video ? 'v video   ' : '') + 'd decline   Esc ignore'
		: external
			? 'o open chat   ' + (plan.mirror ? 'b show here   ' : '') + 'Esc cancel'
			: 'c call   Esc cancel';
	const active = mirroring
		? 'Esc stop preview · Hang up in the browser'
		: external
			? 'Esc close'
			: (phase === 'Connected' ? 'm mute / unmute   ' : '') + 'Esc hang up';
	const device = simulated ? 'Demo' : camera ? 'Camera + mic' : 'Mic only';
	const state = mirroring
		? phase === 'Connected'
			? 'Browser preview · Audio in browser'
			: 'Select the call tab in the browser'
		: external
			? 'Opening…'
			: phase + ' · ' + device + ' · ' + (muted ? 'Muted' : 'Unmuted');
	return (
		<FullScreen>
			<Box flexDirection="column" width="100%" height="100%">
				<Text bold color="cyan" wrap="truncate">
					{title} · {service} · {incoming ? 'Incoming ' : ''}
					{incoming && !plan.video ? 'Voice call' : 'Video call'}
				</Text>
				<Text color="green">{result ? 'Ended' : phase ? state : 'Ready'}</Text>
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
					{result ? 'Esc close' : phase ? active : actions}
				</Text>
			</Box>
		</FullScreen>
	);
}
