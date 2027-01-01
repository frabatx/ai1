export type CallPhase = 'Preparing' | 'Ringing' | 'Connecting' | 'Connected';

/** An I420 or RGBA frame, valid only during the callback. */
export type CallFrame = {
	readonly format?: 'rgba';
	readonly pixels: Uint8Array;
	readonly width: number;
	readonly height: number;
	readonly rotation: number;
};

/** Only the foreground call owns the capture devices. Aborting must release them. */
export type CallContext = {
	readonly signal: AbortSignal;
	readonly status: (phase: CallPhase) => void;
	readonly picture: (frame: CallFrame) => void;
	readonly end: (reason?: string) => void;
	readonly controls: (mute: (muted: boolean) => Promise<void>) => void;
};

export type VideoCall =
	| {
			readonly kind: 'native';
			readonly simulated?: boolean;
			readonly start: (context: CallContext) => Promise<void>;
	  }
	| IncomingCall
	| {
			readonly kind: 'external';
			readonly open: () => Promise<void>;
			readonly mirror?: (context: CallContext) => Promise<void>;
	  };

type Offer = {
	readonly title: string;
	readonly video: boolean;
	readonly answer: (context: CallContext, video: boolean) => Promise<void>;
	readonly decline: () => Promise<void>;
};

/** A ring can disappear while the user is choosing, or while devices start.
 * Claiming it is local. Declining it is a separate, explicit network action. */
export class IncomingCall {
	public readonly title: string;
	public readonly video: boolean;
	private readonly controller = new AbortController();
	private readonly offer: Offer;
	private readonly deadline: number;
	private claimed = false;

	constructor(offer: Offer, remainingMs = 45_000) {
		this.title = offer.title;
		this.video = offer.video;
		this.offer = offer;
		this.deadline = Date.now() + remainingMs;
		const timeout = setTimeout(() => {
			this.cancel();
		}, remainingMs);
		timeout.unref();
		this.signal.addEventListener(
			'abort',
			() => {
				clearTimeout(timeout);
			},
			{once: true},
		);
	}

	public get kind(): 'incoming' {
		return 'incoming';
	}

	public get signal(): AbortSignal {
		return this.controller.signal;
	}

	public get available(): boolean {
		return !this.signal.aborted && !this.claimed && Date.now() < this.deadline;
	}

	public cancel(): void {
		this.controller.abort();
	}

	public async decline(): Promise<void> {
		if (!this.available) return;
		this.cancel();
		await this.offer.decline();
	}

	public async answer(context: CallContext, video: boolean): Promise<void> {
		if (!this.available || (video && !this.video) || context.signal.aborted) {
			context.end('Call no longer available');
			return;
		}

		this.claimed = true;
		const ended = () => {
			context.end('Call no longer available');
		};

		this.signal.addEventListener('abort', ended, {once: true});
		const release = () => {
			this.signal.removeEventListener('abort', ended);
			this.cancel();
		};

		context.signal.addEventListener('abort', release, {once: true});
		try {
			await this.offer.answer(context, video);
		} finally {
			context.signal.removeEventListener('abort', release);
			release();
		}
	}
}
