import type {Duplex} from 'node:stream';
import {
	GraphQLSubscriptions,
	RealtimeClient,
	SkywalkerSubscriptions,
	type IgApiClientExt,
} from 'instagram_mqtt';
import {
	getErrorText,
	interruptedMessage,
	isConnectionProblem,
} from '../../utils/error-text.js';
import {createContextualLogger} from '../../utils/logger.js';
import {
	ConnectionWatchdog,
	DeadConnectionError,
} from './connection-watchdog.js';
import {ReconnectStrategy} from './reconnect-strategy.js';
import {getRefusalText} from './secure-connections.js';

// How long opening the app waits for the live connection before going on
const OPEN_TIMEOUT_MS = 15_000;
// How long the server has to confirm what it will send
const SUBSCRIBE_TIMEOUT_MS = 20_000;
// How long it has to close it on its side
const GOODBYE_MS = 500;
// Everything the server can send
const SERVER_PACKETS = ['CONNACK', 'PUBLISH', 'PUBACK', 'PINGRESP'];

const logger = createContextualLogger('LiveConnection');

/** The last event received: where to start again after a drop */
type Cursor = {seq_id: number; snapshot_at_ms: number};

/** Not public, but the only way to notice and close a dead connection */
type Transport = {duplex?: Duplex; connect: () => Promise<void>};

/** `error` means that it does not try to connect again */
type Status = 'connected' | 'disconnected' | 'error';

type OnStatus = (
	status: Status,
	/** Why it dropped, and whether someone may be in the middle */
	problem?: {readonly reason: string; readonly isBlocked: boolean},
) => void;

/** Why the live connection dropped, in words to show. */
export function describeDrop(reason: unknown): string {
	const refusal = getRefusalText(reason);
	if (refusal) return refusal;
	if (reason instanceof DeadConnectionError) return reason.message;
	if (isConnectionProblem(reason)) return getErrorText(reason);
	return typeof reason === 'object' && reason !== null && 'status' in reason
		? 'Instagram refused the live connection'
		: interruptedMessage;
}

/**
 * The connection new messages arrive through. It opens again on its own after
 * network errors, silence from the server and the computer going to sleep, and
 * continues from the last event received.
 */
export class LiveConnection {
	public readonly realtime: RealtimeClient;
	private readonly ig: IgApiClientExt;
	private readonly onStatus: OnStatus;
	private readonly strategy = new ReconnectStrategy();
	private watchdog?: ConnectionWatchdog;
	private transport?: Transport;
	private stopWaiting?: () => void;
	private isUp = false;
	private isClosed = false;

	constructor(ig: IgApiClientExt, onStatus: OnStatus) {
		this.ig = ig;
		this.onStatus = onStatus;
		// Not `withRealtime`: it works only once for each client
		this.realtime = new RealtimeClient(ig);
		this.realtime.on('error', error => {
			// Whether the connection is still up is told by onStatus
			logger.error('Realtime Error', error);
		});
	}

	/**
	 * Resolves once messages arrive, or after a while if that takes too long: it
	 * then keeps trying in the background.
	 *
	 * @returns whether it is already connected
	 */
	public async open(cursor: Cursor): Promise<boolean> {
		if (this.isClosed) return false;

		const {realtime} = this;
		const advance = (event: any) => {
			const sequence = Number(event?.seq_id);
			if (sequence > cursor.seq_id) {
				cursor.seq_id = sequence;
				cursor.snapshot_at_ms = Date.now();
			}
		};

		realtime.on('iris', advance);
		realtime.on('threadUpdate', advance);
		realtime.on('message', advance);

		const connection = realtime.connect({
			// Typed as a boolean, but handed as it is to mqtts, which accepts both
			autoReconnect: this.strategy as unknown as boolean,
		});
		const {mqtt} = realtime;
		if (!mqtt) throw new Error('The live connection was not created');

		const {transport} = mqtt as unknown as {transport: Transport};
		this.transport = transport;
		const watchdog = new ConnectionWatchdog(() => transport.duplex);
		this.watchdog = watchdog;
		watchdog.start();
		for (const packet of SERVER_PACKETS) {
			mqtt.on(packet as 'connect', () => {
				watchdog.reportSignOfLife();
			});
		}

		mqtt.on('disconnect', event => {
			this.isUp = false;
			const reason = describeDrop(event?.reason);
			logger.info(`Dropped: ${reason}`);
			this.report(event?.reconnect ? 'disconnected' : 'error', {
				reason,
				isBlocked: getRefusalText(event?.reason) !== undefined,
			});
		});

		const isReady = new Promise<boolean>(resolve => {
			mqtt.on('connect', async () => {
				this.isUp = true;
				const socket = transport.duplex;
				try {
					await this.subscribe(cursor);
					if (transport.duplex !== socket) return;
					this.report('connected');
					resolve(true);
				} catch (error) {
					logger.warn(`Subscription failed: ${String(error)}`);
					// Closing it makes the client connect again
					socket?.destroy(new Error('Subscription failed'));
				}
			});
		});

		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<boolean>(resolve => {
			this.stopWaiting = () => {
				resolve(false);
			};

			timer = setTimeout(this.stopWaiting, OPEN_TIMEOUT_MS);
		});
		try {
			return await Promise.race([
				connection.then(async () => isReady),
				timeout,
			]);
		} finally {
			clearTimeout(timer);
		}
	}

	public async close(): Promise<void> {
		this.isClosed = true;
		this.strategy.stop();
		this.watchdog?.stop();
		this.stopWaiting?.();
		const socket = this.transport?.duplex;
		if (this.transport) {
			// An attempt can be halfway: it must not open the connection again
			this.transport.connect = async () => {
				throw new Error('The live connection was closed');
			};

			if (!this.isUp) socket?.destroy();
		}

		try {
			await this.realtime.disconnect();
		} catch (error) {
			logger.debug(`Already closed: ${String(error)}`);
		}

		// The server may never say goodbye
		setTimeout(() => {
			socket?.destroy();
		}, GOODBYE_MS).unref();
	}

	/**
	 * The library can do this on its own, but then a connection that drops
	 * halfway ends the app, and nobody knows when messages really arrive.
	 */
	private async subscribe(cursor: Cursor): Promise<void> {
		const {cookieUserId, phoneId} = this.ig.state;
		let timer: NodeJS.Timeout | undefined;
		try {
			await Promise.race([
				Promise.all([
					this.realtime.graphQlSubscribe([
						GraphQLSubscriptions.getAppPresenceSubscription(),
						GraphQLSubscriptions.getZeroProvisionSubscription(phoneId),
						GraphQLSubscriptions.getDirectStatusSubscription(),
						GraphQLSubscriptions.getDirectTypingSubscription(cookieUserId),
						GraphQLSubscriptions.getAsyncAdSubscription(cookieUserId),
					]),
					this.realtime.skywalkerSubscribe([
						SkywalkerSubscriptions.directSub(cookieUserId),
						SkywalkerSubscriptions.liveSub(cookieUserId),
					]),
					this.realtime.irisSubscribe(cursor),
				]),
				new Promise((_, reject) => {
					timer = setTimeout(() => {
						reject(new Error('No answer from the server'));
					}, SUBSCRIBE_TIMEOUT_MS);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	}

	private report(...[status, problem]: Parameters<OnStatus>): void {
		if (!this.isClosed) this.onStatus(status, problem);
	}
}
