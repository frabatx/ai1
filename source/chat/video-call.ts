export type CallPhase = 'Preparing' | 'Ringing' | 'Connecting' | 'Connected';

/** A single I420 frame, valid only during the callback. */
export type CallFrame = {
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
	| {readonly kind: 'external'; readonly open: () => Promise<void>};
