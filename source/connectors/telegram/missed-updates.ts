import type {RpcCallMiddleware, tl} from '@mtcute/core';
import type {BaseTelegramClient} from '@mtcute/core/client.js';

/**
 * After an interruption, the most channels to ask for what was missed one by
 * one: someone can follow hundreds of them
 */
const MAX_CHANNELS = 10;

export type MissedHandlers = {
	/** Something happened in a channel, and nobody will say what */
	readonly onChannel: (channelId: number) => void;
	/** So much happened that nothing of it is told, in every other chat */
	readonly onEverything: () => void;
};

const isBehind = (
	update: tl.TypeUpdate,
): update is tl.RawUpdateChannelTooLong => update._ === 'updateChannelTooLong';

/** Whether something of this channel has already come, to go on from there */
const isFollowed = (
	{updates}: BaseTelegramClient,
	{channelId}: tl.RawUpdateChannelTooLong,
): boolean => updates?.cpts.has(channelId) === true;

/**
 * Looks at what Telegram says was missed. Of the channels that the library
 * cannot catch up with, or too many to do it, the chats are told: each is asked
 * for only if someone opens it.
 */
export const makeMissedMiddleware =
	(
		getLibrary: () => BaseTelegramClient,
		{onChannel, onEverything}: MissedHandlers,
	): RpcCallMiddleware =>
	async (context, next) => {
		const answer: unknown = await next(context);
		if (context.request._ !== 'updates.getDifference') return answer;

		const difference = answer as tl.updates.TypeDifference;
		if (difference._ === 'updates.differenceTooLong') onEverything();
		if (!('otherUpdates' in difference)) return answer;

		const library = getLibrary();
		const {otherUpdates} = difference;
		const followed = otherUpdates
			.filter(update => isBehind(update))
			.filter(update => isFollowed(library, update))
			.slice(0, MAX_CHANNELS);
		const kept = new Set<tl.TypeUpdate>(followed);
		for (const update of otherUpdates) {
			if (isBehind(update) && !kept.has(update)) onChannel(update.channelId);
		}

		return {
			...difference,
			otherUpdates: otherUpdates.filter(
				update => !isBehind(update) || kept.has(update),
			),
		};
	};

/** The same for what comes live, where only the new channels are a problem. */
export function watchMissed(
	library: BaseTelegramClient,
	{onChannel}: Pick<MissedHandlers, 'onChannel'>,
): void {
	library.onServerUpdate.add(container => {
		const updates =
			'updates' in container
				? container.updates
				: container._ === 'updateShort'
					? [container.update]
					: [];
		for (const update of updates) {
			if (isBehind(update) && !isFollowed(library, update)) {
				onChannel(update.channelId);
			}
		}
	});
}
