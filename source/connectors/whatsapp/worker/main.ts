import process from 'node:process';
import type {AccountChange, AppMessage, WorkerMessage} from '../protocol.js';
import type {Engine} from './engine.js';
import {guardNetwork} from './network.js';
import {Problem} from './problem.js';

/**
 * Where the process that talks to WhatsApp starts. It can only read its own code
 * and reach the servers of WhatsApp: everything else goes through the messages
 * it exchanges with the app.
 *
 * Nothing here can import the library, not even through another file: it would
 * start before the checks.
 */

guardNetwork();

// Without the app there is nobody to do anything for
process.on('disconnect', () => {
	process.exit();
});
// The app starts it again: going on could write the wrong keys
process.on('uncaughtException', () => {
	process.exit(1);
});
// Only now: from the start, the library finds the network already guarded
const {Engine: LoadedEngine} = await import('./engine.js');
// The library leaves behind some requests that fail when the connection drops
process.on('unhandledRejection', () => undefined);

const send = async (message: WorkerMessage): Promise<void> =>
	new Promise(resolve => {
		process.send!(message, () => {
			resolve();
		});
	});

/** Only which problem it is: the text of an error could say who and what */
const getCode = (error: unknown) =>
	error instanceof Problem ? error.code : 'failed';

const {OutgoingCall} = await import('./video-call.js');
let video: InstanceType<typeof OutgoingCall> | undefined;
let engine: Engine | undefined;
let lastSaveId = 0;
const saving = new Map<number, (isSaved: boolean) => void>();
const downloads = new Map<number, AsyncGenerator<Uint8Array>>();

const save = async (change: AccountChange): Promise<void> => {
	const id = ++lastSaveId;
	const isSaved = await new Promise<boolean>(resolve => {
		saving.set(id, resolve);
		void send({type: 'save', id, change});
	});
	saving.delete(id);
	if (!isSaved) throw new Error('Not saved');
};

async function answer({
	id,
	method,
	values,
}: Extract<AppMessage, {type: 'call'}>): Promise<void> {
	try {
		if (!engine) throw new Problem('not-connected');
		const value: unknown = await Reflect.apply(engine[method], engine, values);
		await send({type: 'answer', id, value});
	} catch (error) {
		await send({type: 'failure', id, code: getCode(error)});
	}
}

async function download(id: number, ref: string): Promise<void> {
	try {
		if (!engine) throw new Problem('not-connected');
		const pieces = engine.download(ref);
		downloads.set(id, pieces);
		for await (const piece of pieces) {
			await send({type: 'piece', id, data: new Uint8Array(piece)});
		}

		await send({type: 'end', id});
	} catch (error) {
		await send({type: 'end', id, code: getCode(error)});
	} finally {
		downloads.delete(id);
	}
}

process.on('message', (message: AppMessage) => {
	switch (message.type) {
		case 'ping': {
			// A local check only. No account or network is needed to answer it.
			void send({type: 'pong'});
			return;
		}

		case 'start': {
			engine = new LoadedEngine({
				account: message.account,
				save,
				tell(news) {
					void send(news);
				},
			});
			engine.start();
			return;
		}

		case 'video': {
			const {event, id} = message;
			if (event.kind === 'start') {
				const target = engine?.callTarget(event.threadId);
				if (!target || video) {
					void send({type: 'video', id, event: {kind: 'ended'}});
					return;
				}

				let queued = 0;
				video = new OutgoingCall(id, reply => {
					if ('data' in reply) {
						if (queued > 2 * 1024 * 1024) {
							if (video?.id === id) video.receive({kind: 'stop'});
							return;
						}

						queued += reply.data.byteLength;
						void send({type: 'video', id, event: reply}).then(() => {
							queued -= reply.data.byteLength;
						});
						return;
					}

					if (reply.kind === 'ended' && video?.id === id) video = undefined;
					void send({type: 'video', id, event: reply});
				});
				void video.start(target);
			} else if (video?.id === id) video.receive(event);
			return;
		}

		case 'call': {
			void answer(message);
			return;
		}

		case 'saved': {
			saving.get(message.id)?.(message.isSaved);
			return;
		}

		case 'download': {
			void download(message.id, message.ref);
			return;
		}

		case 'stop': {
			void downloads.get(message.id)?.return(undefined);
		}
	}
});

void send({type: 'ready'});
