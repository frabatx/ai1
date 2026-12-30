import {useEffect, useRef} from 'react';
import type {Hub} from '../../chat/hub.js';

// Enough for the service to have what it has just told
const FIRST_WAIT_MS = 1000;
const INTERVAL_MS = 60_000;
// Then it is left to who opens the chat
const MAX_FAILURES = 4;

type IncompleteNewsOptions = {
	readonly hub: Pick<Hub, 'on' | 'off' | 'runInBackground'>;
	readonly getOpenThreadId: () => string | undefined;
	/** Whether something is still missing in the open chat */
	readonly isBehind: () => boolean;
	/** Whether something is on its way that was asked for before the news */
	readonly isLoading: () => boolean;
	readonly refreshMessages: () => Promise<unknown>;
	/** Asks for the list again, for the sake of some of its chats */
	readonly refreshThreads: (threadIds: string[]) => Promise<unknown>;
};

/**
 * Live events can say that something came without saying what. This asks for it,
 * once for all those that come close together.
 */
export function useIncompleteNews(options: IncompleteNewsOptions): void {
	const {hub} = options;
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
			const {current} = optionsRef;
			if (current.isLoading()) {
				plan();
				return;
			}

			const asked = [...threadIds];
			const openThreadId = current.getOpenThreadId();
			threadIds.clear();
			nextTime = Date.now() + INTERVAL_MS;
			try {
				await hub.runInBackground(async () => {
					// Someone else may have asked for it meanwhile
					if (asked.includes(openThreadId ?? '') && current.isBehind()) {
						await current.refreshMessages();
					}

					const others = asked.filter(id => id !== openThreadId);
					if (others.length > 0) await current.refreshThreads(others);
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

		hub.on('incomplete', handleIncomplete);
		return () => {
			isMounted = false;
			clearTimeout(timer);
			hub.off('incomplete', handleIncomplete);
		};
	}, [hub]);
}
