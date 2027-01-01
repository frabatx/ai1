import {BlockList} from 'node:net';
import type {
	createNodeDatachannelDialer,
	RelayChannel,
	RelayDialer,
} from 'baileys-voip';
import type {CallContext} from '../../chat/video-call.js';
import {openDevices} from '../../media/call-devices.js';
import type {CallEvent, CallTarget} from './call-protocol.js';
import type {WorkerProcess} from './worker-process.js';

const excluded = new BlockList();
for (const [ip, bits] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 3],
] as const)
	excluded.addSubnet(ip, bits);

async function loadRelay(): Promise<RelayDialer> {
	// Load only the native transport here. The package root also loads Baileys,
	// which belongs in the restricted worker with the WhatsApp session.
	await import('node-datachannel');
	const url = new URL('relay/node.js', import.meta.resolve('baileys-voip'));
	const transport = (await import(url.href)) as {
		createNodeDatachannelDialer: typeof createNodeDatachannelDialer;
	};
	return transport.createNodeDatachannelDialer();
}

export async function startVideoCall(
	worker: Pick<WorkerProcess, 'startVideo'>,
	target: CallTarget,
	context: CallContext,
	load = loadRelay,
	capture = openDevices,
): Promise<void> {
	const {signal, end} = context;
	const dial = await load();
	signal.throwIfAborted();
	let connected = false;
	let muted = false;

	const video = typeof target === 'string' || target.video;
	const devices = await capture(
		context,
		(kind, data) => {
			if (connected && !signal.aborted && (kind === 'audio' ? !muted : video))
				send({kind, data});
		},
		video,
	);
	signal.throwIfAborted();
	const links = new Map<number, RelayChannel | undefined>();
	const close = (relay: number) => {
		const channel = links.get(relay);
		if (links.delete(relay)) {
			channel?.close();
			if (!signal.aborted) send({kind: 'close', relay});
		}
	};

	signal.addEventListener(
		'abort',
		() => {
			for (const id of links.keys()) close(id);
		},
		{once: true},
	);
	let lastRelay = 0;
	const connect = async ({
		relay,
		endpoint,
	}: Extract<CallEvent, {kind: 'dial'}>) => {
		if (relay <= lastRelay || links.size >= 8 || excluded.check(endpoint.ip)) {
			send({kind: 'close', relay});
			return;
		}

		lastRelay = relay;
		links.set(relay, undefined);
		try {
			const channel = await dial(endpoint, {
				onPacket(data) {
					if (links.has(relay)) send({kind: 'packet', relay, data});
				},
				onClose() {
					close(relay);
				},
			});
			if (!links.has(relay)) {
				channel.close();
				return;
			}

			links.set(relay, channel);
			send({kind: 'open', relay});
		} catch {
			close(relay);
		}
	};

	context.controls(async value => {
		muted = value;
		send({kind: 'mute', muted});
	});
	if (typeof target !== 'string') context.status('Connecting');
	const send = worker.startVideo(target, signal, event => {
		if (signal.aborted) return;
		switch (event.kind) {
			case 'dial': {
				void connect(event);
				break;
			}

			case 'packet': {
				try {
					links.get(event.relay)?.send(event.data);
				} catch {
					close(event.relay);
				}

				break;
			}

			case 'close': {
				close(event.relay);
				break;
			}

			case 'connected': {
				connected = true;
				context.status('Connected');
				break;
			}

			case 'ringing': {
				context.status('Ringing');
				break;
			}

			case 'audio': {
				if (connected) devices.audio(event.data);
				break;
			}

			case 'video': {
				if (connected && video) devices.video(event.data, event.rotation);
				break;
			}

			case 'ended': {
				end();
				break;
			}
		}
	});
}
