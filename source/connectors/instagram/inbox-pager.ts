import type {
	DirectInboxFeedResponse,
	DirectInboxFeedResponseThreadsItem,
	IgApiClient,
} from 'instagram-private-api';

type InboxThread = DirectInboxFeedResponseThreadsItem & {folder?: number};

export type InboxFolder = 'primary' | 'general' | 'requests';

const FOLDER_IDS = {primary: 0, general: 1} as const;

/** Reads one section of the inbox, a page at a time. */
export class InboxPager {
	public hasMore = true;
	private cursor?: string;
	private seqId?: number;
	private readonly ig: IgApiClient;
	private readonly folder?: InboxFolder;

	/** @param folder - every accepted chat when missing */
	constructor(ig: IgApiClient, folder?: InboxFolder) {
		this.ig = ig;
		this.folder = folder;
	}

	/** @param limit - how many to ask for: Instagram can give fewer */
	public async next(
		limit: number,
	): Promise<DirectInboxFeedResponseThreadsItem[]> {
		const folderId =
			this.folder && this.folder !== 'requests'
				? FOLDER_IDS[this.folder]
				: undefined;
		const {body} = await this.ig.request.send<DirectInboxFeedResponse>({
			url:
				this.folder === 'requests'
					? '/api/v1/direct_v2/pending_inbox/'
					: '/api/v1/direct_v2/inbox/',
			qs: {
				visual_message_return_type: 'unseen',
				cursor: this.cursor,
				direction: this.cursor ? 'older' : undefined,
				seq_id: this.seqId,
				thread_message_limit: 10,
				persistentBadging: true,
				limit,
				folder: folderId,
			},
		});

		this.hasMore = body.inbox.has_older;
		this.seqId = body.seq_id;
		this.cursor = body.inbox.oldest_cursor;

		// Threads say which folder they are in: trust that over the request
		return (body.inbox.threads as InboxThread[]).filter(
			thread =>
				folderId === undefined ||
				thread.folder === undefined ||
				thread.folder === folderId,
		);
	}
}
