import {fork, type ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import process from 'node:process';
import {findAppFile} from '../../utils/app-files.js';
import type {CallEvent, CallInput, CallTarget} from './call-protocol.js';
import {WhatsAppError} from './problems.js';
import {
	getUploadTime,
	parseAnswer,
	parseWorkerMessage,
	type AppMessage,
	type MethodName,
	type OutgoingMedia,
	type ProblemCode,
	type SavedAccount,
	type WorkerMessage,
	type WorkerMethods,
} from './protocol.js';

const WORKER_NAME = 'connectors/whatsapp/worker/main';
/** The process gives up before, and knows better how it went */
const ANSWER_TIMEOUT_MS = 30_000;
/** Between a piece of a file and the next one */
const PIECE_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 10_000;

/** The code the process runs, which is all it can read */
export type WorkerCode = {
	readonly entry: string;
	readonly folders: readonly string[];
};

function findWorkerCode(): WorkerCode {
	const entry = findAppFile(WORKER_NAME);
	// Its pieces are anywhere in the folder of the app
	const end = WORKER_NAME.length + path.extname(entry).length;
	return {entry, folders: [entry.slice(0, -end)]};
}

/** The folder of the libraries, with those of the libraries themselves. */
export function findLibraries(): string {
	const library = createRequire(import.meta.url).resolve('baileys');
	const name = `${path.sep}node_modules${path.sep}`;
	const real = fs.realpathSync(library);
	return real.slice(0, real.lastIndexOf(name) + name.length - 1);
}

/** What says that the code is made of modules: Node looks for it going up. */
function findPackageFile(entry: string): string {
	let folder = path.dirname(entry);
	while (!fs.existsSync(path.join(folder, 'package.json'))) {
		const parent = path.dirname(folder);
		if (parent === folder) throw new Error('This is not a package');
		folder = parent;
	}

	return path.join(folder, 'package.json');
}

/** It can only read its own code: no files, no other programs. */
export function getPermissions({entry, folders}: WorkerCode): string[] {
	const readable = [...folders, findLibraries(), findPackageFile(entry)];
	return [
		'--permission',
		...readable.map(name => `--allow-fs-read=${name}`),
		// From Node 25 also the network has to be allowed
		...(process.allowedNodeEnvironmentFlags.has('--allow-net')
			? ['--allow-net']
			: []),
	];
}

export function startProcess(code: WorkerCode): ChildProcess {
	return fork(code.entry, [], {
		execArgv: getPermissions(code),
		// Nothing of who uses the app, nor what would change how Node works
		env: {},
		serialization: 'advanced',
		// What the library prints could say who writes and what
		stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
	});
}

type Waiting = {
	readonly method: MethodName;
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly timer: NodeJS.Timeout;
};

type Download = {
	readonly pieces: Uint8Array[];
	isOver: boolean;
	code?: ProblemCode;
	announce: () => void;
};

/** What it says that is not the answer to something asked */
export type WorkerNews = Exclude<
	WorkerMessage,
	{type: 'ready' | 'pong' | 'answer' | 'failure' | 'piece' | 'end' | 'video'}
>;

export type WorkerOptions = {
	/** The keys to give it, unless this computer is still to link */
	readonly account?: SavedAccount;
	readonly onNews: (news: WorkerNews) => void;
	/** Once, when it is no longer there. Not after `stop` */
	readonly onGone: () => void;
	readonly code?: WorkerCode;
	readonly start?: typeof startProcess;
};

/**
 * The process where the library that talks to WhatsApp runs, on its own: a
 * fault, or someone who gets in through it, does not reach the other chats, the
 * files or the keys of the other services.
 */
export class WorkerProcess {
	private readonly child: ChildProcess;
	private readonly options: WorkerOptions;
	private readonly waiting = new Map<number, Waiting>();
	private readonly downloads = new Map<number, Download>();
	/** Without an answer it is stuck: another one may do better */
	private readonly startTimer: NodeJS.Timeout;
	private probeTimer?: NodeJS.Timeout;
	/** Once it really is over */
	private readonly gone: Promise<void>;
	private video: {id: number; receive: (event: CallEvent) => void} | undefined;
	private lastId = 0;
	/** Nothing is asked to it anymore, and nothing it says counts */
	private isOver = false;
	private isStopped = false;
	private setGone!: () => void;

	constructor(options: WorkerOptions) {
		this.options = options;
		this.gone = new Promise(resolve => {
			this.setGone = resolve;
		});
		const {start = startProcess, code = findWorkerCode()} = options;
		this.child = start(code);
		this.startTimer = setTimeout(() => {
			this.fail();
		}, START_TIMEOUT_MS);
		this.child.on('message', value => {
			this.receive(value);
		});
		// It can still be there, or not even have started
		this.child.on('error', () => {
			this.fail();
			if (this.child.pid === undefined) this.end();
		});
		this.child.once('exit', () => {
			this.end();
		});
	}

	public decline(offerId: number): void {
		this.send({type: 'decline', offerId});
	}

	public startVideo(
		target: CallTarget,
		signal: AbortSignal,
		receive: (event: CallEvent) => void,
	): (event: CallInput) => void {
		signal.throwIfAborted();
		if (this.video !== undefined || this.isOver)
			throw new WhatsAppError('not-connected');
		const id = ++this.lastId;
		this.video = {id, receive};
		let queued = 0;
		const send = (event: CallInput) => {
			if (this.video?.id !== id) return;
			if ('data' in event) {
				if (queued > 1024 * 1024) {
					receive({kind: 'ended'});
					return;
				}

				queued += event.data.byteLength;
				this.send({type: 'video', id, event}, () => {
					queued -= event.data.byteLength;
				});
			} else this.send({type: 'video', id, event});
		};

		signal.addEventListener(
			'abort',
			() => {
				send({kind: 'stop'});
				if (this.video?.id === id) this.video = undefined;
			},
			{once: true},
		);
		send(
			typeof target === 'string'
				? {kind: 'start', threadId: target}
				: {kind: 'answer', ...target},
		);
		return send;
	}

	public async call<Name extends MethodName>(
		method: Name,
		...values: Parameters<WorkerMethods[Name]>
	): Promise<Awaited<ReturnType<WorkerMethods[Name]>>> {
		if (this.isOver) throw new WhatsAppError('not-connected');

		const id = ++this.lastId;
		// It asks where to upload, uploads and then sends
		const extraTime =
			method === 'sendMedia'
				? ANSWER_TIMEOUT_MS + getUploadTime(values[1] as OutgoingMedia)
				: 0;
		const answer = new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.waiting.delete(id);
				reject(this.getLoss(method));
				if (method === 'getThreads') this.probe();
			}, ANSWER_TIMEOUT_MS + extraTime);
			this.waiting.set(id, {method, resolve, reject, timer});
		});
		this.send({type: 'call', id, method, values});
		return (await answer) as Awaited<ReturnType<WorkerMethods[Name]>>;
	}

	/** Whether what it asked to keep is on the disk. */
	public confirm(id: number, isSaved: boolean): void {
		this.send({type: 'saved', id, isSaved});
	}

	/** The pieces of a file, as they come. */
	public async *download(
		ref: string,
		signal: AbortSignal,
	): AsyncGenerator<Uint8Array> {
		if (this.isOver) throw new WhatsAppError('not-connected');

		const id = ++this.lastId;
		const download: Download = {pieces: [], isOver: false, announce() {}};
		this.downloads.set(id, download);
		this.send({type: 'download', id, ref});
		const stop = () => {
			this.send({type: 'stop', id});
			this.endDownload(id);
		};

		signal.addEventListener('abort', stop, {once: true});
		try {
			for (;;) {
				const piece = download.pieces.shift();
				if (piece) {
					yield piece;
				} else if (download.isOver) {
					if (download.code) throw new WhatsAppError(download.code);
					return;
				} else {
					// eslint-disable-next-line no-await-in-loop -- one piece after the other
					await this.waitForPiece(download);
				}
			}
		} finally {
			signal.removeEventListener('abort', stop);
			this.downloads.delete(id);
			if (!download.isOver) this.send({type: 'stop', id});
		}
	}

	/**
	 * Ends it for good, whatever it is doing.
	 *
	 * @returns once it is no longer there, and another one can start
	 */
	public async stop(): Promise<void> {
		this.isStopped = true;
		this.fail();
		return this.gone;
	}

	private send(message: AppMessage, done: () => void = () => {}): void {
		if (this.isOver || !this.child.connected) return;
		// If it is no longer there, `exit` comes too
		this.child.send(message, done);
	}

	/** A slow phone is no reason to replace the process. Ask it locally first. */
	private probe(): void {
		if (this.probeTimer !== undefined || this.isOver) return;
		const started = Date.now();
		this.probeTimer = setTimeout(() => {
			this.probeTimer = undefined;
			// Both processes may have been asleep for most of the wait.
			if (Date.now() - started > PROBE_TIMEOUT_MS * 2) this.probe();
			else this.fail();
		}, PROBE_TIMEOUT_MS);
		this.send({type: 'ping'});
	}

	private receive(value: unknown): void {
		if (this.isOver) return;

		const message = parseWorkerMessage(value);
		// It does not do what it should: better without it
		if (!message) {
			this.fail();
			return;
		}

		// Even a late answer proves the worker can still process requests.
		clearTimeout(this.probeTimer);
		this.probeTimer = undefined;
		switch (message.type) {
			case 'pong': {
				return;
			}

			case 'ready': {
				clearTimeout(this.startTimer);
				this.send({type: 'start', account: this.options.account});
				return;
			}

			case 'answer': {
				this.settleCall(message.id, ({method, resolve, reject}) => {
					try {
						resolve(parseAnswer(method, message.value));
					} catch {
						// An invalid page can never be fixed by reopening the socket.
						// For sends the outcome is still uncertain.
						reject(
							method === 'getThreads' || method === 'getMessages'
								? new WhatsAppError('invalid-answer')
								: this.getLoss(method),
						);
					}
				});
				return;
			}

			case 'failure': {
				this.settleCall(message.id, ({reject}) => {
					reject(new WhatsAppError(message.code));
				});
				return;
			}

			case 'video': {
				if (this.video?.id === message.id) this.video.receive(message.event);
				return;
			}

			case 'piece': {
				const download = this.downloads.get(message.id);
				download?.pieces.push(message.data);
				download?.announce();
				return;
			}

			case 'end': {
				this.endDownload(message.id, message.code);
				return;
			}

			default: {
				this.options.onNews(message);
			}
		}
	}

	private settleCall(id: number, settle: (waiting: Waiting) => void): void {
		const waiting = this.waiting.get(id);
		// Nobody asked, or it came too late
		if (!waiting) return;
		clearTimeout(waiting.timer);
		this.waiting.delete(id);
		settle(waiting);
	}

	private endDownload(id: number, code?: ProblemCode): void {
		const download = this.downloads.get(id);
		if (!download) return;
		download.isOver = true;
		download.code = code;
		download.announce();
	}

	/** @throws if nothing comes for too long */
	private async waitForPiece(download: Download): Promise<void> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new WhatsAppError('not-told'));
			}, PIECE_TIMEOUT_MS);
			download.announce = () => {
				clearTimeout(timer);
				resolve();
			};
		});
	}

	/** What to say of something nobody will answer to anymore. */
	private getLoss(method: MethodName): WhatsAppError {
		const isSending = method === 'sendText' || method === 'sendMedia';
		return new WhatsAppError(isSending ? 'uncertain' : 'not-told');
	}

	/** Whoever waits for it is told at once, and `end` comes when it is over. */
	private fail(): void {
		if (this.isOver) return;
		this.isOver = true;
		this.settle();
		this.child.kill('SIGKILL');
	}

	/** Only now another one can start: two of them would use the same keys. */
	private end(): void {
		this.isOver = true;
		this.settle();
		this.setGone();
		if (this.isStopped) return;
		this.isStopped = true;
		this.options.onGone();
	}

	/** Nobody is left waiting for an answer that cannot come. */
	private settle(): void {
		clearTimeout(this.probeTimer);
		this.video?.receive({kind: 'ended'});
		this.video = undefined;
		clearTimeout(this.startTimer);
		for (const id of this.waiting.keys()) {
			this.settleCall(id, ({method, reject}) => {
				reject(this.getLoss(method));
			});
		}

		for (const id of this.downloads.keys()) {
			this.endDownload(id, 'not-connected');
		}
	}
}
