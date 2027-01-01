import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {EventEmitter} from 'node:events';
import type {
	DirectInboxFeedResponseThreadsItem,
	DirectInboxFeedResponseUsersItem,
	DirectThreadFeedResponseItemsItem,
	UserRepositorySearchResponseUsersItem,
} from 'instagram-private-api';
import open from 'open';
import Fuse from 'fuse.js';
import type {IgApiClientExt, RealtimeClient} from 'instagram_mqtt';
import {startBrowserPreview} from '../../media/browser-preview.js';
import type {VideoCall} from '../../chat/video-call.js';
import type {
	ConnectionStatus,
	Connector,
	ConnectorEvents,
	PageOptions,
	ServiceReport,
	TextOptions,
} from '../../chat/connector.js';
import {SETTLE_MS} from '../../chat/read-state.js';
import {isUncertain, UncertainSendError} from '../../chat/send-problem.js';
import type {
	MediaFile,
	Message,
	MessagePage,
	Post,
	Thread,
	ThreadPage,
	User,
} from '../../chat/types.js';
import {withOpenCount} from '../../chat/view-once.js';
import {startDownload, type MediaDownload} from '../../media/media-download.js';
import type {Photo} from '../../media/photo.js';
import type {MediaToSend, MediaView, Video} from '../../media/to-send.js';
import {getErrorText, isConnectionProblem} from '../../utils/error-text.js';
import {createContextualLogger} from '../../utils/logger.js';
import {remember} from '../../utils/remember.js';
import {sanitizeDeep, sanitizeText} from '../../utils/safe-content.js';
import type {InstagramAccount} from './account.js';
import {InboxPager, type InboxFolder} from './inbox-pager.js';
import {parseTyping} from './typing.js';
import {LiveConnection} from './live-connection.js';
import {fetchMedia} from './media-server.js';
import {
	getSeenByOthersAt,
	isHiddenItem,
	parseMessageItem,
	parseReactionEvent,
	parseSeenEvent,
} from './message-parser.js';
import {
	explainLostAnswer,
	sendUploadedPhoto,
	uploadPhoto,
} from './photo-sender.js';
import {toPost, type RawMedia} from './rich-media-parser.js';
import {
	describeServers,
	explainUntrustedServer,
	isConnectionStrict,
} from './secure-connections.js';
import {instagramSettings} from './settings.js';
import {describeShape} from './shape.js';
import {readThread} from './thread-page.js';
import {trustPost} from './trusted-media.js';

// The chats a search looks into are asked for again after this long
const SEARCH_CACHE_MS = 5 * 60_000;
const MAX_SEARCH_RESULTS = 10;
/** How many chats a search looks into */
const SEARCHED = 20;
/** The most requests for a page of chats, however few come with each */
const MAX_TURNS = 5;
/** Where a message still being talked about is */
const RECENT = 30;
/** The other services do not wait for this one longer */
const MAX_OPENING_MS = 8000;
// 0 finds only the same words, 1 finds everything
const SEARCH_THRESHOLD = 0.3;

/** What Instagram says of a message it took, in one of these places */
type BroadcastResponse = {
	item_id?: string;
	payload?: {item_id?: string};
	message_metadata?: ReadonlyArray<{item_id?: string}>;
};

const getName = ({
	pk,
	username,
	full_name: fullName,
}: DirectInboxFeedResponseUsersItem | UserRepositorySearchResponseUsersItem) =>
	username || fullName || `User_${pk}`;

/** Close friends first, then who the user follows */
const getCloseness = ({
	friendship_status: status,
}: UserRepositorySearchResponseUsersItem) =>
	status?.is_bestie ? 2 : status?.following ? 1 : 0;

/** The chats of an Instagram account. */
export class InstagramClient
	// eslint-disable-next-line unicorn/prefer-event-target
	extends EventEmitter<ConnectorEvents>
	implements Connector
{
	public readonly folders = [
		{id: 'primary', label: 'Primary'},
		{id: 'general', label: 'General'},
		{id: 'requests', label: 'Requests', isRequests: true},
	] as const;

	public readonly settings = instagramSettings;

	private readonly account: InstagramAccount;
	private readonly ig: IgApiClientExt;
	private readonly logger = createContextualLogger('InstagramClient');

	private realtime: RealtimeClient | undefined;
	private liveConnection: LiveConnection | undefined;
	private status: ConnectionStatus = 'disconnected';
	private isLiveLost = false;
	private isClosed = false;
	private problem: string | undefined;

	/**
	 * Whether a chat is a request, by its id: who wrote it must not notice
	 * anything until the user accepts. Older answers than `since` do not count
	 */
	private readonly requests = new Map<
		string,
		{readonly isRequest: boolean; readonly since: number}
	>();

	private lastMoment = 0;
	/** The numbers of the photos that may have arrived, by chat and content */
	private readonly unconfirmedPhotos = new Map<string, string>();
	/** How many times each view-once photo or video was opened from here */
	private readonly openCounts = new Map<string, number>();
	/** What a reply has to say of the message it answers, by its id */
	private readonly clientContexts = new Map<string, string>();
	/** Names of people, by their id */
	private readonly usernames = new Map<string, string>();

	private readonly webThreads = new Map<string, string>();
	private readonly inboxPagers = new Map<string, InboxPager>();
	private searchable: {threads: Thread[]; loadedAt: number} | undefined;

	constructor(account: InstagramAccount) {
		super();
		this.account = account;
		this.ig = account.ig;
		account.onLoginRequired = () => {
			this.stopLive();
			this.reportProblem(
				'Instagram asks you to log in again: quit and run "ai1 login instagram"',
			);
		};
	}

	/** Each photo or video is a message of its own */
	public get maxMediaTogether() {
		return 1;
	}

	public getUsername(): string | undefined {
		return this.account.getUsername()?.toLowerCase();
	}

	/**
	 * Starts receiving what happens, with the session of the account. With a slow
	 * network it goes on later.
	 */
	public async open(): Promise<void> {
		let timer: NodeJS.Timeout | undefined;
		await Promise.race([
			Promise.all([this.openLiveOrTell(), this.account.imitateOpening()]),
			new Promise(resolve => {
				timer = setTimeout(resolve, MAX_OPENING_MS);
			}),
		]);
		clearTimeout(timer);
		// What comes before it is connected has to be asked for
		if (this.status === 'connecting') this.setStatus('disconnected');
	}

	/** To call when leaving: the live connection would keep the app open. */
	public async close(): Promise<void> {
		this.isClosed = true;
		await this.liveConnection?.close();
	}

	public getStatus(): ConnectionStatus {
		return this.status;
	}

	public getProblem(): string | undefined {
		return this.problem;
	}

	public isLost(): boolean {
		return this.isLiveLost;
	}

	public async reconnect(): Promise<void> {
		if (this.isClosed || this.status !== 'error') return;

		this.stopLive();
		try {
			await this.openLive();
			this.problem = undefined;
		} catch (error) {
			this.isLiveLost = isConnectionProblem(error);
			this.setStatus('error');
			throw error;
		}
	}

	/** Its requests stay under the limit for automatic ones. */
	public async runInBackground<T>(work: () => Promise<T>): Promise<T> {
		return this.account.guard.runInBackground(work);
	}

	public getReport(): ServiceReport[] {
		const usage = this.account.guard.getUsage();
		const report: ServiceReport[] = [
			{
				text: `Requests to Instagram: ${usage.lastHour} in the last hour (${usage.background} automatic), ${usage.total} since you opened the app`,
			},
			isConnectionStrict()
				? {text: `Checked servers: ${describeServers()}`}
				: {
						text: 'Strict connection is off: who controls the network could read your messages',
						isWarning: true,
					},
		];
		if (usage.pausedUntil) {
			const time = usage.pausedUntil.toLocaleTimeString([], {
				hour: '2-digit',
				minute: '2-digit',
			});
			report.push({
				text: `Instagram asked to slow down: requests are paused until ${time}`,
				isWarning: true,
			});
		}

		return report;
	}

	public async getThreads(
		folder: string,
		{limit, isNextPage = false}: PageOptions & {readonly isNextPage?: boolean},
	): Promise<ThreadPage> {
		return this.attempt('load the chats', async () => {
			let pager = this.inboxPagers.get(folder);
			if (!isNextPage || !pager) {
				pager = new InboxPager(this.ig, folder as InboxFolder);
				this.inboxPagers.set(folder, pager);
			}

			return {
				threads: await this.loadPage(pager, limit, folder === 'requests'),
				hasMore: pager.hasMore,
			};
		});
	}

	/** Finds the latest chats with a similar title. */
	public async searchThreads(query: string): Promise<Thread[]> {
		return this.attempt('search the chats', async () => {
			const fuse = new Fuse(await this.getSearchable(), {
				keys: ['title'],
				threshold: SEARCH_THRESHOLD,
			});
			return fuse
				.search(query, {limit: MAX_SEARCH_RESULTS})
				.map(({item}) => ({...item, isRequest: this.isRequest(item.id)}));
		});
	}

	public async searchPeople(query: string): Promise<Thread[]> {
		return this.attempt('search the people', async () => {
			const {users} = await this.ig.user.search(query);
			return [...(users ?? [])]
				.sort((a, b) => getCloseness(b) - getCloseness(a))
				.map(user => {
					const personId = String(user.pk);
					this.usernames.set(personId, getName(user));
					const fullName = user.full_name ? ` (${user.full_name})` : '';
					return {
						id: `person_${personId}`,
						personId,
						title: sanitizeText(`${user.username}${fullName}`),
						users: [this.toUser(user)],
						lastActivity: new Date(),
						unread: false,
						muted: false,
					};
				});
		});
	}

	public async openPerson(personId: string): Promise<Thread> {
		const askedAt = this.getMoment();
		return this.attempt('open the chat with someone', async () => {
			const {thread} = await this.ig.directThread.getByParticipants([personId]);
			if (!thread) throw new Error('This chat cannot be opened');

			return this.toThread(
				thread as unknown as DirectInboxFeedResponseThreadsItem,
				askedAt,
			);
		});
	}

	public async getMessages(
		threadId: string,
		options: PageOptions & {readonly cursor?: string},
	): Promise<MessagePage> {
		const askedAt = this.getMoment();
		return this.attempt('load the messages', async () => {
			const page = await readThread(this.ig, threadId, options);
			const {items, cursor, pending} = page;
			// The list does not always say it
			this.noteRequest(threadId, pending, askedAt);
			const parse = (item: (typeof items)[number], isPreview = false) =>
				this.parseItem(item, threadId, isPreview);
			const messages = items
				.map(item => parse(item))
				.filter((message): message is Message => message !== undefined);
			const activity = items
				.filter(item => isHiddenItem(item))
				.map(item => parse(item, true))
				.find(item => item && !item.isOutgoing);

			return {
				messages: messages.reverse(),
				cursor,
				activity,
				isRequest: this.isRequest(threadId),
			};
		});
	}

	public async getMessage(
		threadId: string,
		messageId: string,
	): Promise<Message | undefined> {
		const {messages} = await this.getMessages(threadId, {limit: RECENT});
		return messages.find(({id}) => id === messageId);
	}

	/** A post, reel or story shared with only a preview. */
	public async getPost(id: string): Promise<Post | undefined> {
		const {items} = await this.ig.media.info(id);
		const post = toPost(items[0] as unknown as RawMedia);
		return post && trustPost(sanitizeDeep(post));
	}

	public download({ref}: MediaFile): MediaDownload {
		return startDownload(signal => fetchMedia(ref, signal));
	}

	public videoCall(threadId: string): VideoCall | undefined {
		if (this.isRequest(threadId) || !/^\d{1,50}$/.test(threadId))
			return undefined;
		const webId = this.webThreads.get(threadId) ?? threadId;
		if (!/^\d{1,50}$/.test(webId)) return undefined;
		return {
			kind: 'external',
			mirror: async context => startBrowserPreview(context, webId, open),
			async open() {
				await open(`https://www.instagram.com/direct/t/${webId}/`);
			},
		};
	}

	public getWebAddress({ref}: MediaFile): string {
		return ref;
	}

	public async markAsSeen(
		threadId: string,
		messageId: string,
		isLive: boolean,
	): Promise<void> {
		this.assertAccepted(threadId);
		if (isLive) {
			this.account.guard.assertNotPaused();
			if (this.status === 'connected' && this.realtime?.direct) {
				try {
					await this.realtime.direct.markAsSeen({threadId, itemId: messageId});
					return;
				} catch {
					if (this.isClosed) return;
					this.logger.warn('Not marked as seen live: asking for it instead');
				}
			}
		}

		await this.attempt('mark as seen', async () =>
			this.ig.entity.directThread(threadId).markItemSeen(messageId),
		);
	}

	/** Puts a chat back among those to read. The others are not told. */
	public async markAsUnread(threadId: string): Promise<void> {
		this.assertAccepted(threadId);
		await this.attempt('mark a chat as unread', async () =>
			this.ig.request.send({
				url: `/api/v1/direct_v2/threads/${threadId}/mark_unread/`,
				method: 'POST',
				form: this.getForm(),
			}),
		);
	}

	/** Accepts a message request, moving the chat to the main inbox. */
	public async acceptRequest(threadId: string): Promise<void> {
		await this.attempt('accept a request', async () =>
			this.ig.request.send({
				url: `/api/v1/direct_v2/threads/${threadId}/approve/`,
				method: 'POST',
				form: this.getForm(),
			}),
		);
		// For a while an answer can still have it among the requests
		const since = this.getMoment() + SETTLE_MS;
		this.requests.set(threadId, {isRequest: false, since});
	}

	public async markAsOpened(
		threadId: string,
		messageId: string,
		isReplay: boolean,
	): Promise<void> {
		this.assertAccepted(threadId);
		// Nobody would see it
		if (this.isClosed) throw new Error('The app is closing');
		const action = isReplay ? 'item_replayed' : 'item_seen';
		await this.attempt('mark as opened', async () =>
			this.ig.request.send({
				url: `/api/v1/direct_v2/visual_threads/${threadId}/${action}/`,
				method: 'POST',
				form: this.ig.request.sign({
					...this.getForm(),
					_uid: this.ig.state.cookieUserId,
					// Ids don't fit in a JavaScript number, so no JSON.stringify
					item_ids: `[${messageId}]`,
					...(isReplay ? {} : {target_item_type: 'raven_media'}),
				}),
			}),
		);
		this.openCounts.set(messageId, isReplay ? 2 : 1);
	}

	public getMentionUsers(users: readonly User[]): readonly User[] {
		return users.filter(
			({id, username}) =>
				id !== this.ig.state.cookieUserId && /^[\w.]+$/.test(username),
		);
	}

	public async sendText(
		threadId: string,
		text: string,
		{replyTo, mentions}: TextOptions,
	): Promise<string> {
		this.assertAccepted(threadId);
		// Instagram identifies people by @username in the DM itself. A dotted
		// handle must not be sent as a web link by the library.
		for (const {offset, length, userId} of mentions ?? []) {
			const name = this.usernames.get(userId);
			if (name && text.slice(offset, offset + length) !== '@' + name) {
				throw new Error(
					'This Instagram username changed. Select the person again',
				);
			}
		}

		return this.broadcast('The message', async () => {
			// These two are all it uses of the message
			const original = replyTo && {
				item_id: replyTo.id,
				client_context: this.clientContexts.get(replyTo.id),
			};
			return this.ig.entity
				.directThread(threadId)
				.broadcastText(
					text,
					original as unknown as DirectThreadFeedResponseItemsItem | undefined,
					Boolean(mentions?.length),
				);
		});
	}

	/** Of what is sent from here, only photos can disappear */
	public getMediaViews(
		_threadId: string,
		kind: MediaToSend['kind'],
	): readonly MediaView[] {
		return kind === 'photo' ? ['keep', 'once', 'replayable'] : ['keep'];
	}

	public async sendMedia(
		threadId: string,
		media: readonly MediaToSend[],
		view: MediaView,
	): Promise<string[]> {
		this.assertAccepted(threadId);
		const canBe = ({kind}: MediaToSend) =>
			this.getMediaViews(threadId, kind).includes(view);
		if (!media.every(item => canBe(item))) {
			throw new Error('On Instagram a video cannot disappear');
		}

		const ids: string[] = [];
		for (const item of media) {
			// eslint-disable-next-line no-await-in-loop -- they arrive in this order
			const id = await (item.kind === 'photo'
				? this.sendPhoto(threadId, item, view)
				: this.sendVideo(threadId, item));
			ids.push(id);
		}

		return ids;
	}

	public async sendReaction(
		threadId: string,
		messageId: string,
		emoji: string,
	): Promise<void> {
		this.assertAccepted(threadId);
		const direct = this.status === 'connected' && this.realtime?.direct;
		if (!direct) {
			throw new Error('Reactions need the live connection: wait for it');
		}

		await this.attempt('send a reaction', async () =>
			direct.sendReaction({
				threadId,
				itemId: messageId,
				emoji,
				reactionStatus: 'created',
			}),
		);
	}

	public async unsend(threadId: string, messageId: string): Promise<void> {
		this.assertAccepted(threadId);
		await this.attempt('take back a message', async () =>
			this.ig.entity.directThread(threadId).deleteItem(messageId),
		);
	}

	private async sendPhoto(
		threadId: string,
		photo: Photo,
		view: MediaView,
	): Promise<string> {
		return this.attempt('send a photo', async () => {
			const content = createHash('sha256').update(photo.data).digest('hex');
			const key = `${threadId}:${view}:${content}`;
			// The same number tells Instagram that it is not another photo
			const sendingId = this.unconfirmedPhotos.get(key) ?? photo.sendingId;
			const ready = {...photo, sendingId};
			const attachmentId = await this.account.guard.run(async () =>
				explainUntrustedServer(async () => uploadPhoto(this.ig, ready, view)),
			);
			const itemId = await sendUploadedPhoto(
				this.ig,
				threadId,
				attachmentId,
				ready,
				view,
			).catch((error: unknown) => {
				const problem = explainLostAnswer('The photo', error);
				if (isUncertain(problem)) this.unconfirmedPhotos.set(key, sendingId);
				throw problem;
			});
			this.unconfirmedPhotos.delete(key);
			return itemId;
		});
	}

	private async sendVideo(threadId: string, {data}: Video): Promise<string> {
		return this.broadcast('The video', async () =>
			this.ig.entity
				.directThread(threadId)
				.broadcastVideo({video: Buffer.from(data)}),
		);
	}

	/** Sends something, and returns the id of the message */
	private async broadcast(
		what: string,
		send: () => Promise<unknown>,
	): Promise<string> {
		return this.attempt('send', async () => {
			const answer = (await send().catch((error: unknown) => {
				throw explainLostAnswer(what, error);
			})) as BroadcastResponse | undefined;
			const id =
				answer?.payload?.item_id ??
				answer?.item_id ??
				answer?.message_metadata?.[0]?.item_id;
			if (!id) throw new UncertainSendError(what);
			return id;
		});
	}

	/** Runs `work`, leaving in the logs what went wrong. */
	private async attempt<T>(what: string, work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} catch (error) {
			this.logger.error(`Failed to ${what}`, error);
			throw error;
		}
	}

	/** What Instagram wants in every form */
	private getForm() {
		const {cookieCsrfToken, uuid} = this.ig.state;
		return {_csrftoken: cookieCsrfToken, _uuid: uuid};
	}

	/** At least `limit` chats, if there are as many */
	private async loadPage(
		pager: InboxPager,
		limit: number,
		isRequests: boolean,
	): Promise<Thread[]> {
		const askedAt = this.getMoment();
		const inbox = await pager.next(limit);
		// It can give fewer, or some of another folder
		for (let turn = 1; turn < MAX_TURNS && pager.hasMore; turn++) {
			if (inbox.length >= limit) break;
			// eslint-disable-next-line no-await-in-loop -- each says where the next starts
			inbox.push(...(await pager.next(limit - inbox.length)));
		}

		for (const user of inbox.flatMap(({users}) => users ?? [])) {
			this.usernames.set(String(user.pk), getName(user));
		}

		return inbox.map(thread =>
			this.toThread(
				{...thread, pending: isRequests || thread.pending},
				askedAt,
			),
		);
	}

	/** The latest chats of all the folders, but for the requests. */
	private async getSearchable(): Promise<Thread[]> {
		const {searchable: known} = this;
		if (known && Date.now() - known.loadedAt < SEARCH_CACHE_MS) {
			return known.threads;
		}

		const pager = new InboxPager(this.ig);
		const threads = await this.loadPage(pager, SEARCHED, false);
		this.searchable = {threads, loadedAt: Date.now()};
		return threads;
	}

	/** Milliseconds, never twice the same: what was asked later counts more */
	private getMoment(): number {
		this.lastMoment = Math.max(performance.now(), this.lastMoment + 0.001);
		return this.lastMoment;
	}

	/** An answer that says nothing, or came late, changes nothing. */
	private noteRequest(
		threadId: string,
		isRequest: unknown,
		askedAt: number,
	): void {
		const {since = 0} = this.requests.get(threadId) ?? {};
		if (typeof isRequest !== 'boolean' || askedAt < since) return;
		this.requests.set(threadId, {isRequest, since: askedAt});
	}

	private isRequest(threadId: string): boolean {
		return this.requests.get(threadId)?.isRequest ?? false;
	}

	/** Whatever the interface does, a request gets no sign of life. */
	private assertAccepted(threadId: string): void {
		if (this.isRequest(threadId)) {
			throw new Error('Accept the request first with :accept');
		}
	}

	private reportProblem(text: string): void {
		this.problem = text;
		this.emit('problem', text);
	}

	private stopLive(): void {
		void this.liveConnection?.close();
		this.setStatus('error');
	}

	/** @param reason why it dropped */
	private setStatus(status: ConnectionStatus, reason?: string): void {
		this.status = status;
		this.emit('status', status, reason);
	}

	private async openLiveOrTell(): Promise<void> {
		try {
			await this.openLive();
		} catch (error) {
			this.isLiveLost = isConnectionProblem(error);
			this.setStatus('error');
			if (this.problem) return;
			const reason = getErrorText(error);
			this.reportProblem(
				this.isLiveLost ? reason : `The live connection failed: ${reason}`,
			);
		}
	}

	private async openLive(): Promise<void> {
		this.setStatus('connecting');
		const connection = new LiveConnection(this.ig, (status, problem) => {
			// It may be an old connection, closed to open another
			if (this.liveConnection !== connection) return;
			this.setStatus(status, problem?.reason);
			// In the other cases it tries again on its own
			if (problem && (problem.isBlocked || status === 'error')) {
				this.reportProblem(problem.reason);
			}
		});
		this.liveConnection = connection;
		this.realtime = connection.realtime;

		const inbox = await this.ig.feed.directInbox().request();
		// From here on it tries again on its own
		this.isLiveLost = false;
		if (this.isClosed) return;

		const onTyping = (event: unknown) => {
			if (
				this.isClosed ||
				this.liveConnection !== connection ||
				this.status !== 'connected'
			)
				return;
			const update = parseTyping(event, this.ig.state.cookieUserId);
			if (update) {
				const name = this.usernames.get(update.userId);
				this.emit('typing', {...update, username: name && sanitizeText(name)});
			}
		};

		this.realtime.on('direct', onTyping);
		this.realtime.on('directTyping', onTyping);
		this.realtime.on('message', (wrapper: any) => {
			this.handleLiveEvent(wrapper);
		});

		const isOpen = await connection.open({
			seq_id: inbox.seq_id,
			snapshot_at_ms: inbox.snapshot_at_ms,
		});
		// It can have changed while opening
		if (!isOpen && this.getStatus() === 'connecting') {
			this.setStatus('disconnected');
		}
	}

	/** Tells the interface what the live connection brings */
	private handleLiveEvent(wrapper: any): void {
		const {delta_type: type, message} = wrapper;
		// Only the type: the rest is what people write to each other
		this.logger.debug(`Received MQTT "message": ${type}`);
		const isActivity = isHiddenItem(message);
		switch (type) {
			case 'deltaCreateReaction': {
				if (isActivity) this.receiveItem(message, isActivity);
				else if (message?.action_type !== 'action_log') {
					this.receiveReaction(message);
				}

				break;
			}

			case 'deltaNewMessage': {
				this.receiveItem(message, isActivity);
				break;
			}

			case 'deltaNewRavenMessage': {
				this.receiveViewOnce(message);
				break;
			}

			case 'deltaReadReceipt': {
				// eslint-disable-next-line @typescript-eslint/no-unsafe-argument
				const seenData = parseSeenEvent(message);
				const currentUserId = this.ig.state.cookieUserId;
				if (
					seenData?.threadId &&
					seenData?.userId &&
					currentUserId !== seenData.userId
				) {
					const {threadId, messageId} = seenData;
					this.emit('seen', {threadId, messageId});
				}

				break;
			}

			case 'deltaMarkRead':
			case 'deltaRavenAction': {
				// Not used yet: a chat read, or view-once media opened, on another device
				this.logger.debug(`${type}: ${describeShape(message)}`);
				break;
			}

			default: {
				break;
			}
		}
	}

	private receiveReaction(event: any): void {
		// eslint-disable-next-line @typescript-eslint/no-unsafe-argument
		const reactionData = parseReactionEvent(event);
		if (reactionData) {
			this.emit('reaction', sanitizeDeep(reactionData));
		} else {
			this.logger.warn(
				`Failed to parse a realtime reaction event: ${describeShape(event)}`,
			);
		}
	}

	private receiveItem(item: any, isActivity = false): void {
		// ThreadId must exist otherwise it's not possible to identify where this event belongs
		const threadId = item?.thread_id ?? item?.thread_v2_id;
		if (!threadId) return;

		const parsedMessage = this.parseItem(item, String(threadId), isActivity);
		if (parsedMessage && !isActivity) {
			this.emit('message', parsedMessage);
			// A like leaves the chat to read without a message to show
		} else if (parsedMessage && !parsedMessage.isOutgoing) {
			this.emit('activity', parsedMessage);
		}
	}

	/** View-once photos and videos have an event of their own. */
	private receiveViewOnce(event: any): void {
		const visual = event?.visual_media;
		const shapes = [event, visual, visual?.media].map(part =>
			describeShape(part),
		);
		this.logger.debug(`deltaNewRavenMessage: ${shapes.join('; ')}`);

		const threadId = event?.thread_id ?? event?.thread_v2_id;
		if (!threadId) return;

		const isReadable =
			event.item_id && event.user_id && event.timestamp && visual;
		const item = {...event, item_type: 'raven_media'};
		const message = isReadable
			? this.parseItem(item, String(threadId))
			: undefined;
		const isShown =
			message?.itemType === 'media' || message?.itemType === 'view_once';
		if (isShown) this.emit('message', message);

		// Those sent from here are never opened: what they are is enough
		const isComplete =
			isShown &&
			(message.media !== undefined ||
				(message.itemType === 'view_once' && message.isOver === true) ||
				(message.isOutgoing && Boolean(visual.media?.media_type)));
		// The chat has what the event does not say
		if (!isComplete) this.emit('incomplete', String(threadId));
	}

	private parseItem(
		item: any,
		threadId: string,
		isPreview = false,
	): Message | undefined {
		const message = parseMessageItem(
			// eslint-disable-next-line @typescript-eslint/no-unsafe-argument
			item,
			threadId,
			{
				userCache: this.usernames,
				currentUserId: this.ig.state.cookieUserId,
			},
			{isPreview},
		);
		const {client_context: clientContext} = item ?? {};
		if (message && clientContext) {
			remember(this.clientContexts, message.id, String(clientContext));
		}

		// Instagram can take a while to know what was opened here
		const openCount = this.openCounts.get(message?.id ?? '') ?? 0;
		return message?.itemType === 'view_once' && openCount > message.openCount
			? withOpenCount(message, openCount)
			: message;
	}

	private getThreadTitle(thread: DirectInboxFeedResponseThreadsItem): string {
		if (thread.thread_title) return thread.thread_title;

		const others = (thread.users ?? []).filter(
			({pk}) => String(pk) !== this.ig.state.cookieUserId,
		);
		return others.map(user => getName(user)).join(', ') || 'You';
	}

	private toThread(
		thread: DirectInboxFeedResponseThreadsItem,
		askedAt: number,
	): Thread {
		if (thread.thread_v2_id && /^\d{1,50}$/.test(thread.thread_v2_id))
			this.webThreads.set(thread.thread_id, thread.thread_v2_id);
		this.noteRequest(thread.thread_id, thread.pending, askedAt);
		return {
			id: thread.thread_id,
			title: sanitizeText(this.getThreadTitle(thread)),
			users: (thread.users ?? []).map(user => this.toUser(user)),
			lastMessage: thread.items?.[0]
				? this.parseItem(thread.items[0], thread.thread_id, true)
				: undefined,
			lastActivity: new Date(Number(thread.last_activity_at) / 1000),
			// These are not documented: the second one is for the chats put back
			// among those to read by hand
			unread:
				(thread as any).read_state === 1 ||
				(thread as any).marked_as_unread === true,
			isMarkedUnread: (thread as any).marked_as_unread === true,
			muted: Boolean(thread.muted),
			// Whichever the list: who is only asking must not notice anything
			isRequest: this.isRequest(thread.thread_id),
			isGroup: thread.is_group,
			seenAt: getSeenByOthersAt(
				thread.last_seen_at as unknown,
				this.ig.state.cookieUserId,
			),
		};
	}

	private toUser(
		user:
			| DirectInboxFeedResponseUsersItem
			| UserRepositorySearchResponseUsersItem,
	): User {
		return {
			id: String(user.pk),
			username: sanitizeText(user.username || ''),
			fullName: sanitizeText(user.full_name || ''),
		};
	}
}
