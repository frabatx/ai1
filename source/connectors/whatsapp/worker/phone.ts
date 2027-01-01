import type {WASocket} from 'baileys';
import type {
	CallManager,
	IncomingCall,
	RelayDialer,
	createCallManager,
} from 'baileys-voip';
import {limits, type WorkerMessage} from '../protocol.js';
import type {Socket} from './library.js';

type Notice = Extract<WorkerMessage, {type: 'incoming' | 'withdraw'}>;

/** Keep the real offer and the caller's address inside the account process.
 * A local serial cannot select a later call, even on a replacement socket. */
export class Phone {
	public manager?: CallManager;
	private pending?: {offer: IncomingCall; id: number; timer: NodeJS.Timeout};
	private serial = 0;
	private readonly notify: (notice: Notice) => void;
	private readonly dial: RelayDialer;
	constructor(notify: (notice: Notice) => void, dial: RelayDialer) {
		this.notify = notify;
		this.dial = dial;
	}

	public attach(
		socket: Socket,
		name: (caller: string) => string,
		create: typeof createCallManager,
	): void {
		this.clear();
		void this.manager?.destroy().catch(() => undefined);
		this.manager = undefined;
		// Calling is optional. A missing media engine must not block chat startup.
		try {
			const manager = create(socket as WASocket, {dialRelay: this.dial});
			this.manager = manager;
			const withdraw = (id: string) => {
				if (this.manager === manager && this.pending?.offer.id === id)
					this.clear();
			};

			manager.on('missed', withdraw);
			manager.on('endedElsewhere', withdraw);
			manager.on('error', () => {});
			socket.ev.on('connection.update', ({connection}) => {
				if (connection === 'close' && this.manager === manager) this.clear();
			});
			manager.on('incoming', (offer: IncomingCall) => {
				if (
					this.manager !== manager ||
					offer.isGroup ||
					offer.isLightweight ||
					offer.isVoiceChat ||
					offer.silenceReason !== undefined ||
					this.pending?.offer === offer
				)
					return;
				this.clear();
				const id = ++this.serial;
				const timer = setTimeout(() => {
					withdraw(offer.id);
				}, 45_000);
				timer.unref();
				this.pending = {offer, id, timer};
				const title = name(offer.caller);
				this.notify({
					type: 'incoming',
					offerId: id,
					title: title.slice(0, limits.name),
					video: offer.isVideo,
				});
			});
		} catch {}
	}

	public take(id: number, video: boolean) {
		const current = this.pending;
		if (current?.id !== id) return undefined;
		const {offer} = current;
		if (
			this.manager?.ringing.get(offer.id) !== offer ||
			(video && !offer.isVideo)
		)
			return undefined;
		this.clear(false);
		return {offer, video};
	}

	public decline(id: number): void {
		const target = this.take(id, false);
		void target?.offer.reject().catch(() => undefined);
	}

	private clear(notify = true) {
		if (!this.pending) return;
		const {timer, id} = this.pending;
		clearTimeout(timer);
		this.pending = undefined;
		if (notify) this.notify({type: 'withdraw', offerId: id});
	}
}
