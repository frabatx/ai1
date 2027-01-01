import {remember} from '../utils/remember.js';
import type {Hub} from './hub.js';
import type {Message, MessagePage, Thread, ThreadPage} from './types.js';
import {ReadState, SETTLE_MS} from './read-state.js';
import {
	appendThreads,
	getUpdated,
	keepChanges,
	receiveInList,
	refreshThreadList,
	replaceThread,
	updateThreadByMessage,
} from './thread-utils.js';

type InboxHub = Pick<Hub, 'folders' | 'getService' | 'markAsSeen'>;

type FolderList = ThreadPage & {
	/** The `now()` of when its first page was asked for, and the time */
	readonly askedAt: number;
	readonly loadedAt: number;
};

/** A page of the list, and the `now()` of when it was asked for */
type Page = ThreadPage & {
	readonly askedAt: number;
};

/**
 * The chats of every folder as they are now, whichever is on screen. The screen
 * only copies them: what changes here changes everywhere at once.
 */
export class Inbox {
	public readonly readState: ReadState;
	private readonly lists = new Map<string, FolderList>();
	/** Opened without being in a list, such as those found by searching */
	private readonly others = new Map<string, Thread>();
	/** When each chat changed, for the answers asked for before that */
	private readonly changedAt = new Map<string, number>();
	/** What each message became, or nothing if it was taken back, and when */
	private readonly edits = new Map<
		string,
		{readonly at: number; readonly message?: Message}
	>();

	private readonly accepted = new Map<string, {at: number; clock: number}>();

	private readonly hub: InboxHub;

	constructor(hub: InboxHub) {
		this.hub = hub;
		this.readState = new ReadState(
			async (...receipt) => hub.markAsSeen(...receipt),
			threadId => hub.getService(threadId).id,
		);
	}

	/** Goes up at every call: to know what an answer cannot know yet. */
	public now(): number {
		return this.readState.now();
	}

	public getList(folder: string): FolderList | undefined {
		const list = this.lists.get(folder);
		return list && {...list, threads: this.readState.apply(list.threads)};
	}

	public isListed(threadId: string): boolean {
		return this.findListed(threadId) !== undefined;
	}

	public getThread(threadId: string): Thread | undefined {
		const thread = this.findListed(threadId) ?? this.others.get(threadId);
		return thread && this.readState.apply([thread])[0];
	}

	/** Puts the first page of a folder on top of what was there. */
	public addFirstPage(
		folder: string,
		{threads: loaded, hasMore, askedAt, isIncomplete}: Page,
	): void {
		const list = this.lists.get(folder);
		// A newer answer came first
		if (list && askedAt < list.askedAt) return;

		const current = list?.threads ?? [];
		const threads = this.bringUpToDate(folder, loaded, askedAt);
		this.readState.addThreads(threads, askedAt);
		const page = keepChanges(threads, current, id =>
			this.hasChanged(id, askedAt),
		);
		this.lists.set(folder, {
			// A partial page is not evidence that the other chats went away.
			threads: isIncomplete
				? appendThreads(page, current)
				: refreshThreadList(current, page, hasMore),
			...(isIncomplete ? {isIncomplete} : {}),
			hasMore,
			askedAt,
			loadedAt: Date.now(),
		});
	}

	public addNextPage(
		folder: string,
		{threads: loaded, hasMore, askedAt, isIncomplete}: Page,
	): void {
		const list = this.lists.get(folder);
		// If the list started again in the meantime, so do its pages
		if (!list || askedAt < list.askedAt) return;

		const threads = this.bringUpToDate(folder, loaded, askedAt);
		this.readState.addThreads(threads, askedAt);
		const fresh = new Map(
			threads
				.filter(({id}) => !this.hasChanged(id, askedAt))
				.map(thread => [thread.id, thread]),
		);
		this.lists.set(folder, {
			...list,
			...(isIncomplete ? {isIncomplete} : {}),
			threads: appendThreads(
				list.threads.map(thread => fresh.get(thread.id) ?? thread),
				threads,
			),
			hasMore,
		});
	}

	/** Takes note of the latest messages of a chat. */
	public addPage(
		threadId: string,
		{messages, activity, cursor, isRequest}: MessagePage,
		askedAt: number,
	): void {
		if (isRequest !== undefined) this.setRequest(threadId, isRequest);
		const items = activity ? [...messages, activity] : messages;
		this.readState.addPage(threadId, items, {askedAt, isWhole: !cursor});
	}

	/** Makes a folder load again when it is opened. */
	public expire(folder: string): void {
		const list = this.lists.get(folder);
		if (list) this.lists.set(folder, {...list, loadedAt: 0});
	}

	/** The folders of a service load again when they are opened, but for some. */
	public expireOthers(serviceId: string, kept: readonly string[]): void {
		for (const {id, service} of this.hub.folders) {
			if (service.id === serviceId && !kept.includes(id)) this.expire(id);
		}
	}

	/** Takes note of a chat that may not be in any list, and returns it. */
	public open(thread: Thread): Thread {
		this.readState.dismissNotices(thread.id);
		const known = this.getThread(thread.id);
		const isNewer = !known || known.lastActivity < thread.lastActivity;
		if (isNewer) this.readState.addThreads([thread], this.now());
		// It can leave its list while it is open
		this.others.set(thread.id, isNewer ? thread : known);
		return this.getThread(thread.id) ?? thread;
	}

	/** Takes note of what comes live, and says whether the user should know. */
	public receive(message: Message): boolean {
		const isNews = this.readState.receive(message);
		this.change(message.threadId, threads =>
			receiveInList(threads, message, isNews),
		);
		return isNews;
	}

	/** A message sent from here, unless the service already sent it back. */
	public addOwn(message: Message): void {
		if (this.readState.wasReceived(message.id)) return;
		this.change(message.threadId, threads =>
			updateThreadByMessage(threads, message),
		);
	}

	/** Something told before is no longer as it was. */
	public changeMessage(message: Message): void {
		remember(this.edits, message.id, {at: this.now(), message});
		this.changeLast(message.threadId, last =>
			last.id === message.id ? getUpdated(last, message) : last,
		);
	}

	/** What was taken back is no longer to read, nor the last thing of a chat. */
	public removeMessages(threadId: string, messageIds: readonly string[]): void {
		this.readState.remove(threadId, messageIds);
		for (const id of messageIds) remember(this.edits, id, {at: this.now()});
		this.changeLast(threadId, last =>
			messageIds.includes(last.id) ? undefined : last,
		);
	}

	/** A chat as the service says it is now. */
	public changeThread(thread: Thread): void {
		this.readState.addThreads([thread], this.now());
		this.change(thread.id, threads => replaceThread(threads, thread));
	}

	/** @param last - the last message they have seen */
	public setSeenByOthers(last: Message): void {
		const {id: seenId, threadId, timestamp: seenAt} = last;
		this.change(threadId, threads =>
			threads.map(thread =>
				thread.id === threadId ? {...thread, seenAt, seenId} : thread,
			),
		);
	}

	/** A request that was accepted is now in one of the other folders. */
	public accept(thread: Thread): void {
		const serviceId = this.hub.getService(thread.id).id;
		const requests = this.hub.folders.filter(
			({isRequests, service}) => isRequests && service.id === serviceId,
		);
		for (const {id: folder} of requests) {
			const list = this.lists.get(folder);
			if (!list) continue;
			this.lists.set(folder, {
				...list,
				threads: list.threads.filter(({id}) => id !== thread.id),
			});
		}

		this.accepted.set(thread.id, {at: this.now(), clock: Date.now()});
		this.expireOthers(
			serviceId,
			requests.map(({id}) => id),
		);
		this.others.set(thread.id, thread);
		this.setRequest(thread.id, false);
	}

	/** The list may not know, or not anymore. */
	private setRequest(threadId: string, isRequest: boolean): void {
		if (Boolean(this.getThread(threadId)?.isRequest) === isRequest) return;
		this.change(threadId, threads =>
			threads.map(thread =>
				thread.id === threadId ? {...thread, isRequest} : thread,
			),
		);
	}

	/** A page with what changed since it was asked for. */
	private bringUpToDate(
		folder: string,
		threads: Thread[],
		askedAt: number,
	): Thread[] {
		return this.leaveAccepted(folder, threads, askedAt).map(thread => {
			const edit = this.edits.get(thread.lastMessage?.id ?? '');
			return edit && edit.at > askedAt
				? {...thread, lastMessage: edit.message}
				: thread;
		});
	}

	/** Takes out of the requests those accepted, which can still be there. */
	private leaveAccepted(
		folder: string,
		threads: Thread[],
		askedAt: number,
	): Thread[] {
		const {folders} = this.hub;
		if (!folders.find(({id}) => id === folder)?.isRequests) return threads;
		return threads.filter(({id}) => {
			const accepted = this.accepted.get(id);
			return (
				!accepted ||
				(accepted.at < askedAt && Date.now() - accepted.clock > SETTLE_MS)
			);
		});
	}

	private findListed(threadId: string): Thread | undefined {
		for (const {threads} of this.lists.values()) {
			const found = threads.find(({id}) => id === threadId);
			if (found) return found;
		}

		return undefined;
	}

	private changeLast(
		threadId: string,
		update: (last: Message) => Message | undefined,
	): void {
		this.change(threadId, threads =>
			threads.map(thread =>
				thread.id === threadId && thread.lastMessage
					? {...thread, lastMessage: update(thread.lastMessage)}
					: thread,
			),
		);
	}

	private hasChanged(threadId: string, askedAt: number): boolean {
		return (this.changedAt.get(threadId) ?? 0) > askedAt;
	}

	private change(
		threadId: string,
		update: (threads: Thread[]) => Thread[],
	): void {
		this.changedAt.set(threadId, this.now());
		for (const [folder, list] of this.lists) {
			this.lists.set(folder, {...list, threads: update(list.threads)});
		}

		const other = this.others.get(threadId);
		if (other) this.others.set(threadId, update([other])[0]!);
	}
}
