import {useEffect, useRef} from 'react';
import {isConnectionProblem} from '../../utils/error-text.js';

const FIRST_RETRY_MS = 5000;
const MAX_RETRY_MS = 10 * 60_000;
// An attempt without an answer after this long does not hold the next one
const MAX_WAIT_MS = 60_000;

type RetryOptions = {
	/**
	 * When it changes, such as the state of the live connection, the next attempt
	 * comes soon again
	 */
	readonly startAgain?: string;
	/**
	 * What the attempts are for, such as the open chat: the answer to one made
	 * for something else counts no more, and does not hold the next one
	 */
	readonly scope?: string;
	/** Called when the problem is not the connection: trying again is no use */
	readonly onGiveUp?: (error: unknown) => void;
};

/**
 * Tries again on its own what failed for lack of connection, one attempt at a
 * time and less and less often, for as long as it is needed.
 */
export function useRetry(
	isNeeded: boolean,
	work: () => Promise<void>,
	{startAgain, scope, onGiveUp}: RetryOptions = {},
): void {
	const handlersRef = useRef({isNeeded, work, scope, onGiveUp});
	handlersRef.current = {isNeeded, work, scope, onGiveUp};
	const startedAtRef = useRef(0);

	useEffect(() => {
		startedAtRef.current = 0;
	}, [scope]);

	useEffect(() => {
		if (!isNeeded) return;

		let delay = FIRST_RETRY_MS;
		let timer: NodeJS.Timeout | undefined;
		let isCurrent = true;

		const attempt = async () => {
			const startedAt = Date.now();
			if (startedAt - startedAtRef.current > MAX_WAIT_MS) {
				startedAtRef.current = startedAt;
				try {
					await handlersRef.current.work();
				} catch (error) {
					if (!isConnectionProblem(error)) {
						isCurrent = false;
						// Also when the next attempts started again in the meantime
						const {current} = handlersRef;
						if (current.isNeeded && current.scope === scope) {
							current.onGiveUp?.(error);
						}
					}
				}

				if (startedAtRef.current === startedAt) startedAtRef.current = 0;
			}

			if (!isCurrent) return;
			delay = Math.min(delay * 2, MAX_RETRY_MS);
			timer = setTimeout(attempt, delay);
		};

		timer = setTimeout(attempt, delay);

		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	}, [isNeeded, startAgain, scope]);
}
