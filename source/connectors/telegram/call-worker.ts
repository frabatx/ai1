import {Buffer} from 'node:buffer';
import process from 'node:process';
import * as rtc from 'ntgcalls';
import type {MediaCommand, MediaEvent, MediaRequest} from './call-media.js';

rtc.setLogLevel(rtc.LogLevel.SILENT);
const engine = new rtc.NTgCalls();
const tell = (event: MediaEvent) => {
	process.send!(event);
};

let uid: bigint;
let drawing = false;
let nextFrame = 0;

process.on('disconnect', () => {
	// Native callback cleanup can hang during Node shutdown. Match the
	// parent's abort path if the parent disappeared without sending it.
	process.kill(process.pid, 'SIGKILL');
});
engine.onConnectionChange((id, {state}) => {
	if (id !== uid) return;
	if (state === rtc.ConnectionState.CONNECTED) tell({kind: 'connected'});
	else if (state !== rtc.ConnectionState.CONNECTING) tell({kind: 'ended'});
});
engine.onSignalingData((id, data) => {
	if (id === uid) tell({kind: 'signal', data});
});
engine.onFrames((id, mode, device, frames) => {
	if (
		id !== uid ||
		mode !== rtc.StreamMode.PLAYBACK ||
		device !== rtc.StreamDevice.CAMERA ||
		drawing ||
		performance.now() < nextFrame
	)
		return;
	const frame = frames.at(-1);
	if (!frame || frame.data.byteLength > 16 * 1024 * 1024) return;
	nextFrame = performance.now() + 75;
	drawing = true;
	process.send!(
		{
			kind: 'picture',
			frame: {...frame.frameData, pixels: frame.data},
		} satisfies MediaEvent,
		() => {
			drawing = false;
		},
	);
});

async function startDevices(withVideo: boolean) {
	const {
		camera: [camera],
		microphone: [microphone],
		speaker: [speaker],
	} = rtc.NTgCalls.getMediaDevices();
	if ((withVideo && !camera) || !microphone || !speaker)
		throw new Error('Missing device');
	const audio = (input: string) => ({
		mediaSource: rtc.MediaSource.DEVICE,
		input,
		channelCount: 1,
		sampleRate: 48_000,
		keepOpen: false,
	});
	const video = {width: 640, height: 480, fps: 15, keepOpen: false};
	const capture: rtc.MediaDescription = {
		microphone: audio(microphone.metadata),
	};
	const playback: rtc.MediaDescription = {microphone: audio(speaker.metadata)};
	if (withVideo && camera) {
		capture.camera = {
			...video,
			mediaSource: rtc.MediaSource.DEVICE,
			input: camera.metadata,
		};
		playback.camera = {
			...video,
			mediaSource: rtc.MediaSource.EXTERNAL,
			input: '',
		};
	}

	await engine.setStreamSources(uid, rtc.StreamMode.CAPTURE, capture);
	await engine.setStreamSources(uid, rtc.StreamMode.PLAYBACK, playback);
}

async function run(command: MediaCommand): Promise<unknown> {
	switch (command.kind) {
		case 'init': {
			uid = command.uid;
			await engine.createP2pCall(uid);
			await startDevices(command.video);
			const gAHash = await engine.initExchange(
				uid,
				command.config,
				command.incomingHash
					? Buffer.from(command.incomingHash)
					: Buffer.alloc(0),
			);
			return {gAHash, protocol: rtc.NTgCalls.getProtocol()};
		}

		case 'exchange': {
			return engine.exchangeKeys(
				uid,
				Buffer.from(command.data),
				command.fingerprint,
			);
		}

		case 'connect': {
			return engine.connectP2p(
				uid,
				command.servers,
				command.versions,
				false,
				command.parameters,
			);
		}

		case 'signal': {
			return engine.sendSignalingData(uid, Buffer.from(command.data));
		}

		case 'mute': {
			return command.muted ? engine.mute(uid) : engine.unmute(uid);
		}
	}
}

process.on('message', ({id, command}: MediaRequest) => {
	void run(command).then(
		value => {
			tell({kind: 'answer', id, value});
		},
		() => {
			tell({kind: 'ended'});
		},
	);
});
