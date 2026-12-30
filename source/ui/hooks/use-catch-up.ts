import {useEffect, useRef} from 'react';
import type {ConnectionStatus, Connector} from '../../chat/connector.js';
import {useRetry} from './use-retry.js';

// While the live connection is down the open chat is checked every now and
// then: less and less often as long as nothing new arrives
const FIRST_CHECK_MS = 60_000;
const MAX_CHECK_MS = 10 * 60_000;
// Requests made on their own after a reconnection are at least this far apart
const INTERVAL_MS = 60_000;

type CatchUpOptions = {
	readonly connector: Pick<Connector, 'runInBackground'>;
	readonly status: ConnectionStatus;
	/** Goes up every time the connection is back */
	readonly reconnections: number;
	readonly openThreadId: string | undefined;
	/** Whether something is still missing in the open chat */
	readonly isBehind: boolean;
	/** Changes every time a chat is opened */
	readonly visit: number;
	/** Looks for new messages in the open chat, and says if there were any */
	readonly refreshMessages: () => Promise<boolean>;
	readonly refreshThreads: () => Promise<void>;
};

/** Asks for what the live connection did not bring, because it was down. */
export function useCatchUp({
	connector,
	status,
	reconnections,
	openThreadId,
	isBehind,
	visit,
	refreshMessages,
	refreshThreads,
}: CatchUpOptions): void {
	const lastTimeRef = useRef(0);
	const doneRef = useRef(0);

	const isOffline = status === 'disconnected' || status === 'error';
	useEffect(() => {
		if (!openThreadId || !isOffline) return;

		let delay = FIRST_CHECK_MS;
		let timer: NodeJS.Timeout | undefined;
		let isCurrent = true;

		const check = async () => {
			let hasNews = false;
			try {
				hasNews = await connector.runInBackground(refreshMessages);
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
	}, [connector, openThreadId, isOffline, refreshMessages]);

	// Once the live connection is back, load what arrived in the meantime
	useEffect(() => {
		if (status !== 'connected' || doneRef.current === reconnections) return;

		const catchUp = async () => {
			doneRef.current = reconnections;
			lastTimeRef.current = Date.now();
			try {
				await connector.runInBackground(async () => {
					await refreshThreads();
					// The list can take a while: the wait starts from the last request
					lastTimeRef.current = Date.now();
					await refreshMessages();
				});
			} catch {
				// Already logged by the connector; new messages arrive live again
			}
		};

		const elapsed = Date.now() - lastTimeRef.current;
		const timer = setTimeout(catchUp, Math.max(0, INTERVAL_MS - elapsed));
		return () => {
			clearTimeout(timer);
		};
	}, [connector, status, reconnections, refreshThreads, refreshMessages]);

	// If that did not work, the open chat was still loading, or the list tells of
	// more, something is missing: until it is there, nothing new is marked as seen
	useRetry(
		status === 'connected' && isBehind,
		async () => {
			if (Date.now() - lastTimeRef.current < INTERVAL_MS) return;
			lastTimeRef.current = Date.now();
			await connector.runInBackground(refreshMessages);
		},
		{scope: String(visit)},
	);
}
