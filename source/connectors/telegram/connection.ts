import type {PeersIndex, tl} from '@mtcute/core';
import type {BaseTelegramClient} from '@mtcute/core/client.js';
import type {ConnectionStatus} from '../../chat/connector.js';
import {getErrorText, isConnectionProblem} from '../../utils/error-text.js';
import {createContextualLogger} from '../../utils/logger.js';
import {explain, loginAgainMessage, NotConnectedError} from './errors.js';

/** The other services do not wait for this one longer: it goes on on its own */
const MAX_OPENING_MS = 8000;
const CHECK_EVERY_MS = 10_000;
// The timer runs this late only if the computer was asleep
const SLEEP_GAP_MS = 30_000;

export type ConnectionHandlers = {
	readonly onStatus: (status: ConnectionStatus, reason?: string) => void;
	/** Everything that happens, once and in order */
	readonly onUpdate: (update: tl.TypeUpdate, peers: PeersIndex) => void;
	/** The first time there is a connection, before saying so */
	readonly onStart: () => Promise<void>;
};

/** The live connection: it opens again on its own, and asks what was missed. */
export class TelegramConnection {
	private status: ConnectionStatus = 'disconnected';
	/** Whether something can be asked, also while asking what was missed */
	private isUp = false;
	private isStarted = false;
	/** Whether it is up but what happens does not come, and has to be asked */
	private isStartLost = false;
	/** Whether something may have happened without being told */
	private isBehind = false;
	private isClosed = false;
	/** Whether nobody waited for it: then what comes before has to be asked */
	private isLate = false;
	private lastProblem: unknown;
	private timer: NodeJS.Timeout | undefined;
	private lastCheck = Date.now();
	private endOpening: (() => void) | undefined;
	private readonly library: BaseTelegramClient;
	private readonly handlers: ConnectionHandlers;
	private readonly maxOpeningMs: number;
	private readonly logger = createContextualLogger('TelegramConnection');

	constructor(
		library: BaseTelegramClient,
		handlers: ConnectionHandlers,
		maxOpeningMs = MAX_OPENING_MS,
	) {
		this.library = library;
		this.handlers = handlers;
		this.maxOpeningMs = maxOpeningMs;
		library.onRawUpdate.add(({update, peers}) => {
			handlers.onUpdate(update, peers);
		});
		library.onConnectionState.add(state => {
			this.handleState(state);
		});
		library.onError.add(error => {
			this.logger.error('Something went wrong in the library', error);
		});
	}

	/** Opens it. With a slow network it goes on later. */
	public async open(): Promise<void> {
		const opening = new Promise<void>(resolve => {
			this.endOpening = resolve;
		});
		const patience = setTimeout(() => this.endOpening?.(), this.maxOpeningMs);
		this.setStatus('connecting');
		this.watchSleep();
		this.library.connect().catch((error: unknown) => {
			this.lose(error);
		});
		await opening;
		clearTimeout(patience);
		if (this.status === 'connecting') {
			this.isLate = true;
			this.setStatus('disconnected', this.describeProblem());
		}
	}

	/** Only for what does not try again on its own. */
	public async reconnect(): Promise<void> {
		if (this.isLost()) await this.start();
	}

	public isLost(): boolean {
		return this.isStartLost && this.isUp;
	}

	public async close(): Promise<void> {
		this.isClosed = true;
		this.isUp = false;
		clearInterval(this.timer);
		this.endOpening?.();
		await this.library.destroy();
	}

	/** Telegram no longer knows this session: trying again would not help. */
	public async giveUp(): Promise<void> {
		if (this.isClosed) return;
		this.setStatus('error', loginAgainMessage);
		await this.close();
	}

	public getStatus(): ConnectionStatus {
		return this.status;
	}

	/** Without a connection requests would wait for one, nobody knows how long. */
	public assertUp(): void {
		if (this.status === 'error') throw new Error(loginAgainMessage);
		if (!this.isUp) throw new NotConnectedError();
	}

	/** Takes note of why it dropped, to say it with the status. */
	public noteProblem(problem: unknown): void {
		this.lastProblem = problem;
	}

	/** After the computer sleeps the connection looks open, and is not. */
	public checkSleep(now = Date.now()): void {
		const hasSlept = now - this.lastCheck > SLEEP_GAP_MS;
		this.lastCheck = now;
		if (hasSlept && !this.isClosed) {
			this.logger.info('The computer was asleep: connecting again');
			this.library.mt.network.notifyNetworkChanged(true);
		}
	}

	private watchSleep(): void {
		this.lastCheck = Date.now();
		this.timer = setInterval(() => {
			this.checkSleep();
		}, CHECK_EVERY_MS);
		// Must not keep the app open after the user quits
		this.timer.unref();
	}

	private handleState(
		state: 'offline' | 'connecting' | 'updating' | 'connected',
	): void {
		if (this.isClosed) return;
		switch (state) {
			case 'offline':
			case 'connecting': {
				this.isUp = false;
				this.isBehind = this.isStarted;
				this.setStatus('connecting', this.describeProblem());
				break;
			}

			case 'updating': {
				break;
			}

			case 'connected': {
				this.isUp = true;
				if (!this.isStarted) {
					void this.start();
				} else if (this.isBehind) {
					// It says it is connected again once it has asked
					this.isBehind = false;
					this.library.updates?.catchUp();
				} else {
					this.setStatus('connected');
				}

				break;
			}
		}
	}

	private async start(): Promise<void> {
		this.isStarted = true;
		this.isStartLost = false;
		try {
			await this.library.startUpdatesLoop();
			// It would ask for news every quarter of an hour: they come by themselves
			clearInterval(
				this.library.updates?.keepAliveInterval as unknown as NodeJS.Timeout,
			);
			await this.handlers.onStart();
			if (this.isClosed) return;
			// If it dropped meanwhile, it will say so once it is back
			if (this.isUp && !this.isBehind) this.setStatus('connected');
		} catch (error) {
			this.lose(error);
		}

		this.endOpening?.();
	}

	private lose(error: unknown): void {
		if (this.isClosed) return;
		this.logger.error('The live connection did not start', explain(error));
		this.isStarted = false;
		this.isStartLost = true;
		this.setStatus('disconnected', getErrorText(explain(error)));
		this.endOpening?.();
	}

	private describeProblem(): string | undefined {
		return isConnectionProblem(this.lastProblem)
			? getErrorText(this.lastProblem)
			: undefined;
	}

	private setStatus(status: ConnectionStatus, reason?: string): void {
		if (status === 'connected') this.isLate = false;
		// Once it is there, the screen asks for what it missed only after this one
		this.status =
			this.isLate && status === 'connecting' ? 'disconnected' : status;
		this.handlers.onStatus(this.status, reason);
	}
}
