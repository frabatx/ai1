import type {
	DirectThreadFeedResponse,
	IgApiClient,
} from 'instagram-private-api';

/** The most requests for a page, however little comes with each */
const MAX_TURNS = 5;

type RawThread = DirectThreadFeedResponse['thread'];

export type ThreadItems = {
	/** Newest first */
	readonly items: RawThread['items'];
	/** Where the older ones start; missing when there are no more */
	readonly cursor: string | undefined;
	/** Whether who writes still waits for a yes, if Instagram says it */
	readonly pending: unknown;
};

/**
 * Reads what is in a chat, from the latest or from a cursor.
 *
 * @param limit - how many to get: Instagram can give fewer at a time, and then
 * they are asked for until there are enough
 */
export async function readThread(
	ig: IgApiClient,
	threadId: string,
	{limit, cursor}: {readonly limit: number; readonly cursor?: string},
): Promise<ThreadItems> {
	const items: RawThread['items'] = [];
	let next = cursor;
	let pending: unknown;
	let turns = 0;
	do {
		turns++;
		// eslint-disable-next-line no-await-in-loop -- each says where the next starts
		const {body} = await ig.request.send<DirectThreadFeedResponse>({
			url: `/api/v1/direct_v2/threads/${threadId}/`,
			qs: {
				visual_message_return_type: 'unseen',
				cursor: next,
				direction: 'older',
				limit: limit - items.length,
			},
		});
		const {thread} = body;
		items.push(...thread.items);
		pending ??= thread.pending;
		const isMore = thread.has_older && thread.items.length > 0;
		next = isMore && thread.oldest_cursor !== next ? thread.oldest_cursor : '';
	} while (next && items.length < limit && turns < MAX_TURNS);

	// Something new can come between two answers, and move what they have
	const unique = new Map(items.map(item => [item.item_id, item]));
	return {items: [...unique.values()], cursor: next || undefined, pending};
}
