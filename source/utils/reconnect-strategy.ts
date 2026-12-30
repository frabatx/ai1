const FIRST_DELAY_MS = 2000;
const MAX_DELAY_MS = 2 * 60_000;
// A connection that lasts less than this counts as another failed attempt
const STABLE_AFTER_MS = 60_000;

/**
 * Decides when the live connection is opened again after it drops. The default
 * of `mqtts` tries every second and gives up for good after 60 attempts: this
 * one waits longer and longer, and never gives up.
 */
export class ReconnectStrategy {
	private failures = 0;
	private connectedAt?: number;
	private isStopped = false;
	private readonly now: () => number;

	constructor(now: () => number = Date.now) {
		this.now = now;
	}

	/** Whether to connect again */
	public check(reason?: unknown): boolean {
		if (
			this.isStopped ||
			reason === 'Soft disconnect' ||
			reason === 'Forced disconnect'
		) {
			return false;
		}

		// Set when Instagram answered and refused the connection
		const {status} = (reason ?? {}) as {status?: string};
		return (
			status === undefined ||
			status === 'IdentifierRejected' ||
			status === 'ServerUnavailable'
		);
	}

	/** Resolves when it is time to connect again */
	public async wait(): Promise<void> {
		const delay = this.getNextDelay();
		await new Promise<void>(resolve => {
			// Must not keep the app open after the user quits
			setTimeout(() => {
				if (!this.isStopped) resolve();
			}, delay).unref();
		});
	}

	public getNextDelay(): number {
		if (
			this.connectedAt !== undefined &&
			this.now() - this.connectedAt >= STABLE_AFTER_MS
		) {
			this.failures = 0;
		}

		this.connectedAt = undefined;
		return Math.min(FIRST_DELAY_MS * 2 ** this.failures++, MAX_DELAY_MS);
	}

	/** Called by the MQTT client once connected */
	public reset(): void {
		this.connectedAt = this.now();
	}

	public stop(): void {
		this.isStopped = true;
	}
}
