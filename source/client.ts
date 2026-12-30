import {createHash} from 'node:crypto';
import {join, extname} from 'node:path';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {
	type IgApiClient,
	IgCheckpointError,
	IgExactUserNotFoundError,
	type DirectInboxFeedResponseThreadsItem,
	type DirectInboxFeedResponseUsersItem,
	type DirectThreadFeedResponseItemsItem,
	type UserStoryFeedResponseItemsItem,
	type ReelsTrayFeedResponseTrayItem,
	type DirectThreadRepositoryBroadcastResponseRootObject,
	type DirectThreadRepositoryBroadcastResponsePayload,
} from 'instagram-private-api';
import Fuse from 'fuse.js';
import {type RealtimeClient, IgApiClientExt} from 'instagram_mqtt';
import {SessionManager} from './session.js';
import {ConfigManager} from './config.js';
import type {
	Thread,
	InboxFolder,
	Message,
	User,
	Story,
	ListMediaItem,
	ProfileInfo,
	Post,
} from './types/instagram.js';
import {
	getSeenByOthersAt,
	isHiddenItem,
	parseMessageItem,
	parseReactionEvent,
	parseSeenEvent,
	getBestMediaUrl,
} from './utils/message-parser.js';
import {
	normalizeMediaShareToPost,
	type RawMediaSharePayload,
} from './utils/rich-media-parser.js';
import {getErrorText, isConnectionProblem} from './utils/error-text.js';
import {withOpenCount} from './utils/view-once.js';
import {InboxPager} from './utils/inbox-pager.js';
import {SETTLE_MS} from './utils/read-state.js';
import {
	DEFAULT_BACKGROUND_LIMIT,
	RequestGuard,
	type RequestUsage,
} from './utils/request-guard.js';
import {LiveConnection} from './utils/live-connection.js';
import {
	keepTrustedUrl,
	sanitizeDeep,
	sanitizeText,
	trustPost,
} from './utils/safe-content.js';
import {
	explainUntrustedServer,
	secureRequestOptions,
} from './utils/secure-connections.js';
import {preparePhoto, type Photo, type PhotoView} from './utils/photo.js';
import {
	explainLostAnswer,
	isUncertain,
	sendUploadedPhoto,
	uploadPhoto,
} from './utils/photo-sender.js';
import {createContextualLogger} from './utils/logger.js';
import {describeShape} from './utils/shape.js';
import type {MessagePage} from './utils/thread-utils.js';
import {
	CaaLogin,
	type CaaLoginOutcome,
	applyCurrentDevice,
} from './utils/caa-login.js';

export type LoginResult = {
	success: boolean;
	error?: string;
	username?: string;
	checkpointError?: IgCheckpointError;
	/** Set when Instagram asks for a verification code; pass it to `submitLoginCode` */
	verificationMessage?: string;
	verificationMethod?: 'totp' | 'sms' | 'security_code';
};

export type SearchResult = {
	thread: Thread;
	score: number;
};

export type RealtimeStatus =
	| 'disconnected'
	| 'connecting'
	| 'connected'
	| 'error';

type BroadcastResponse =
	| DirectThreadRepositoryBroadcastResponseRootObject
	| DirectThreadRepositoryBroadcastResponsePayload;

function extractItemId(result: BroadcastResponse): string {
	if ('payload' in result) {
		return result.payload.item_id;
	}

	return result.item_id;
}

// eslint-disable-next-line unicorn/prefer-event-target
export class InstagramClient extends EventEmitter {
	public static async cleanupSessions(): Promise<void> {
		try {
			const configManager = ConfigManager.getInstance();
			await configManager.initialize();

			await configManager.set('login.currentUsername', undefined);

			const usersDirectory = configManager.get('advanced.usersDir');
			try {
				const userDirectories = fs.readdirSync(usersDirectory);
				for (const userSubdirectory of userDirectories) {
					const sessionFile = join(
						usersDirectory,
						userSubdirectory,
						'session.ts.json',
					);
					try {
						fs.unlinkSync(sessionFile);
					} catch {}
				}
			} catch {}
		} catch (error) {
			const logger = createContextualLogger('cleanupSessions');
			logger.error('Error during session cleanup', error);
			throw error;
		}
	}

	public static async cleanupCache(): Promise<void> {
		try {
			const configManager = ConfigManager.getInstance();
			await configManager.initialize();

			const cacheDirectory = configManager.get('advanced.cacheDir');
			const mediaDirectory = configManager.get('advanced.mediaDir');
			const generatedDirectory = configManager.get('advanced.generatedDir');

			for (const directory of [
				cacheDirectory,
				mediaDirectory,
				generatedDirectory,
			]) {
				try {
					const files = fs.readdirSync(directory);
					for (const file of files) {
						fs.unlinkSync(join(directory, file));
					}
				} catch {}
			}
		} catch (error) {
			const logger = createContextualLogger('cleanupCache');
			logger.error('Error during cache cleanup', error);
			throw error;
		}
	}

	public static async cleanupLogs(): Promise<void> {
		try {
			const configManager = ConfigManager.getInstance();
			await configManager.initialize();

			const logsDirectory = configManager.get('advanced.logsDir');
			try {
				const files = fs.readdirSync(logsDirectory);
				for (const file of files) {
					fs.unlinkSync(join(logsDirectory, file));
				}
			} catch {}
		} catch (error) {
			const logger = createContextualLogger('cleanupLogs');
			logger.error('Error during logs cleanup', error);
			throw error;
		}
	}

	private readonly ig: IgApiClientExt;
	private realtime: RealtimeClient | undefined;
	private realtimeStatus: RealtimeStatus = 'disconnected';
	private liveConnection: LiveConnection | undefined;
	private isRealtimeLost = false;
	private isShutDown = false;
	private readonly requestGuard: RequestGuard;
	private problem: string | undefined;
	// Chats whose sender must not notice anything until the user accepts
	private readonly requestThreadIds = new Set<string>();
	private readonly acceptedAt = new Map<string, number>();
	/** The numbers of the photos that may have arrived, by chat and content */
	private readonly unconfirmedPhotos = new Map<string, string>();
	/** How many times each view-once photo or video was opened from here */
	private readonly openCounts = new Map<string, number>();

	private sessionManager: SessionManager | undefined = undefined;
	private readonly configManager: ConfigManager;
	private username: string | undefined = undefined;
	private readonly userCache = new Map<string, string>();
	private readonly logger = createContextualLogger('InstagramClient');

	// Caching for user stories
	private readonly loadedStoriesMap = new Map<number, Story[]>();
	private hasInitializedReelsTray = false;

	// Inbox feed instance for pagination
	private readonly inboxPagers = new Map<InboxFolder | 'all', InboxPager>();

	// Threads cache for search functionality
	private threadsCache: Thread[] = [];
	private threadsCacheTimestamp: number | undefined = undefined;
	private readonly threadsCacheTTL = 5 * 60 * 1000; // 5 minutes

	private readonly loginFlowStates: {
		preLoginDone: boolean;
		postLoginDone: boolean;
	} = {
		preLoginDone: false,
		postLoginDone: false,
	};

	// In-progress credential login, kept between the password and code steps
	private caaLogin: CaaLogin | undefined = undefined;

	constructor(username?: string) {
		super();
		this.ig = new IgApiClientExt();
		this.configManager = ConfigManager.getInstance();

		this.requestGuard = new RequestGuard({
			getBackgroundLimit: () =>
				this.configManager.get(
					'advanced.backgroundLimit',
					DEFAULT_BACKGROUND_LIMIT,
				),
			onPause: pause => {
				void this.sessionManager?.saveRequestPause(pause);
			},
			onLoginRequired: () => {
				this.stopRealtime();
				this.reportProblem(
					'Instagram asks you to log in again: quit and run "instagram-cli auth login"',
				);
			},
		});
		const {request} = this.ig;
		const send = request.send.bind(request);
		request.send = (async (
			options: Parameters<typeof send>[0],
			onlyCheckHttpStatus?: boolean,
		) =>
			this.requestGuard.run(async () =>
				explainUntrustedServer(async () =>
					send({...options, ...secureRequestOptions}, onlyCheckHttpStatus),
				),
			)) as typeof request.send;

		if (username) {
			this.username = username;
			this.sessionManager = new SessionManager(username);
		}
	}

	/**
	 * Attempts to log in to Instagram using the provided username and password.
	 *
	 * Performs pre-login flow and on successful login saves session states and config values.
	 * Handles two-factor authentication and checkpoint challenges by returning relevant information.
	 *
	 * @param username - The Instagram username to log in with.
	 * @param password - The password for the specified username.
	 * @param options - Optional settings for login, including whether to initialize the realtime connection.
	 * @returns A promise that resolves to a `LoginResult` indicating success or failure, and additional info if required.
	 *
	 * @remarks
	 * This method performs a full credential-based login, which differs from session-based login.
	 * This is the default fallback method for session-based login when it fails (e.g. session expired)
	 *
	 *  @note If you do not wish to initialize realtime client, you can pass in the options parameter with false.
	 * 		  If this is the case, all responses will be handled by the API client instead
	 */
	public async login(
		username: string,
		password: string,
		options?: {initializeRealtime?: boolean; otpMethod?: 'sms' | 'totp'},
	): Promise<LoginResult> {
		const loginOptions = {initializeRealtime: true, ...options};
		try {
			this.username = username;
			this.sessionManager = new SessionManager(username);

			this.ig.state.generateDevice(username);
			applyCurrentDevice(this.ig, username);

			this.ig.request.end$.subscribe(async () => {
				await this.saveSessionState();
			});

			if (!this.loginFlowStates.preLoginDone) {
				await this.preLoginFlow();
				// Continue even if preLoginFlow fails
				this.loginFlowStates.preLoginDone = true;
			}

			// The legacy accounts/login endpoint now always answers needs_upgrade,
			// so log in through the app's current Bloks (CAA) flow instead.
			this.caaLogin = new CaaLogin(this.ig);
			const outcome = await this.caaLogin.login(username, password, {
				otpMethod: loginOptions.otpMethod,
			});
			return await this.handleCaaOutcome(outcome, username, loginOptions);
		} catch (error) {
			if (error instanceof IgCheckpointError) {
				return {success: false, checkpointError: error};
			}

			this.logger.error('Login failed', error);
			return {
				success: false,
				error: error instanceof Error ? error.message : 'Unknown login error',
			};
		}
	}

	/**
	 * Completes a login that returned `verificationMessage` (two-factor or
	 * security code challenge) by submitting the code the user received.
	 */
	public async submitLoginCode(code: string): Promise<LoginResult> {
		if (!this.username || !this.caaLogin) {
			return {success: false, error: 'No login in progress'};
		}

		try {
			const outcome = await this.caaLogin.submitCode(code);
			return await this.handleCaaOutcome(outcome, this.username, {
				initializeRealtime: false,
			});
		} catch (error) {
			this.logger.error('Verification code login failed', error);
			return {
				success: false,
				error:
					error instanceof Error ? error.message : 'Unknown verification error',
			};
		}
	}

	public async startChallenge(): Promise<void> {
		await this.ig.challenge.auto(true);
	}

	public async sendChallengeCode(code: string): Promise<LoginResult> {
		if (!this.username) {
			return {success: false, error: 'No username set for challenge login'};
		}

		try {
			await this.ig.challenge.sendSecurityCode(code);
			await this.postLoginSetup(this.username, {initializeRealtime: false});

			return {success: true, username: this.username ?? undefined};
		} catch (error) {
			this.logger.error('Sending challenge code failed', error);
			return {
				success: false,
				error:
					error instanceof Error ? error.message : 'Unknown challenge error',
			};
		}
	}

	public async loginBySession(options?: {
		initializeRealtime: boolean;
	}): Promise<LoginResult> {
		// No need to perform preLoginFlow here as session login does not require it
		// This is not verified just a guess based on the purpose of preLoginFlow...

		const sessionOptions = options ?? {initializeRealtime: true};
		if (!this.sessionManager) {
			return {success: false, error: 'No session manager initialized'};
		}

		try {
			const sessionData = await this.sessionManager.loadSession();
			if (!sessionData) {
				return {success: false, error: 'No session file found'};
			}

			if (!this.username) {
				return {success: false, error: 'No username set for session login'};
			}

			this.ig.state.generateDevice(this.username);

			this.ig.request.end$.subscribe(async () => {
				await this.saveSessionState();
			});

			await this.ig.state.deserialize(sessionData);
			const pause = await this.sessionManager.loadRequestPause();
			if (pause) this.requestGuard.restore(pause);

			await this.postLoginSetup(this.username, {
				initializeRealtime: sessionOptions.initializeRealtime,
			});
			return {success: true, username: this.username ?? undefined};
		} catch (error) {
			if (error instanceof IgCheckpointError) {
				return {success: false, checkpointError: error};
			}

			this.logger.error('Failed to login with session', error);
			return {
				success: false,
				error: getErrorText(error),
			};
		}
	}

	public async logout(usernameToLogout?: string): Promise<void> {
		try {
			const targetUsername = usernameToLogout ?? this.username;
			if (targetUsername) {
				const sessionManager = new SessionManager(targetUsername);
				await sessionManager.deleteSession();
				if (
					this.configManager.get('login.currentUsername') === targetUsername
				) {
					await this.configManager.set('login.currentUsername', undefined);
				}
			} else {
				await this.configManager.set('login.currentUsername', undefined);
			}
		} catch (error) {
			this.logger.error('Error during logout', error);
			throw error;
		}
	}

	/**
	 * Disconnects the realtime client if it is connected.
	 *
	 * @remarks This destructor must be invoked by the view using the client.
	 * However, calling this is not strictly necessary based on the library examples.
	 * For example when the app quits by Ctrl+C, it is not disconnected but it's ok.
	 */
	public async shutdown(): Promise<void> {
		this.isShutDown = true;
		await this.liveConnection?.close();
	}

	/**
	 * Whether the live connection could not be opened because the network was
	 * down: it does not try again on its own.
	 */
	public hasLostRealtime(): boolean {
		return this.isRealtimeLost;
	}

	/**
	 * Opens the live connection again after it was refused, or if it could not
	 * be opened at the start. Does nothing while the client is trying on its own.
	 */
	public async retryRealtime(): Promise<void> {
		if (this.isShutDown || this.realtimeStatus !== 'error') return;

		this.stopRealtime();
		try {
			await this.initializeRealtime();
			this.problem = undefined;
		} catch (error) {
			this.isRealtimeLost = isConnectionProblem(error);
			this.setRealtimeStatus('error');
			throw error;
		}
	}

	/**
	 * Runs something the user did not ask for, such as a periodic check: its
	 * requests stay under the limit for automatic ones.
	 */
	public async runInBackground<T>(work: () => Promise<T>): Promise<T> {
		return this.requestGuard.runInBackground(work);
	}

	/** Something the user should know, that happened before anyone listened */
	public getProblem(): string | undefined {
		return this.problem;
	}

	public async switchUser(username: string): Promise<void> {
		try {
			const sessionManager = new SessionManager(username);
			const sessionExists = await sessionManager.sessionExists();

			if (!sessionExists) {
				throw new Error(
					`No session found for @${username}. Please login first.`,
				);
			}

			await this.configManager.set('login.currentUsername', username);
			this.username = username;
		} catch (error) {
			this.logger.error('Error during switchUser', error);
			throw error;
		}
	}

	public getInstagramClient(): IgApiClient {
		return this.ig;
	}

	public getUsername(): string | undefined {
		return this.username;
	}

	public getRequestUsage(): RequestUsage {
		return this.requestGuard.getUsage();
	}

	public getRealtimeStatus(): RealtimeStatus {
		return this.realtimeStatus;
	}

	public async getCurrentUser(): Promise<User | undefined> {
		try {
			const user = await this.ig.user.info(this.ig.state.cookieUserId);
			return {
				pk: user.pk.toString(),
				username: user.username,
				fullName: user.full_name,
				profilePicUrl: keepTrustedUrl(user.profile_pic_url),
				isVerified: user.is_verified,
			};
		} catch (error) {
			this.logger.error('Failed to get current user', error);
			return undefined;
		}
	}

	/**
	 * Fetches a full profile for the given username, including bio,
	 * follower/following/media counts, and privacy status.
	 */
	public async getUserProfile(username: string): Promise<ProfileInfo> {
		const user = await this.ig.user.searchExact(username);
		const info = await this.ig.user.info(user.pk);
		return {
			pk: user.pk.toString(),
			username: info.username,
			fullName: info.full_name,
			profilePicUrl: keepTrustedUrl(info.profile_pic_url),
			isVerified: info.is_verified,
			isPrivate: info.is_private,
			biography: info.biography,
			followerCount: info.follower_count,
			followingCount: info.following_count,
			mediaCount: info.media_count,
			externalUrl: info.external_url ?? undefined,
		};
	}

	public async getSavedPosts(): Promise<Post[]> {
		const items = await this.ig.feed.saved().items();
		return items.map(item => ({
			...item,
			carousel_media: item.carousel_media?.map(carouselItem => ({
				...carouselItem,
				user: item.user,
				taken_at: item.taken_at,
			})),
		}));
	}

	public async getThreads(
		loadMore = false,
		folder?: InboxFolder,
	): Promise<{threads: Thread[]; hasMore: boolean}> {
		const askedAt = Date.now();
		try {
			const pagerKey = folder ?? 'all';
			// Create a new pager for fresh load, or reuse existing for pagination
			let pager = this.inboxPagers.get(pagerKey);
			if (!loadMore || !pager) {
				pager = new InboxPager(this.ig, folder);
				this.inboxPagers.set(pagerKey, pager);
				if (!folder) {
					this.userCache.clear();
					// Invalidate threads cache on fresh load
					this.threadsCache = [];
					this.threadsCacheTimestamp = undefined;
				}
			}

			const inbox = await pager.next();

			for (const thread of inbox) {
				if (thread.users) {
					for (const user of thread.users) {
						this.userCache.set(
							user.pk.toString(),
							user.username ?? user.full_name ?? `User_${user.pk}`,
						);
					}
				}
			}

			const threads = inbox.map(thread =>
				this.toThread(thread, folder === 'requests'),
			);
			for (const thread of threads) this.noteRequest(thread, askedAt);

			// Update threads cache, which search uses and covers every folder
			if (folder) {
				this.logger.debug(`Loaded ${threads.length} ${folder} threads`);
			} else if (loadMore) {
				// Pagination: append to cache
				this.threadsCache.push(...threads);
				this.logger.debug(
					`Appended ${threads.length} threads to cache. Total: ${this.threadsCache.length}`,
				);
			} else {
				// Fresh load: replace cache
				this.threadsCache = threads;
				this.threadsCacheTimestamp = Date.now();
				this.logger.debug(
					`Initialized threads cache with ${threads.length} threads`,
				);
			}

			return {
				threads,
				hasMore: pager.hasMore,
			};
		} catch (error) {
			this.logger.error('Failed to fetch threads', error);
			throw error;
		}
	}

	/**
	 * Search for users by username and return them as search results with pending threads.
	 *
	 * @param username - The username to search for
	 * @returns An array of SearchResult objects
	 */
	public async searchThreadByUsername(
		username: string,
		options?: {forceExact?: boolean},
	): Promise<SearchResult[]> {
		const {forceExact = false} = options ?? {};
		// First try exact username match if requested
		if (forceExact) {
			try {
				const user = await this.ig.user.searchExact(username.toLowerCase());
				const fullName = user.full_name ? ` (${user.full_name})` : '';

				// Cache user info
				this.userCache.set(
					user.pk.toString(),
					user.username ?? user.full_name ?? `User_${user.pk}`,
				);

				const thread: Thread = {
					id: `PENDING_${user.pk}`, // Virtual ID
					title: sanitizeText(`${user.username}${fullName}`),
					users: [
						{
							pk: user.pk.toString(),
							username: user.username,
							fullName: sanitizeText(user.full_name),
							profilePicUrl: keepTrustedUrl(user.profile_pic_url),
							isVerified: user.is_verified,
						},
					],
					lastMessage: undefined,
					lastActivity: new Date(),
					unread: false,
					muted: false,
				};

				return [{thread, score: 1}];
			} catch (error) {
				if (!(error instanceof IgExactUserNotFoundError)) {
					this.logger.error(
						'Failed to search thread by username (exact)',
						error,
					);
					throw error;
				}

				return [];
			}
		}

		try {
			const {users} = await this.ig.user.search(username);

			if (!users || users.length === 0) {
				return [];
			}

			// Map users to "Threads" packaged in SearchResult
			const results = users.map(user => {
				const fullName = user.full_name ? ` (${user.full_name})` : '';

				// Cache user info
				this.userCache.set(
					user.pk.toString(),
					user.username ?? user.full_name ?? `User_${user.pk}`,
				);

				const thread: Thread = {
					id: `PENDING_${user.pk}`, // Virtual ID
					title: sanitizeText(`${user.username}${fullName}`),
					users: [
						{
							pk: user.pk.toString(),
							username: user.username,
							fullName: sanitizeText(user.full_name),
							profilePicUrl: keepTrustedUrl(user.profile_pic_url),
							isVerified: user.is_verified,
						},
					],
					lastMessage: undefined,
					lastActivity: new Date(),
					unread: false,
					muted: false,
				};

				let score = 0; // Default score as per request "assign score = 0"

				const friendshipStatus = user.friendship_status;
				// Rank: Bestie > Following > Others
				if (friendshipStatus?.is_bestie) {
					score = 0.3;
				} else if (friendshipStatus?.following) {
					score = 0.2;
				} else {
					score = 0.1;
				}

				return {
					thread,
					score,
				};
			});

			// Sort by score descending
			return results.sort((a, b) => b.score - a.score);
		} catch (error) {
			this.logger.error('Failed to search thread by username (fuzzy)', error);
			throw error;
		}
	}

	/**
	 * Ensures a real thread exists for a user participant.
	 * Resolves a virtual 'PENDING_pk' ID to a real thread ID.
	 *
	 * @param userPk - The user PK to create/find a thread with
	 * @returns The real Thread object
	 */
	public async ensureThread(userPk: string | number): Promise<Thread> {
		const askedAt = Date.now();
		try {
			// Ensure we pass an array of numbers or an array of strings, not mixed
			const response = await this.ig.directThread.getByParticipants(
				typeof userPk === 'number' ? [userPk] : [userPk],
			);
			const {thread} = response;

			if (!thread) {
				throw new Error('Thread not found');
			}

			const found = this.toThread(
				thread as unknown as DirectInboxFeedResponseThreadsItem,
				// Searching for someone must not hide that they are only asking
				thread.pending,
			);
			this.noteRequest(found, askedAt);
			return found;
		} catch (error) {
			this.logger.error('Failed to ensure thread', error);
			throw error;
		}
	}

	/**
	 * Search threads by title using fuzzy search with Fuse.js.
	 *
	 * @param query - The search query for thread titles
	 * @param options - Search options including threshold (how similar the title must be) and maxThreadsToSearch (how many threads to search)
	 * @returns A promise that resolves to an array of SearchResult objects with threads and scores
	 */
	public async searchThreadsByTitle(
		query: string,
		options?: {threshold?: number; maxThreadsToSearch?: number},
	): Promise<SearchResult[]> {
		const {threshold = 0.4, maxThreadsToSearch = 40} = options ?? {};
		try {
			// Use cached threads if available and not expired
			const now = Date.now();
			let isCacheExpired =
				this.threadsCache.length === 0 ||
				!this.threadsCacheTimestamp ||
				now - this.threadsCacheTimestamp > this.threadsCacheTTL;
			if (isCacheExpired) {
				this.threadsCache.length = 0;
			}

			let hasMore = true;
			while (this.threadsCache.length < maxThreadsToSearch && hasMore) {
				// eslint-disable-next-line no-await-in-loop
				const result = await this.getThreads(!isCacheExpired);
				hasMore = result.hasMore;
				isCacheExpired = false; // After first fetch, subsequent fetches are loadMore
				if (!hasMore) {
					this.logger.debug('No more threads available to fetch');
					break;
				}
			}

			const fuse = new Fuse(this.threadsCache, {
				keys: ['title'],
				threshold, // 0 = perfect match, 1 = no match in Fuse
				includeScore: true,
			});
			const fuseResults = fuse.search(query);
			const searchResults: SearchResult[] = fuseResults.map(result => ({
				thread: result.item,
				score: 1 - (result.score ?? 0), // Invert the score
			}));
			return searchResults.slice(0, maxThreadsToSearch);
		} catch (error) {
			this.logger.error('Failed to search threads by title', error);
			throw error;
		}
	}

	public async getMessages(
		threadId: string,
		cursor?: string,
	): Promise<MessagePage> {
		try {
			const thread = this.ig.feed.directThread({
				thread_id: threadId,
				oldest_cursor: cursor ?? '',
			});
			const items = await thread.items();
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
				cursor: thread.cursor,
				activity,
			};
		} catch (error) {
			this.logger.error('Failed to fetch messages', error);
			throw error;
		}
	}

	public async markThreadAsSeen(
		threadId: string,
		itemId: string,
	): Promise<void> {
		this.assertAccepted(threadId);
		try {
			await this.ig.entity.directThread(threadId).markItemSeen(itemId);
		} catch (error) {
			this.logger.error('Failed to mark item as seen', error);
			throw error;
		}
	}

	/** Puts a chat back among those to read. The others are not told. */
	public async markThreadAsUnread(threadId: string): Promise<void> {
		this.assertAccepted(threadId);
		try {
			await this.ig.request.send({
				url: `/api/v1/direct_v2/threads/${threadId}/mark_unread/`,
				method: 'POST',
				form: {
					_csrftoken: this.ig.state.cookieCsrfToken,
					_uuid: this.ig.state.uuid,
				},
			});
		} catch (error) {
			this.logger.error('Failed to mark a chat as unread', error);
			throw error;
		}
	}

	/** Accepts a message request, moving the chat to the main inbox. */
	public async acceptRequest(threadId: string): Promise<void> {
		await this.ig.request.send({
			url: `/api/v1/direct_v2/threads/${threadId}/approve/`,
			method: 'POST',
			form: {
				_csrftoken: this.ig.state.cookieCsrfToken,
				_uuid: this.ig.state.uuid,
			},
		});
		this.requestThreadIds.delete(threadId);
		this.acceptedAt.set(threadId, Date.now());
	}

	/**
	 * Tells Instagram, and so the sender, that a view-once photo or video was
	 * opened.
	 */
	public async markViewOnceAsOpened(
		threadId: string,
		itemId: string,
		isReplay = false,
	): Promise<void> {
		this.assertAccepted(threadId);
		// Nobody would see it
		if (this.isShutDown) throw new Error('The app is closing');
		const action = isReplay ? 'item_replayed' : 'item_seen';
		await this.ig.request.send({
			url: `/api/v1/direct_v2/visual_threads/${threadId}/${action}/`,
			method: 'POST',
			form: this.ig.request.sign({
				_csrftoken: this.ig.state.cookieCsrfToken,
				_uuid: this.ig.state.uuid,
				_uid: this.ig.state.cookieUserId,
				// Ids don't fit in a JavaScript number, so no JSON.stringify
				item_ids: `[${itemId}]`,
				...(isReplay ? {} : {target_item_type: 'raven_media'}),
			}),
		});
		this.openCounts.set(itemId, isReplay ? 2 : 1);
	}

	/** Fetches a post, reel or story shared with only a preview. */
	public async getPost(mediaId: string): Promise<Post | undefined> {
		const {items} = await this.ig.media.info(mediaId);
		const post = normalizeMediaShareToPost(
			items[0] as unknown as RawMediaSharePayload,
		);
		return post && trustPost(sanitizeDeep(post));
	}

	/** A message of the latest page as Instagram has it now, if it is there. */
	public async getMessage(
		threadId: string,
		itemId: string,
	): Promise<Message | undefined> {
		const {messages} = await this.getMessages(threadId);
		return messages.find(({id}) => id === itemId);
	}

	public async markItemAsSeen(threadId: string, itemId: string): Promise<void> {
		this.assertAccepted(threadId);
		this.requestGuard.assertNotPaused();
		if (this.realtimeStatus === 'connected' && this.realtime?.direct) {
			try {
				await this.realtime.direct.markAsSeen({threadId, itemId});
				return;
			} catch {
				if (this.isShutDown) return;
				this.logger.warn('MQTT mark as seen failed, falling back to API.');
			}
		}

		await this.markThreadAsSeen(threadId, itemId);
	}

	public async sendMessage(threadId: string, text: string): Promise<string> {
		this.assertAccepted(threadId);
		// if (this.realtimeStatus === 'connected' && this.realtime?.direct) {
		// 	try {
		// 		await this.realtime.direct.sendText({threadId, text});
		// 		return;
		// 	} catch {
		// 		this.logger.warn('MQTT sendMessage failed, falling back to API.');
		// 	}
		// }

		// Fallback to API if MQTT not available, failed, or not ready
		try {
			const result = await this.ig.entity
				.directThread(threadId)
				.broadcastText(text);
			return extractItemId(result);
		} catch (error) {
			this.logger.error('Failed to send message', error);
			throw error;
		}
	}

	public async sendReply(
		threadId: string,
		text: string,
		replyToMessage: Message,
	): Promise<string> {
		this.assertAccepted(threadId);
		try {
			const result = await this.ig.entity
				.directThread(threadId)
				// The API only requires item_id and client_context which are already present
				.broadcastText(
					text,
					replyToMessage as unknown as DirectThreadFeedResponseItemsItem,
				);
			return extractItemId(result);
		} catch (error) {
			this.logger.error('Failed to send reply', error);
			throw error;
		}
	}

	public async sendReaction(
		threadId: string,
		itemId: string,
		emoji: string,
	): Promise<void> {
		this.assertAccepted(threadId);
		if (this.realtimeStatus === 'connected' && this.realtime) {
			try {
				await this.realtime.direct?.sendReaction({
					threadId,
					itemId,
					emoji,
					reactionStatus: 'created',
				});
			} catch (error) {
				this.logger.warn('MQTT sendReaction failed.');
				throw error;
			}
		} else {
			throw new Error('Real-time client not connected. Cannot send reaction.');
		}
	}

	/** @param photo - What to send, or the path of a file with it */
	public async sendPhoto(
		threadId: string,
		photo: string | Photo,
		view: PhotoView = 'keep',
	): Promise<string> {
		this.assertAccepted(threadId);
		try {
			const prepared =
				typeof photo === 'string'
					? await preparePhoto(await fs.promises.readFile(photo))
					: photo;
			const content = createHash('sha256').update(prepared.data).digest('hex');
			const key = `${threadId}:${view}:${content}`;
			// The same number tells Instagram that it is not another photo
			const sendingId = this.unconfirmedPhotos.get(key) ?? prepared.sendingId;
			const ready = {...prepared, sendingId};
			const attachmentId = await this.requestGuard.run(async () =>
				explainUntrustedServer(async () => uploadPhoto(this.ig, ready, view)),
			);
			const itemId = await sendUploadedPhoto(
				this.ig,
				threadId,
				attachmentId,
				ready,
				view,
			).catch((error: unknown) => {
				const problem = explainLostAnswer(error);
				if (isUncertain(problem)) this.unconfirmedPhotos.set(key, sendingId);
				throw problem;
			});
			this.unconfirmedPhotos.delete(key);
			return itemId;
		} catch (error) {
			this.logger.error('Failed to send photo', error);
			throw error;
		}
	}

	public async sendVideo(threadId: string, filePath: string): Promise<string> {
		this.assertAccepted(threadId);
		try {
			const fileBuffer = await fs.promises.readFile(filePath);
			const result = await this.ig.entity
				.directThread(threadId)
				.broadcastVideo({
					video: fileBuffer,
				});
			return extractItemId(result);
		} catch (error) {
			this.logger.error('Failed to send video', error);
			throw error;
		}
	}

	public async unsendMessage(
		threadId: string,
		messageId: string,
	): Promise<void> {
		try {
			await this.ig.entity.directThread(threadId).deleteItem(messageId);
		} catch (error) {
			this.logger.error('Failed to unsend message', error);
			throw error;
		}
	}

	public async downloadMedia(
		_mediaId: string,
		mediaUrl: string,
		downloadPath: string,
	): Promise<string> {
		try {
			const response = await fetch(mediaUrl);

			if (!response.ok) {
				throw new Error(
					`Failed to download media: ${response.status} ${response.statusText}`,
				);
			}

			if (!response.body) {
				throw new Error('Response body is empty');
			}

			await pipeline(
				Readable.fromWeb(response.body),
				fs.createWriteStream(downloadPath),
			);

			return downloadPath;
		} catch (error) {
			this.logger.error('Failed to download media', error);
			throw error;
		}
	}

	public async downloadMediaFromMessage(
		message: Message,
		downloadPath: string,
	): Promise<string> {
		if (message.itemType !== 'media' || !message.media) {
			throw new Error('Message does not contain media');
		}

		// Determine the best media URL based on media type
		const result = getBestMediaUrl(message.media);
		const mediaUrl = result?.url;
		const mediaType = result?.type;

		if (!mediaUrl) {
			throw new Error('No media URL found in message');
		}

		// If the download path has no extension, add the appropriate one based on media type
		let finalDownloadPath = downloadPath;
		if (mediaType) {
			const hasExtension = extname(downloadPath) !== '';
			if (!hasExtension) {
				const extension = mediaType === 'image' ? '.jpg' : '.mp4';
				finalDownloadPath = downloadPath + extension;
			}
		}

		return this.downloadMedia(message.media.id, mediaUrl, finalDownloadPath);
	}

	/**
	 * Fetches the reels tray, which contains a list of users who have active stories.
	 *
	 * @returns A promise that resolves to an array of `ListMediaItem<Story>` objects, each with user info but an empty `content` array.
	 */
	public async getReelsTray(): Promise<Array<ListMediaItem<Story>>> {
		try {
			const ig = this.getInstagramClient();
			// If first time, use cold_start (not documented, this is a guess...)
			const reelsTrayFeed = ig.feed.reelsTray(
				this.hasInitializedReelsTray ? 'pull_to_refresh' : 'cold_start',
			);
			const reelsTrayItems = await reelsTrayFeed.items();
			this.hasInitializedReelsTray = true;

			if (!Array.isArray(reelsTrayItems) || reelsTrayItems.length === 0) {
				this.logger.warn('No users with active stories found in reels tray.');
				return [];
			}

			this.logger.info(
				`Found ${reelsTrayItems.length} users with active stories.`,
			);

			const storyReels: Array<ListMediaItem<Story>> = reelsTrayItems
				.filter(
					(item): item is ReelsTrayFeedResponseTrayItem =>
						item.user !== undefined,
				)
				.map(item => ({
					pk: String(item.user.pk),
					label: item.user.username ?? `User_${item.user.pk}`,
					fullName: item.user.full_name,
					content: [], // Stories will be lazy-loaded
				}));

			return storyReels;
		} catch (error) {
			this.logger.error('Failed to fetch reels tray', error);
			throw error;
		}
	}

	/**
	 * Fetch stories for a specific user by ID (with caching).
	 *
	 * @param userId - The user ID to fetch stories for
	 * @param userName - If provided, search for the user id by username first
	 * @returns A promise that resolves to an array of Story objects
	 */
	public async getStoriesForUser(
		userId?: number | string,
		userName?: string,
	): Promise<Story[]> {
		try {
			// If username is provided, resolve to user ID first
			if (userName) {
				const userInfo = await this.ig.user.searchExact(userName);
				userId = userInfo.pk;
			}

			if (!userId) {
				throw new Error('Either userId or userName must be provided');
			}

			const userIdNum = typeof userId === 'string' ? Number(userId) : userId;

			// Return cached stories if available
			if (this.loadedStoriesMap.has(userIdNum)) {
				this.logger.debug(`Returning cached stories for user ${userId}`);
				const cachedStories = this.loadedStoriesMap.get(userIdNum);
				return cachedStories ?? [];
			}

			const ig = this.getInstagramClient();
			const userStoryFeed = ig.feed.userStory(userIdNum);
			const storyItems = await userStoryFeed.items();

			const stories: Story[] = (Array.isArray(storyItems) ? storyItems : [])
				.map(item => this.mapStoryItem(item))
				.filter((s): s is Story => s !== undefined);

			// Cache the stories
			this.loadedStoriesMap.set(userIdNum, stories);

			this.logger.debug(
				`Fetched and cached ${stories.length} stories for user ${userId}`,
			);

			return stories;
		} catch (error) {
			this.logger.error(`Failed to fetch stories for user ${userId}:`, error);
			throw error;
		}
	}

	/**
	 * Marks a batch of stories as seen.
	 * @param stories - An array of story items from the same user to be marked as seen.
	 */
	public async markStoriesAsSeen(stories: Story[]): Promise<void> {
		if (stories.length === 0) {
			return;
		}

		try {
			// See example code, this refers to source user ID and time taken
			await this.ig.story.seen(stories);
			this.logger.debug(
				`Marked ${stories.length} stories as seen for user ${stories[0]?.user?.pk}`,
			);
		} catch (error) {
			this.logger.error(
				`Failed to mark stories as seen for user ${stories[0]?.user?.pk}`,
				error,
			);
		}
	}

	/** An answer can still have among the requests one that was accepted. */
	private noteRequest({id, isRequest}: Thread, askedAt: number): void {
		if (!isRequest) {
			this.requestThreadIds.delete(id);
		} else if (askedAt > (this.acceptedAt.get(id) ?? 0) + SETTLE_MS) {
			this.requestThreadIds.add(id);
		}
	}

	/** Whatever the interface does, a request gets no sign of life. */
	private assertAccepted(threadId: string): void {
		if (this.requestThreadIds.has(threadId)) {
			throw new Error('Accept the request first with :accept');
		}
	}

	private reportProblem(message: string): void {
		this.problem = message;
		// Without a listener, an "error" event is thrown
		if (this.listenerCount('error') > 0) {
			this.emit('error', new Error(message));
		}
	}

	private stopRealtime(): void {
		void this.liveConnection?.close();
		this.setRealtimeStatus('error');
	}

	/** @param reason why it dropped */
	private setRealtimeStatus(status: RealtimeStatus, reason?: string) {
		this.realtimeStatus = status;
		this.emit('realtimeStatus', status, reason);
	}

	private async initializeRealtime(): Promise<void> {
		this.setRealtimeStatus('connecting');
		const connection = new LiveConnection(this.ig, (status, problem) => {
			// It may be an old connection, closed to open another
			if (this.liveConnection !== connection) return;
			this.setRealtimeStatus(status, problem?.reason);
			// In the other cases it tries again on its own
			if (problem && (problem.isBlocked || status === 'error')) {
				this.reportProblem(problem.reason);
			}
		});
		this.liveConnection = connection;
		this.realtime = connection.realtime;

		const inbox = await this.ig.feed.directInbox().request();
		// From here on it tries again on its own
		this.isRealtimeLost = false;
		if (this.isShutDown) return;

		this.realtime.on('message', (wrapper: any) => {
			this.handleLiveEvent(wrapper);
		});

		const isOpen = await connection.open({
			seq_id: inbox.seq_id,
			snapshot_at_ms: inbox.snapshot_at_ms,
		});
		if (!isOpen && this.realtimeStatus === 'connecting') {
			this.setRealtimeStatus('disconnected');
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
					this.emit('threadSeen', seenData);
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
				userCache: this.userCache,
				currentUserId: this.ig.state.cookieUserId,
			},
			{isPreview},
		);
		// Instagram can take a while to know what was opened here
		const openCount = this.openCounts.get(message?.id ?? '') ?? 0;
		return message?.itemType === 'view_once' && openCount > message.openCount
			? withOpenCount(message, openCount)
			: message;
	}

	private async saveSessionState(): Promise<void> {
		if (!this.sessionManager) {
			return;
		}

		try {
			const serialized = await this.ig.state.serialize();
			// eslint-disable-next-line @typescript-eslint/no-unsafe-argument
			await this.sessionManager.saveSession(serialized);
		} catch (error) {
			this.logger.error('Error saving session state', error);
		}
	}

	private getThreadTitle(thread: DirectInboxFeedResponseThreadsItem): string {
		if (thread.thread_title) {
			return thread.thread_title;
		}

		const users = thread.users || [];
		const otherUsers = users.filter(
			(user: DirectInboxFeedResponseUsersItem) =>
				user.pk.toString() !== this.ig.state.cookieUserId,
		);

		if (otherUsers.length === 0) {
			return 'You';
		}

		if (otherUsers.length === 1) {
			return (
				otherUsers[0]?.username ?? otherUsers[0]?.full_name ?? 'Unknown User'
			);
		}

		return otherUsers
			.map(
				(user: DirectInboxFeedResponseUsersItem) =>
					user.username || user.full_name,
			)
			.join(', ');
	}

	private toThread(
		thread: DirectInboxFeedResponseThreadsItem,
		isRequest: boolean,
	): Thread {
		return {
			id: thread.thread_id,
			title: sanitizeText(this.getThreadTitle(thread)),
			users: this.getThreadUsers(thread),
			lastMessage: this.getLastMessage(thread),
			lastActivity: new Date(Number(thread.last_activity_at) / 1000),
			// These are not documented: the second one is for the chats put back
			// among those to read by hand
			unread:
				(thread as any).read_state === 1 ||
				(thread as any).marked_as_unread === true,
			isMarkedUnread: (thread as any).marked_as_unread === true,
			muted: Boolean(thread.muted),
			isRequest,
			isGroup: thread.is_group,
			seenAt: getSeenByOthersAt(
				thread.last_seen_at as unknown,
				this.ig.state.cookieUserId,
			),
		};
	}

	private getThreadUsers(thread: DirectInboxFeedResponseThreadsItem): User[] {
		const users = thread.users || [];
		return users.map((user: DirectInboxFeedResponseUsersItem) => ({
			pk: user.pk.toString(),
			username: sanitizeText(user.username || ''),
			fullName: sanitizeText(user.full_name || ''),
			profilePicUrl: keepTrustedUrl(user.profile_pic_url),
			isVerified: user.is_verified || false,
		}));
	}

	private getLastMessage(
		thread: DirectInboxFeedResponseThreadsItem,
	): Message | undefined {
		const items = thread.items || [];
		const lastItem = items[0];

		if (!lastItem) {
			return undefined;
		}

		return this.parseItem(lastItem, thread.thread_id, true);
	}

	private mapStoryItem(
		item: UserStoryFeedResponseItemsItem,
	): Story | undefined {
		if (!item?.user) {
			// item.user can be missing on some story items
			return undefined;
		}

		return {
			id: item.id,
			media_type: item.media_type,
			taken_at: item.taken_at,
			user: {
				pk: item.user.pk,
				username: item.user.username,
				full_name: item.user.full_name,
				profilePicUrl: keepTrustedUrl(item.user.profile_pic_url),
			},
			// We validated that this field exists on the returned object
			// eslint-disable-next-line @typescript-eslint/no-unsafe-call
			reel_mentions: (item as any).reel_mentions?.map((mention: any) => {
				const {user} = mention;
				return {
					user: {
						pk: user.pk as number,
						username: user.username as string,
						full_name: user.full_name as string,
						profile_pic_url: user.profile_pic_url as string,
					},
				};
			}),
			image_versions2: item.image_versions2,
			video_versions: item.video_versions,
		};
	}

	/**
	 * Emulate app behavior before login.
	 *
	 * @remarks This is ported from instagrapi and is NOT the same as client.simulate.preLoginFlow() from instagram-private-api.
	 *
	 */
	private async preLoginFlow(): Promise<boolean> {
		let timeoutId: NodeJS.Timeout | undefined;
		try {
			await Promise.race([
				this.ig.launcher.preLoginSync(),
				new Promise((_, reject) => {
					timeoutId = setTimeout(() => {
						reject(new Error('launcher preLoginSync timed out'));
					}, 15_000);
				}),
			]);
			return true;
		} catch (error) {
			this.logger.error('Pre login flow failed', error);
			return false;
		} finally {
			if (timeoutId) {
				clearTimeout(timeoutId);
			}
		}
	}

	/**
	 * Emulate app behavior after login.
	 *
	 * @remarks This is ported from instagrapi and is NOT the same as client.simulate.postLoginFlow() from instagram-private-api.
	 */
	private async postLoginFlow(): Promise<boolean> {
		try {
			await this.ig.feed.reelsTray('cold_start').request();
			this.hasInitializedReelsTray = true;
			await this.ig.feed.timeline('cold_start_fetch').request();
			return true;
		} catch (error) {
			this.logger.error('Post login flow failed', error);
			return false;
		}
	}

	private async handleCaaOutcome(
		outcome: CaaLoginOutcome,
		username: string,
		options: {initializeRealtime: boolean},
	): Promise<LoginResult> {
		switch (outcome.status) {
			case 'success': {
				this.caaLogin = undefined;
				await this.postLoginSetup(username, options);
				return {success: true, username};
			}

			case 'code_required': {
				return {
					success: false,
					verificationMessage: outcome.message,
					verificationMethod: outcome.method,
				};
			}

			case 'error': {
				return {success: false, error: outcome.error};
			}
		}
	}

	private async postLoginSetup(
		username: string,
		options: {
			initializeRealtime?: boolean;
		},
	): Promise<void> {
		const originalUsername = username;
		const {initializeRealtime = true} = options;

		await this.saveSessionState();

		// Use the original username to maintain consistency with session file paths
		// Instagram API may return username in different casing (usually lowercase)
		await this.configManager.set('login.currentUsername', originalUsername);
		this.username = originalUsername.toLowerCase();

		const defaultUsername = this.configManager.get('login.defaultUsername');
		if (!defaultUsername) {
			await this.configManager.set('login.defaultUsername', originalUsername);
		}

		// Run post-login setup tasks in parallel to speed up initialization
		await Promise.all([
			(async () => {
				if (initializeRealtime) {
					try {
						await this.initializeRealtime();
					} catch (error) {
						this.isRealtimeLost = isConnectionProblem(error);
						this.setRealtimeStatus('error');
						if (!this.problem) {
							this.reportProblem(
								this.isRealtimeLost
									? getErrorText(error)
									: `Realtime connection failed: ${getErrorText(error)}`,
							);
						}
					}
				}
			})(),
			(async () => {
				if (!this.loginFlowStates.postLoginDone) {
					await this.postLoginFlow();
					// Continue even if postLoginFlow fails
					this.loginFlowStates.postLoginDone = true;
				}
			})(),
		]);
	}
}
