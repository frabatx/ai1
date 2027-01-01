import {PassThrough} from 'node:stream';
import type {
	Call,
	CallManager,
	IncomingCall,
	ReceivedVideoFrame,
	RelayChannel,
	RelayDialer,
	RelayEvents,
} from 'baileys-voip';
import {
	relayEndpoint,
	type CallEvent,
	type CallInput,
} from '../call-protocol.js';

type Link = {
	events: RelayEvents;
	open: () => void;
	fail: () => void;
};

/** The restricted process owns the call keys. Only the foreground app can
 * open a native relay channel or supply camera and microphone samples. */
export class MediaCall {
	public readonly id: number;
	private readonly tell: (event: CallEvent) => void;
	private readonly links = new Map<number, Link>();
	private readonly mic = new PassThrough();
	private readonly camera = new PassThrough();
	private lastRelay = 0;
	private stopped = false;
	private connected = false;
	private call?: Call;

	constructor(id: number, tell: (event: CallEvent) => void) {
		this.id = id;
		this.tell = tell;
	}

	public async start(
		manager: CallManager,
		target: string | {offer: IncomingCall; video: boolean},
	): Promise<void> {
		try {
			const voip = await import('baileys-voip');
			if (this.stopped) return;
			const withVideo = typeof target === 'string' || target.video;
			const call =
				typeof target === 'string'
					? await manager.place(target, {video: true, fps: 15})
					: await target.offer.accept({video: target.video, fps: 15});
			if (this.stopped) {
				await call.hangup();
				return;
			}

			this.call = call;
			call.once('ended', this.stop);
			call.on('error', this.stop);
			if (call.status === voip.CallStatus.Ended) {
				this.stop();
				return;
			}

			if (typeof target === 'string') this.tell({kind: 'ringing'});
			const active = () => {
				if (this.stopped || this.connected) return;
				this.connected = true;
				const audio = voip.createAudioPlayer();
				const video = withVideo ? voip.createVideoPlayer() : undefined;
				audio.on('error', this.stop);
				video?.on('error', this.stop);
				call.subscribe(audio);
				if (video) call.subscribe(video);
				audio.play(
					voip.createAudioResource(this.mic, {inputType: voip.StreamType.Raw}),
				);
				video?.play(
					voip.createVideoResource(this.camera, {
						inputType: voip.VideoStreamType.H264,
						width: 640,
						height: 480,
						fps: 15,
					}),
				);
				const stream = call.receiver.subscribe();
				stream.on('error', this.stop);
				stream.on('data', (data: Uint8Array) => {
					if (!this.stopped)
						this.tell({kind: 'audio', data: new Uint8Array(data)});
				});
				if (withVideo)
					call.videoReceiver.on(
						'frame',
						({data, orientation}: ReceivedVideoFrame) => {
							if (this.stopped || data.length > 2 * 1024 * 1024) return;
							const rotation =
								orientation === 90 || orientation === 180 || orientation === 270
									? orientation
									: 0;
							this.tell({kind: 'video', data: new Uint8Array(data), rotation});
						},
					);
				this.tell({kind: 'connected'});
			};

			if (call.status === voip.CallStatus.Active) active();
			else
				call.once('active', () => {
					try {
						active();
					} catch {
						this.stop();
					}
				});
		} catch {
			this.stop();
		}
	}

	public receive(event: CallInput): void {
		if (this.stopped) return;
		switch (event.kind) {
			case 'stop': {
				this.stop();
				break;
			}

			case 'mute': {
				void this.call?.setMuted(event.muted).catch(this.stop);
				break;
			}

			case 'audio':
			case 'video': {
				if (this.connected) {
					const input = event.kind === 'audio' ? this.mic : this.camera;
					if (input.writableLength > 512 * 1024) this.stop();
					else input.write(event.data);
				}

				break;
			}

			case 'packet': {
				this.links.get(event.relay)?.events.onPacket(event.data);
				break;
			}

			case 'open': {
				this.links.get(event.relay)?.open();
				break;
			}

			case 'close': {
				const link = this.links.get(event.relay);
				this.links.delete(event.relay);
				link?.fail();
				break;
			}

			case 'answer':
			case 'start': {
				break;
			}
		}
	}

	public readonly dial: RelayDialer = async (endpoint, events) => {
		const target = relayEndpoint.parse(endpoint);
		if (this.stopped || this.lastRelay >= 64 || this.links.size >= 8)
			throw new Error('Relay unavailable');
		const relay = ++this.lastRelay;
		return new Promise<RelayChannel>((resolve, reject) => {
			let ready = false;
			this.links.set(relay, {
				events,
				open: () => {
					ready = true;
					resolve({
						send: data => {
							if (this.links.has(relay))
								this.tell({kind: 'packet', relay, data: new Uint8Array(data)});
						},
						close: () => {
							if (this.links.delete(relay)) this.tell({kind: 'close', relay});
						},
					});
				},
				fail() {
					if (ready) events.onClose();
					else reject(new Error('Relay unavailable'));
				},
			});
			this.tell({kind: 'dial', relay, endpoint: target});
		});
	};

	private readonly stop = () => {
		if (this.stopped) return;
		this.stopped = true;
		this.mic.end();
		this.camera.end();
		this.tell({kind: 'ended'});
		for (const link of this.links.values()) link.fail();
		this.links.clear();
		void this.call?.hangup().catch(() => undefined);
	};
}
