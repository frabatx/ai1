import {useEffect, useRef} from 'react';
import type {Hub} from '../../chat/hub.js';
import type {Connection} from './use-connections.js';
import {useRetry} from './use-retry.js';

// While the live connection is down the open chat is checked every now and
// then: less and less often as long as nothing new arrives
const FIRST_CHECK_MS = 60_000;
const MAX_CHECK_MS = 10 * 60_000;
// Requests made to a service on their own after a reconnection are at least
// this far apart
const INTERVAL_MS = 60_000;

type CatchUpOptions = {
	readonly hub: Pick<Hub, 'runInBackground'>;
	readonly connections: readonly Connection[];
	readonly openThreadId: string | undefined;
	/** The one of the service of the open chat */
	readonly openConnection: Connection | undefined;
	/** Whether something is still missing in the open chat */
	readonly isBehind: boolean;
	/** When its latest messages were asked for, whoever did it */
	readonly getAskedTime: () => number;
	/** Changes every time a chat is opened */
	readonly visit: number;
	/** Looks for new messages in the open chat, and says if there were any */
	readonly refreshMessages: (recheck?: boolean) => Promise<boolean>;
	readonly refreshThreads: (serviceId: string) => Promise<void>;
};

/** Asks for what the live connections did not bring, because they were down. */
export function useCatchUp({
	hub,
	connections,
	openThreadId,
	openConnection,
	isBehind,
	getAskedTime,
	visit,
	refreshMessages,
	refreshThreads,
}: CatchUpOptions): void {
	/** When each service was last asked for something, and after which time */
	const lastTimesRef = useRef(new Map<string, number>());
	const doneRef = useRef(new Map<string, number>());
	const openServiceId = openConnection?.service.id;
	const openServiceIdRef = useRef(openServiceId);
	openServiceIdRef.current = openServiceId;

	const status = openConnection?.status;
	const isOffline = status === 'disconnected' || status === 'error';
	useEffect(() => {
		if (!openThreadId || !isOffline) return;

		let delay = FIRST_CHECK_MS;
		let timer: NodeJS.Timeout | undefined;
		let isCurrent = true;

		const check = async () => {
			let hasNews = false;
			try {
				hasNews = await hub.runInBackground(refreshMessages);
			} catch {
				// Already logged by the connector: the next check comes later
			}

			if (!isCurrent) return;
			delay = hasNews ? FIRST_CHECK_MS : Math.min(delay * 2, MAX_CHECK_MS);
			timer = setTimeout(check, delay);
		};

		timer = setTimeout(check, delay);

		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	}, [hub, openThreadId, isOffline, refreshMessages]);

	// Once a live connection is back, load what arrived in the meantime
	useEffect(() => {
		const catchUp = async ({service: {id}, reconnections}: Connection) => {
			doneRef.current.set(id, reconnections);
			lastTimesRef.current.set(id, Date.now());
			try {
				await hub.runInBackground(async () => {
					// A broken preview must not block recovery of the open chat.
					try {
						await refreshThreads(id);
					} catch {
						// The list shows the error and handles its own retries.
					}

					// The list can take a while: the wait starts from the last request
					lastTimesRef.current.set(id, Date.now());
					if (openServiceIdRef.current === id) await refreshMessages(true);
				});
			} catch {
				// Already logged by the connector; new messages arrive live again
			}
		};

		const timers = connections
			.filter(
				({service, status, reconnections}) =>
					status === 'connected' &&
					(doneRef.current.get(service.id) ?? 0) !== reconnections,
			)
			.map(connection => {
				const lastTime = lastTimesRef.current.get(connection.service.id) ?? 0;
				const elapsed = Date.now() - lastTime;
				return setTimeout(
					catchUp,
					Math.max(0, INTERVAL_MS - elapsed),
					connection,
				);
			});
		return () => {
			for (const timer of timers) clearTimeout(timer);
		};
	}, [hub, connections, refreshThreads, refreshMessages]);

	// If that did not work, the open chat was still loading, or the list tells of
	// more, something is missing: until it is there, nothing new is marked as seen
	const behindSinceRef = useRef(0);
	useEffect(() => {
		if (isBehind) behindSinceRef.current = Date.now();
	}, [isBehind, visit]);

	useRetry(
		status === 'connected' && isBehind,
		async () => {
			const {current: lastTimes} = lastTimesRef;
			// What was asked before does not know, and since then it may be on its way
			const askedTime = getAskedTime();
			const lastTime = Math.max(
				lastTimes.get(openServiceId!) ?? 0,
				askedTime >= behindSinceRef.current ? askedTime : 0,
			);
			if (Date.now() - lastTime < INTERVAL_MS) return;
			lastTimes.set(openServiceId!, Date.now());
			await hub.runInBackground(refreshMessages);
		},
		{scope: String(visit)},
	);
}
