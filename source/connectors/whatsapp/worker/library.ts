import {
	fetchLatestWaWebVersion,
	makeWASocket,
	proto,
	type AuthenticationState,
	type ReconnectPolicy,
	type UserFacingSocketConfig,
	type WAMessageKey,
	type WASocket,
	type WAVersion,
} from 'baileys';
import {isChatJid, normalizeJid} from './jid.js';

/** What is used of the library */
export type Socket = Pick<
	WASocket,
	| 'ev'
	| 'connect'
	| 'disconnect'
	| 'destroy'
	| 'logout'
	| 'relayMessage'
	| 'fetchMessageHistory'
	| 'sendPeerDataOperationMessage'
	| 'resyncAppState'
	| 'groupFetchAllParticipating'
	| 'presenceSubscribe'
	| 'sendPresenceUpdate'
	| 'readMessages'
	| 'sendReceipts'
	| 'chatModify'
	| 'updateMediaMessage'
	| 'refreshMediaConn'
>;

export type SocketOptions = {
	readonly auth: AuthenticationState;
	readonly getMessage: (
		key: WAMessageKey,
	) => Promise<proto.IMessage | undefined>;
	readonly reconnect: ReconnectPolicy;
	/** Missing for the one that comes with the library */
	readonly version?: WAVersion;
};

/** Nobody reads what the library writes, and it could have texts and numbers */
const silent = {
	level: 'silent',
	child: () => silent,
	trace() {},
	debug() {},
	info() {},
	warn() {},
	error() {},
};

const {HistorySyncType} = proto.HistorySync;
/** How long the servers can take to answer, less than the app waits */
const QUERY_TIMEOUT_MS = 20_000;
const KEEP_ALIVE_MS = 30_000;

/** What does not change from one connection to the next */
export const socketConfig = {
	logger: silent,
	// As the phone shows it among the linked devices
	browser: ['AI1', 'Chrome', '1.0'],
	autoConnect: false,
	defaultQueryTimeoutMs: QUERY_TIMEOUT_MS,
	// The only thing that leaves when nothing happens, or nobody would know that
	// the connection dropped: it says only that this computer is still there
	keepAliveIntervalMs: KEEP_ALIVE_MS,
	// Never "online" because the app is open
	markOnlineOnConnect: false,
	// Who changes something here already knows it. Its own "this chat was read"
	// would come back as from the phone, also for what came in the meantime
	emitOwnEvents: false,
	// Only the recent chats: the messages are asked for when they are needed
	syncFullHistory: false,
	shouldSyncHistoryMessage: ({syncType}) =>
		Number(syncType) !== Number(HistorySyncType.FULL),
	// Statuses and channels are not even opened
	shouldIgnoreJid(jid) {
		const isList = jid.endsWith('@broadcast') && jid !== 'status@broadcast';
		return jid.includes('@') && !isList && !isChatJid(normalizeJid(jid));
	},
	// It would visit the links that are sent
	generateHighQualityLinkPreview: false,
} satisfies Omit<UserFacingSocketConfig, 'auth'>;

/** The only place where a connection with WhatsApp is made. */
export function openSocket({version, ...options}: SocketOptions): Socket {
	return makeWASocket({
		...socketConfig,
		...options,
		...(version ? {version} : {}),
	});
}

/** @returns nothing if it cannot be known */
export async function getLatestVersion(): Promise<WAVersion | undefined> {
	const {version, isLatest} = await fetchLatestWaWebVersion();
	return isLatest ? version : undefined;
}
