import {useEffect, useRef} from 'react';
import type {Connector} from '../../chat/connector.js';

// Enough for the service to have what it has just told
const FIRST_WAIT_MS = 1000;
const INTERVAL_MS = 60_000;
// Then it is left to who opens the chat
const MAX_FAILURES = 4;

type IncompleteNewsOptions = {
	readonly connector: Pick<Connector, 'on' | 'off' | 'runInBackground'>;
	readonly getOpenThreadId: () => string | undefined;
	/** Whether something is on its way that was asked for before the news */
	readonly isLoading: () => boolean;
	readonly refreshMessages: () => Promise<unknown>;
	readonly refreshThreads: () => Promise<unknown>;
};

/**
 * Live events can say that something came without saying what. This asks for it,
 * once for all those that come close together.
 */
export function useIncompleteNews(options: IncompleteNewsOptions): void {
	const {connector} = options;
	const optionsRef = useRef(options);
	optionsRef.current = options;

	useEffect(() => {
		const threadIds = new Set<string>();
		let timer: NodeJS.Timeout | undefined;
		let nextTime = 0;
		let failures = 0;
		let isMounted = true;

		const plan = () => {
			timer ??= setTimeout(ask, Math.max(FIRST_WAIT_MS, nextTime - Date.now()));
		};

		const ask = async () => {
			timer = undefined;
			const {getOpenThreadId, isLoading, refreshMessages, refreshThreads} =
				optionsRef.current;
			if (isLoading()) {
				plan();
				return;
			}

			const asked = [...threadIds];
			const openThreadId = getOpenThreadId();
			threadIds.clear();
			nextTime = Date.now() + INTERVAL_MS;
			try {
				await connector.runInBackground(async () => {
					if (asked.includes(openThreadId ?? '')) await refreshMessages();
					if (asked.some(id => id !== openThreadId)) await refreshThreads();
				});
				failures = 0;
			} catch {
				// Already logged by the connector. Each time it waits longer
				failures++;
				nextTime = Date.now() + INTERVAL_MS * 2 ** failures;
				if (!isMounted || failures > MAX_FAILURES) return;
				for (const id of asked) threadIds.add(id);
				plan();
			}
		};

		const handleIncomplete = (threadId: string) => {
			threadIds.add(threadId);
			plan();
		};

		connector.on('incomplete', handleIncomplete);
		return () => {
			isMounted = false;
			clearTimeout(timer);
			connector.off('incomplete', handleIncomplete);
		};
	}, [connector]);
}
