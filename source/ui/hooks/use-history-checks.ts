import {useEffect} from 'react';
import type {History} from '../../chat/history.js';
import type {Hub} from '../../chat/hub.js';

/** Spread the checks out. Waking from sleep cannot start a backlog of timers. */
const MINUTE = 60_000;

export function useHistoryChecks(
	hub: Hub,
	history: History,
	onChange: () => void,
): void {
	useEffect(() => {
		const controller = new AbortController();
		const timers: NodeJS.Timeout[] = [];
		for (const service of hub.services) {
			const interval = service.historyCheckMs;
			if (!interval) continue;
			const tick = async () => {
				if (hub.getStatus(service.id) !== 'connected') return;
				const id = history.nextCheck(
					thread => hub.getService(thread) === service,
					interval,
				);
				if (!id) return;
				try {
					await hub.runInBackground(async () => {
						if (
							controller.signal.aborted ||
							hub.getStatus(service.id) !== 'connected'
						)
							return;
						const pending = history.load(id, true);
						onChange();
						await pending;
					});
				} catch {
					// History keeps the warning and retries the failed check.
				} finally {
					if (!controller.signal.aborted) onChange();
				}
			};

			timers.push(setInterval(tick, Math.min(interval, MINUTE)));
		}

		return () => {
			controller.abort();
			for (const timer of timers) clearInterval(timer);
		};
	}, [hub, history, onChange]);
}
