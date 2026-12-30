/* eslint-disable @typescript-eslint/no-unsafe-call */

import type {ChildProcess} from 'node:child_process';
import {EventEmitter} from 'node:events';
import type {
	AppMessage,
	WorkerMessage,
} from '../source/connectors/whatsapp/protocol.js';
import type {startProcess} from '../source/connectors/whatsapp/worker-process.js';

/** The process that talks to WhatsApp, where the tests say what it does. */
// eslint-disable-next-line unicorn/prefer-event-target -- a real process is one
export class FakeProcess extends EventEmitter {
	/** Missing for one that could not even start */
	public pid: number | undefined = 1;
	public connected = true;
	public readonly received: AppMessage[] = [];
	public isKilled = false;
	/** Whether it takes a while to end, once it is told to */
	public isSlow = false;
	/** What it answers on its own to what is asked */
	public answers: Partial<Record<string, unknown>> = {finish: undefined};

	public send(message: AppMessage): void {
		// As between real processes: what is passed is a copy
		this.received.push(structuredClone(message));
		if (message.type !== 'call' || !(message.method in this.answers)) return;
		const value = this.answers[message.method];
		setImmediate(() => {
			this.say({type: 'answer', id: message.id, value});
		});
	}

	public kill(): void {
		this.isKilled = true;
		if (!this.isSlow) this.exit();
	}

	public exit(): void {
		if (!this.connected) return;
		this.connected = false;
		this.emit('exit');
	}

	public say(message: WorkerMessage | Record<string, unknown>): void {
		this.emit('message', structuredClone(message));
	}

	/** The last thing asked with a method */
	public getCall(method: string) {
		return this.received.findLast(
			message => message.type === 'call' && message.method === method,
		) as Extract<AppMessage, {type: 'call'}> | undefined;
	}
}

/** Starts fake processes, that are ready at once */
export function makeStarter() {
	const processes: FakeProcess[] = [];
	const start = (() => {
		const child = new FakeProcess();
		processes.push(child);
		setImmediate(() => {
			child.say({type: 'ready'});
		});
		return child as unknown as ChildProcess;
	}) satisfies typeof startProcess;
	return {
		processes,
		options: {start, code: {entry: 'made up', folders: []}},
		getLast: () => processes.at(-1)!,
	};
}

export async function until(
	hasHappened: () => boolean,
	timeout = 5000,
): Promise<void> {
	const end = Date.now() + timeout;
	while (!hasHappened()) {
		if (Date.now() > end) throw new Error('It did not happen');
		// eslint-disable-next-line no-await-in-loop -- it looks again
		await new Promise(resolve => {
			setTimeout(resolve, 5);
		});
	}
}
