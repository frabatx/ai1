import {AsyncLocalStorage} from 'node:async_hooks';
import {isOffline} from './error-text.js';

const HOUR_MS = 60 * 60_000;
const FIRST_PAUSE_MS = 15 * 60_000;
const MAX_PAUSE_MS = 4 * HOUR_MS;
// After this long without trouble, pauses start again from the shortest
const CALM_MS = 6 * HOUR_MS;

export const DEFAULT_BACKGROUND_LIMIT = 20;

export type RequestUsage = {
	lastHour: number;
	/** The part of `lastHour` that the app sent on its own */
	background: number;
	/** Since the app was opened */
	total: number;
	/** Set while Instagram has asked to slow down */
	pausedUntil?: Date;
};

/** What must survive closing the app: Instagram remembers it too */
export type RequestPause = {
	/** Milliseconds since the epoch */
	pausedUntil: number;
	/** How many times in a row Instagram asked to slow down */
	strikes: number;
};

export type RequestGuardOptions = {
	/** Read at every request; 0 means no limit */
	readonly getBackgroundLimit: () => number;
	readonly onPause?: (pause: RequestPause) => void;
	readonly onLoginRequired?: () => void;
	readonly now?: () => number;
};

export class RequestLimitError extends Error {
	override name = 'RequestLimitError';
}

type Refusal = {
	response?: {
		statusCode?: number;
		body?: {spam?: boolean; message?: string; error_type?: string};
	};
};

/** Whether Instagram refused a request because there are too many of them. */
export function isSlowDownError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const {statusCode, body} = (error as Refusal).response ?? {};
	return (
		statusCode === 429 ||
		body?.spam === true ||
		body?.error_type === 'sentry_block' ||
		error.name === 'IgActionSpamError' ||
		error.name === 'IgSentryBlockError' ||
		/feedback_required|wait a few minutes/i.test(
			`${error.message} ${body?.message ?? ''}`,
		)
	);
}

/** Whether nothing works anymore until the user logs in again. */
export function isLoginRequiredError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const {body} = (error as Refusal).response ?? {};
	return (
		[
			'IgLoginRequiredError',
			'IgUserHasLoggedOutError',
			'IgCheckpointError',
			'IgInactiveUserError',
		].includes(error.name) ||
		// Not every server is asked through the library, which gives these names
		[
			'login_required',
			'user_has_logged_out',
			'challenge_required',
			'checkpoint_required',
		].includes(body?.message ?? '')
	);
}

/** How long the server asked to wait, in milliseconds */
function getRetryAfter(error: unknown, now: number): number {
	const {response} = error as {
		response?: {headers?: Record<string, string | undefined>};
	};
	const value = response?.headers?.['retry-after'];
	if (!value) return 0;
	const milliseconds = /^\d+$/.test(value)
		? Number(value) * 1000
		: Date.parse(value) - now;
	return Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0;
}

const formatTime = (timestamp: number) =>
	new Date(timestamp).toLocaleTimeString([], {
		hour: '2-digit',
		minute: '2-digit',
	});

/**
 * Every request to Instagram goes through here. The ones the app sends on its
 * own stay under an hourly limit; the ones the user asks for always go through.
 * When Instagram asks to slow down, they all stop for a while.
 */
export class RequestGuard {
	private recent: Array<{at: number; isBackground: boolean}> = [];
	private total = 0;
	private pause: RequestPause = {pausedUntil: 0, strikes: 0};
	/** The number of the request that told it */
	private loginRequiredAt: number | undefined;
	private count = 0;
	private readonly background = new AsyncLocalStorage<true>();
	private readonly options: RequestGuardOptions;
	private readonly now: () => number;

	constructor(options: RequestGuardOptions) {
		this.options = options;
		this.now = options.now ?? Date.now;
	}

	/** Requests sent by `work` count as the app's own, not the user's. */
	public async runInBackground<T>(work: () => Promise<T>): Promise<T> {
		return this.background.run(true, work);
	}

	/** Continues a pause that began before the app was closed. */
	public restore(pause: RequestPause): void {
		this.pause = pause;
	}

	public getUsage(): RequestUsage {
		this.forgetOldRequests();
		return {
			lastHour: this.recent.length,
			background: this.countBackground(),
			total: this.total,
			pausedUntil:
				this.pause.pausedUntil > this.now()
					? new Date(this.pause.pausedUntil)
					: undefined,
		};
	}

	/** Throws while Instagram has asked to slow down. */
	public assertNotPaused(): void {
		if (this.pause.pausedUntil > this.now()) {
			throw new RequestLimitError(
				`Instagram asked to slow down: requests are paused until ${formatTime(this.pause.pausedUntil)}`,
			);
		}
	}

	public async run<T>(send: () => Promise<T>): Promise<T> {
		this.forgetOldRequests();
		const now = this.now();
		this.assertNotPaused();

		const isBackground = this.background.getStore() === true;
		if (isBackground) {
			const limit = this.options.getBackgroundLimit();
			if (this.loginRequiredAt !== undefined) {
				throw new RequestLimitError('Instagram asks to log in again');
			}

			if (limit > 0 && this.countBackground() >= limit) {
				throw new RequestLimitError(
					`Limit of ${limit} automatic requests per hour reached`,
				);
			}
		}

		const request = {at: now, isBackground};
		this.recent.push(request);
		this.total++;
		const number = ++this.count;
		try {
			const result = await send();
			// One already on its way when it was told proves nothing
			if (number > (this.loginRequiredAt ?? 0)) {
				this.loginRequiredAt = undefined;
			}

			return result;
		} catch (error) {
			// Instagram never saw it: trying again does not use up the limit
			if (isOffline(error)) {
				this.recent = this.recent.filter(other => other !== request);
				this.total--;
			}

			if (isSlowDownError(error)) this.slowDown(now, error);
			if (isLoginRequiredError(error)) {
				if (this.loginRequiredAt === undefined) {
					this.options.onLoginRequired?.();
				}

				this.loginRequiredAt = this.count;
			}

			throw error;
		}
	}

	private slowDown(sentAt: number, error: unknown): void {
		// Requests already on their way when a pause began don't make it longer
		if (this.pause.pausedUntil > sentAt) return;

		const now = this.now();
		const strikes =
			now - this.pause.pausedUntil > CALM_MS ? 0 : this.pause.strikes;
		const pauseMs = Math.max(
			Math.min(FIRST_PAUSE_MS * 2 ** strikes, MAX_PAUSE_MS),
			getRetryAfter(error, now),
		);
		this.pause = {pausedUntil: now + pauseMs, strikes: strikes + 1};
		this.options.onPause?.(this.pause);
	}

	private countBackground(): number {
		return this.recent.filter(request => request.isBackground).length;
	}

	private forgetOldRequests(): void {
		const hourAgo = this.now() - HOUR_MS;
		this.recent = this.recent.filter(({at}) => at > hourAgo);
	}
}
