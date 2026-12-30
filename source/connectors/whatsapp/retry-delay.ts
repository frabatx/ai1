const FIRST_DELAY_MS = 2000;
const MAX_DELAY_MS = 2 * 60_000;

/** How long to wait before trying again: longer each time, without giving up. */
export const getRetryDelay = (attempt: number): number =>
	Math.min(FIRST_DELAY_MS * 2 ** Math.max(0, attempt - 1), MAX_DELAY_MS);
