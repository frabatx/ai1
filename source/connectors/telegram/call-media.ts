import {fork} from 'node:child_process';
import type {AuthParams, DhConfig, Protocol, RTCServer} from 'ntgcalls';
import type {CallContext, CallFrame} from '../../chat/video-call.js';
import {findAppFile} from '../../utils/app-files.js';

export type MediaCommand =
	| {
			kind: 'init';
			uid: bigint;
			config: DhConfig;
			video: boolean;
			incomingHash?: Uint8Array;
	  }
	| {kind: 'exchange'; data: Uint8Array; fingerprint: bigint}
	| {
			kind: 'connect';
			servers: RTCServer[];
			versions: string[];
			parameters: string;
	  }
	| {kind: 'mute'; muted: boolean}
	| {kind: 'signal'; data: Uint8Array};
export type MediaRequest = {id: number; command: MediaCommand};
export type MediaEvent =
	| {kind: 'answer'; id: number; value: unknown}
	| {kind: 'signal'; data: Uint8Array}
	| {kind: 'picture'; frame: CallFrame}
	| {kind: 'connected' | 'ended'};

type MediaOptions = Pick<
	CallContext,
	'signal' | 'picture' | 'end' | 'controls'
> & {
	connected: () => void;
	forward: (data: Uint8Array) => void;
};

/** Native callbacks can keep Node alive even after stop(). Give each call
 * a process of its own. It never needs the account or the session. */
export function createMedia(options: MediaOptions) {
	const {signal} = options;
	signal.throwIfAborted();
	const child = fork(findAppFile('connectors/telegram/call-worker'), [], {
		stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
		serialization: 'advanced',
		execArgv: [],
	});
	const pending = new Map<
		number,
		{resolve: (value: unknown) => void; reject: (error: Error) => void}
	>();
	let lastId = 0;
	const stop = () => {
		child.kill('SIGKILL');
		for (const {reject} of pending.values()) reject(new Error('Call stopped'));
		pending.clear();
	};

	signal.addEventListener('abort', stop, {once: true});
	const fail = () => {
		if (!signal.aborted)
			options.end('Telegram call ended. Check audio and video devices.');
	};

	child.once('exit', fail);
	child.on('error', fail);
	child.on('message', (event: MediaEvent) => {
		if (signal.aborted) return;
		switch (event.kind) {
			case 'answer': {
				pending.get(event.id)?.resolve(event.value);
				pending.delete(event.id);
				break;
			}

			case 'signal': {
				options.forward(event.data);
				break;
			}

			case 'picture': {
				options.picture(event.frame);
				break;
			}

			case 'connected': {
				options.connected();
				break;
			}

			case 'ended': {
				options.end();
				break;
			}
		}
	});
	const ask = async <T = void>(command: MediaCommand): Promise<T> => {
		signal.throwIfAborted();
		const id = ++lastId;
		return new Promise<T>((resolve, reject) => {
			pending.set(id, {
				resolve(value) {
					resolve(value as T);
				},
				reject,
			});
			child.send({id, command} satisfies MediaRequest, error => {
				if (error) fail();
			});
		});
	};

	options.controls(async muted => ask({kind: 'mute', muted}));
	return {
		init: async (
			uid: bigint,
			config: DhConfig,
			video = true,
			incomingHash?: Uint8Array,
		) =>
			ask<{protocol: Protocol; gAHash: Uint8Array}>({
				kind: 'init',
				uid,
				config,
				video,
				incomingHash,
			}),
		exchange: async (data: Uint8Array, fingerprint = 0n) =>
			ask<AuthParams>({kind: 'exchange', data, fingerprint}),
		connect: async (
			servers: RTCServer[],
			versions: string[],
			parameters: string,
		) => ask({kind: 'connect', servers, versions, parameters}),
		forward: async (data: Uint8Array) => ask({kind: 'signal', data}),
	};
}
