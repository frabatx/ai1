import {isChatCommand} from './chat-commands.js';
import type {TypingAction} from './connector.js';

// Renew only on another edit. A draft left in the composer must go quiet.
const RENEW_MS = 3000;
const IDLE_MS = 4000;

function isMessage(value: string) {
	const text = value.trim();
	// Also keep the partial spelling of /settings private.
	if (!text || '/settings'.startsWith(text.toLowerCase())) return false;
	return !isChatCommand(text) || /^:reply\s+\S/.test(text);
}

/** One visit to one chat. Only the action ever goes to the connector. */
export class TypingSession {
	private readonly send: (action: TypingAction) => Promise<boolean>;
	private readonly show: (active: boolean) => void;
	private timer?: NodeJS.Timeout;
	private lastStart = -Infinity;
	private sequence = 0;

	constructor(
		send: (action: TypingAction) => Promise<boolean>,
		show: (active: boolean) => void,
	) {
		this.send = send;
		this.show = show;
	}

	public edit(value: string): void {
		if (!isMessage(value)) {
			this.stop();
			return;
		}

		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.stop();
		}, IDLE_MS);
		const now = performance.now();
		if (now - this.lastStart < RENEW_MS) return;
		this.lastStart = now;
		const sequence = ++this.sequence;
		void this.send('start')
			.catch(() => false)
			.then(sent => {
				// A slow start can finish after Enter, Escape or another edit.
				if (this.sequence === sequence) this.show(sent);
			});
	}

	public stop(): void {
		if (!this.timer) return;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.lastStart = -Infinity;
		this.sequence++;
		this.show(false);
		void this.send('stop').catch(() => undefined);
	}
}
