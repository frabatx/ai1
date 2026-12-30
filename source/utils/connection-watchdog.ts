import type {Duplex} from 'node:stream';

const CHECK_EVERY_MS = 10_000;
// Pings are answered every 20 seconds: this is more than two missed in a row
const SILENCE_LIMIT_MS = 50_000;
// The timer runs this late only if the computer was asleep
const SLEEP_GAP_MS = 30_000;

/** Why a connection that looked open was closed, in words to show. */
export class DeadConnectionError extends Error {
	override name = 'DeadConnectionError';
}

/**
 * Closes the live connection when it looks open but nothing arrives anymore,
 * as happens after the computer sleeps or changes network. Closing it makes the
 * MQTT client connect again.
 */
export class ConnectionWatchdog {
	private socket?: Duplex;
	private lastSignOfLife = 0;
	private lastCheck: number;
	private timer?: NodeJS.Timeout;
	private readonly getSocket: () => Duplex | undefined;
	private readonly now: () => number;

	constructor(
		getSocket: () => Duplex | undefined,
		now: () => number = Date.now,
	) {
		this.getSocket = getSocket;
		this.now = now;
		this.lastCheck = now();
	}

	public start(): void {
		this.timer = setInterval(() => {
			this.check();
		}, CHECK_EVERY_MS);
		// Must not keep the app open after the user quits
		this.timer.unref();
	}

	public stop(): void {
		clearInterval(this.timer);
	}

	/** Call it whenever something arrives from the server */
	public reportSignOfLife(): void {
		this.lastSignOfLife = this.now();
	}

	public check(): void {
		const now = this.now();
		const hasSlept = now - this.lastCheck > SLEEP_GAP_MS;
		this.lastCheck = now;

		const socket = this.getSocket();
		if (!socket || socket.destroyed) return;

		if (socket !== this.socket) {
			this.socket = socket;
			this.lastSignOfLife = now;
		}

		if (hasSlept) {
			socket.destroy(new DeadConnectionError('The computer was asleep'));
		} else if (now - this.lastSignOfLife > SILENCE_LIMIT_MS) {
			socket.destroy(new DeadConnectionError('Instagram stopped answering'));
		}
	}
}
