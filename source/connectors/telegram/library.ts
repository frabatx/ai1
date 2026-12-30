import {
	MemoryStorage,
	networkMiddlewares,
	type UpdatesManagerParams,
} from '@mtcute/core';
import {BaseTelegramClient} from '@mtcute/core/client.js';
import {
	makeMissedMiddleware,
	watchMissed,
	type MissedHandlers,
} from './missed-updates.js';
import {findKnownServers, nodeParts} from './platform.js';
import type {RequestGuard} from './request-guard.js';
import type {AppCodes} from './session.js';

const FIRST_DELAY_MS = 2000;
const MAX_DELAY_MS = 2 * 60_000;
/** Without these a connection that died can look open for minutes */
const PING_EVERY_MS = 30_000;
/** How many times to ask again when Telegram has a problem of its own */
const MAX_RETRIES = 5;

type LibraryOptions = {
	readonly guard: RequestGuard;
	/** Nothing to receive what happens in the chats, as while logging in */
	readonly updates?: UpdatesManagerParams | false;
	/** Why there is no connection, each time it is lost or does not open */
	readonly onDrop?: (reason: unknown) => void;
	/** What happened in the chats and will not be told */
	readonly missed?: MissedHandlers;
};

/** Longer and longer, and never giving up */
export const getReconnectDelay = (failures: number): number =>
	Math.min(FIRST_DELAY_MS * 2 ** Math.max(0, failures - 1), MAX_DELAY_MS);

/**
 * The library that talks to Telegram, set up so that everything it learns stays
 * in memory. It connects only when it is told to.
 */
export function makeLibrary(
	{apiId, apiHash}: AppCodes,
	{guard, updates, onDrop, missed}: LibraryOptions,
): BaseTelegramClient {
	const library: BaseTelegramClient = new BaseTelegramClient({
		...nodeParts,
		apiId,
		apiHash,
		storage: new MemoryStorage(),
		updates,
		reconnectionStrategy({lastError, consequentFails}) {
			onDrop?.(lastError);
			return getReconnectDelay(consequentFails);
		},
		network: {
			pingInterval: PING_EVERY_MS,
			middlewares: [
				...(missed ? [makeMissedMiddleware(() => library, missed)] : []),
				guard.middleware,
				...networkMiddlewares.basic({
					// Short waits go by in silence
					floodWaiter: {onBeforeWait: () => undefined},
					internalErrors: {
						maxRetries: MAX_RETRIES,
						// It already has it: it would say so each time
						exceptErrors: ['RANDOM_ID_DUPLICATE'],
					},
				}),
			],
		},
	});
	// Telegram would be asked where its servers are, and again every hour
	Object.assign(library.mt.network.config, {
		findOptions: async (wanted: Parameters<typeof findKnownServers>[0]) =>
			findKnownServers(wanted),
		update: async () => undefined,
	});
	if (missed) watchMissed(library, missed);
	return library;
}
