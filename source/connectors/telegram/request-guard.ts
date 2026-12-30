import {AsyncLocalStorage} from 'node:async_hooks';
import {MtTimeoutError, type RpcCallMiddleware} from '@mtcute/core';
import {isTlRpcError} from '@mtcute/core/utils.js';

const HOUR_MS = 60 * 60_000;
const ANSWER_TIMEOUT_MS = 30_000;

/** The app has asked enough on its own: only what the user does goes through */
export class RequestLimitError extends Error {
	override name = 'RequestLimitError';
}

type Context = Parameters<RpcCallMiddleware>[0];
type Next = Parameters<RpcCallMiddleware>[1];

type RequestGuardOptions = {
	/** Read at every request; 0 means no limit */
	readonly getBackgroundLimit: () => number;
	/** Telegram no longer knows who is asking */
	readonly onLoginRequired: () => void;
	readonly now?: () => number;
	/** How long to wait for an answer, in milliseconds */
	readonly answerTimeout?: number;
};

export type RequestUsage = {
	readonly lastHour: number;
	/** The part of `lastHour` that the app sent on its own */
	readonly background: number;
	/** Since the app was opened */
	readonly total: number;
	/** Set while Telegram has asked to wait */
	readonly pausedUntil?: Date;
};

/** The password is asked for with the same code, and nobody was logged out */
const isLoggedOut = (code: number, text: string) =>
	(code === 401 && text !== 'SESSION_PASSWORD_NEEDED') ||
	text === 'AUTH_KEY_DUPLICATED';

/** `FLOOD_WAIT_30` and the like: how long to wait, in seconds */
export const getFloodWait = (text: string): number | undefined => {
	const [, seconds] = /^FLOOD_(?:\w+_)?WAIT_(\d+)$/.exec(text) ?? [];
	return seconds === undefined ? undefined : Number(seconds);
};

/** Which file a piece is of, whether it comes or goes */
const getFileKey = (request: Context['request']): string =>
	JSON.stringify([
		'location' in request && request.location,
		'fileId' in request && request.fileId,
	]);

/**
 * Every request to Telegram goes through here. The ones the app sends on its own
 * stay under an hourly limit, and stop while Telegram has asked to wait. The
 * ones the user asks for always go: Telegram says itself which have to wait.
 */
export class RequestGuard {
	private recent: Array<{at: number; isBackground: boolean}> = [];
	private total = 0;
	private pausedUntil = 0;
	/** By file, while some of its pieces are awaited */
	private readonly transfers = new Map<
		string,
		{awaited: number; lastPieceAt: number}
	>();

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

	public getUsage(): RequestUsage {
		this.forgetOldRequests();
		return {
			lastHour: this.recent.length,
			background: this.countBackground(),
			total: this.total,
			pausedUntil:
				this.pausedUntil > this.now() ? new Date(this.pausedUntil) : undefined,
		};
	}

	/** Where the library sends its requests, whoever asks for them */
	public readonly middleware: RpcCallMiddleware = async (context, next) => {
		const {request, params} = context;
		// A video is hundreds of these: they say nothing of how much is asked
		if (request._.startsWith('upload.')) return this.askForPiece(context, next);

		const askedAt = Date.now();
		// What was missed while there was no connection: it cannot be given up, or
		// messages would be lost
		const isCatchingUp = request._.startsWith('updates.');
		this.count(isCatchingUp);
		const answer = isCatchingUp
			? await next({
					...context,
					params: {
						...params,
						floodSleepThreshold: Infinity,
						maxRetryCount: Infinity,
					},
				})
			: await this.ask(context, next, () => askedAt);
		if (isTlRpcError(answer)) {
			this.noteRefusal(answer.errorCode, answer.errorMessage);
		}

		return answer;
	};

	/**
	 * Asks for a piece of a file, or sends it. With a slow network each can take
	 * long, as long as some others of the same file go through.
	 */
	private async askForPiece(context: Context, next: Next): Promise<unknown> {
		const key = getFileKey(context.request);
		const transfer = this.transfers.get(key) ?? {awaited: 0, lastPieceAt: 0};
		this.transfers.set(key, transfer);
		transfer.awaited++;
		const askedAt = Date.now();
		try {
			const answer = await this.ask(context, next, () =>
				Math.max(askedAt, transfer.lastPieceAt),
			);
			if (isTlRpcError(answer)) {
				this.noteRefusal(answer.errorCode, answer.errorMessage);
			} else {
				transfer.lastPieceAt = Date.now();
			}

			return answer;
		} finally {
			transfer.awaited--;
			if (transfer.awaited === 0) this.transfers.delete(key);
		}
	}

	/**
	 * Asks for something that ends in any case, also if the network lets nothing
	 * through and the library goes on trying.
	 *
	 * @param getLastSign - When it was last clear that it was going on
	 */
	private async ask(
		context: Context,
		next: Next,
		getLastSign: () => number,
	): Promise<unknown> {
		const {answerTimeout = ANSWER_TIMEOUT_MS} = this.options;
		const stop = new AbortController();
		const signals = [stop.signal, context.params?.abortSignal];
		const timer = setInterval(() => {
			if (Date.now() - getLastSign() > answerTimeout) {
				stop.abort(new MtTimeoutError(answerTimeout));
			}
		}, answerTimeout / 10);
		try {
			return await next({
				...context,
				params: {
					...context.params,
					abortSignal: AbortSignal.any(
						signals.filter(signal => signal !== undefined),
					),
				},
			});
		} finally {
			clearInterval(timer);
		}
	}

	private count(isCatchingUp: boolean): void {
		this.forgetOldRequests();
		const isBackground = this.background.getStore() === true;
		if (isBackground && !isCatchingUp) this.assertAllowed();
		this.recent.push({
			at: this.now(),
			isBackground: isBackground || isCatchingUp,
		});
		this.total++;
	}

	private assertAllowed(): void {
		if (this.pausedUntil > this.now()) {
			throw new RequestLimitError('Telegram asked to wait');
		}

		const limit = this.options.getBackgroundLimit();
		if (limit > 0 && this.countBackground() >= limit) {
			throw new RequestLimitError(
				`Limit of ${limit} automatic requests per hour reached`,
			);
		}
	}

	private noteRefusal(code: number, text: string): void {
		const seconds = getFloodWait(text);
		// Files come slowly to who does not pay: the rest does not have to wait
		if (seconds !== undefined && !text.startsWith('FLOOD_PREMIUM_')) {
			this.pausedUntil = Math.max(
				this.pausedUntil,
				this.now() + seconds * 1000,
			);
		}

		if (isLoggedOut(code, text)) this.options.onLoginRequired();
	}

	private countBackground(): number {
		return this.recent.filter(({isBackground}) => isBackground).length;
	}

	private forgetOldRequests(): void {
		const hourAgo = this.now() - HOUR_MS;
		this.recent = this.recent.filter(({at}) => at > hourAgo);
	}
}
