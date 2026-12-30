import React, {useState, useEffect, useMemo, useRef, useCallback} from 'react';
import {
	Box,
	Text,
	useInput,
	usePaste,
	useApp,
	useWindowSize,
	type Key,
} from 'ink';
import {InkPictureProvider} from 'ink-picture';
import type {
	Thread,
	ChatState,
	InboxFolder,
	Message,
	ReactionEvent,
	SeenEvent,
} from '../../types/instagram.js';
import type {RealtimeStatus} from '../../client.js';
import CompactMessageList from '../components/compact-message-list.js';
import MessageList from '../components/message-list.js';
import InputBox from '../components/input-box.js';
import ChatHeader, {type Notice} from '../components/chat-header.js';
import KeyHelp from '../components/key-help.js';
import FreeSpace from '../components/free-space.js';
import ThreadList, {
	getThreadRows,
	type ThreadListPosition,
} from '../components/thread-list.js';
import ScrollView, {
	type ScrollPosition,
	type ScrollViewRef,
} from '../components/scroll-view.js';
import {useClient} from '../context/client-context.js';
import {
	acceptFirstMessage,
	isChatCommand,
	parseAndDispatchChatCommand,
} from '../../utils/chat-commands.js';
import FullScreen from '../components/full-screen.js';
import {
	hasPhotoPath,
	onePhotoMessage,
	preprocessMessage,
} from '../../utils/preprocess.js';
import {describeSendProblem} from '../../utils/photo-sender.js';
import SearchInput from '../components/search-input.js';
import SinglePostView from '../components/single-post-view.js';
import MediaViewer from '../components/media-viewer.js';
import SettingsView from '../components/settings-view.js';
import ViewOncePrompt from '../components/view-once-prompt.js';
import ReactionPicker from '../components/reaction-picker.js';
import VoiceBar from '../components/voice-bar.js';
import PhotoDraftView from '../components/photo-draft.js';
import {useEscapeLock, useEscapeSequences} from '../hooks/use-escape.js';
import {useImageProtocol} from '../hooks/use-image-protocol.js';
import {useIncompleteNews} from '../hooks/use-incomplete-news.js';
import {useMediaOpener} from '../hooks/use-media-opener.js';
import {usePhotoDraft} from '../hooks/use-photo-draft.js';
import {
	VoiceContext,
	useVoicePlayback,
	useVoicePlayer,
} from '../hooks/use-voice-player.js';
import {useWindowFocus} from '../hooks/use-window-focus.js';
import {useChatSearch, type SearchMode} from '../hooks/use-chat-search.js';
import {useRetry} from '../hooks/use-retry.js';
import {useSeenMarker} from '../hooks/use-seen-marker.js';
import {
	addOwnMessage,
	addReaction,
	makeOwnMessage,
	receiveMessage,
	type OwnMessage,
} from '../../utils/chat-updates.js';
import {
	catchUpMessages,
	getMessagePreviewText,
	mergeMessages,
} from '../../utils/thread-utils.js';
import {readClipboard as readSystemClipboard} from '../../utils/clipboard.js';
import {sendDesktopNotification} from '../../utils/desktop-notifier.js';
import {
	getErrorText,
	isConnectionProblem,
	notLoadedMessage,
} from '../../utils/error-text.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {Inbox} from '../../utils/inbox.js';
import {getKeyHints, getSelectionStep} from '../../utils/key-hints.js';
import type {startPlayback} from '../../utils/video-player.js';
import {
	addViewNumbers,
	canStillOpen,
	isViewable,
} from '../../utils/viewable.js';

const FOLDERS: InboxFolder[] = ['primary', 'general', 'requests'];
// A folder opened again after this long is loaded from scratch
const FOLDER_CACHE_MS = 5 * 60_000;
// While the live connection is down the open chat is checked every now and
// then: less and less often as long as nothing new arrives
const FIRST_CHECK_MS = 60_000;
const MAX_CHECK_MS = 10 * 60_000;
// Requests made on their own after a reconnection are at least this far apart
const CATCH_UP_INTERVAL_MS = 60_000;
// A chat that is not in the list makes it load again at most this often
const UNLISTED_INTERVAL_MS = 5 * 60_000;
// Pages loaded on their own to fill the screen, before waiting for the user
const MAX_AUTOMATIC_PAGES = 5;
// Header, help line and the row FullScreen leaves free; the roomier layout has
// the folders on a row of their own
const LIST_CHROME_ROWS = {compact: 3, classic: 4};
// The same around a conversation, plus the composer and two rows to find the
// place again after moving by a page
const PAGE_CHROME_ROWS = {compact: 6, classic: 8};
const INFO_MS = 3000;
const ERROR_MS = 10_000;

const emptyChatTexts = {
	loading: 'Loading messages...',
	ready: 'No messages here yet.',
	failed: 'Press Esc and open it again.',
	lost: 'No connection: this chat will load on its own when it is back.',
};

/** Commands are not worth keeping, unless they carry a text for someone. */
const isDraft = (text: string) =>
	text.trim() !== '' && !/^:(?!:|reply\s)/.test(text);

type ChatViewProps = {
	readonly initialSearchQuery?: string;
	readonly initialSearchMode?: SearchMode;
	readonly readClipboard?: typeof readSystemClipboard;
	readonly playVoice?: typeof startPlayback;
};

export default function ChatView({
	initialSearchQuery,
	initialSearchMode,
	readClipboard = readSystemClipboard,
	playVoice,
}: ChatViewProps) {
	const {exit} = useApp();
	const client = useClient();
	const {columns: width, rows: height} = useWindowSize();
	const isWindowFocused = useWindowFocus();
	const imageProtocol = useImageProtocol();
	const scrollViewRef = useRef<ScrollViewRef | undefined>(undefined);

	const [chatState, setChatState] = useState<ChatState>(() => ({
		threads: [],
		messages: [],
		loading: true,
		loadingMoreThreads: false,
		currentThread: undefined,
		selectedMessageId: undefined,
		isSelectionMode: false,
	}));
	// Of the live connection: stays until it is back
	const [liveProblem, setLiveProblem] = useState(() => client.getProblem());
	// Read by what runs later, so that it finds the latest state
	const messagesRef = useRef(chatState.messages);
	messagesRef.current = chatState.messages;
	const messageCursorRef = useRef(chatState.messageCursor);
	messageCursorRef.current = chatState.messageCursor;
	const currentThreadRef = useRef(chatState.currentThread);
	currentThreadRef.current = chatState.currentThread;

	const [currentView, setCurrentView] = useState<'threads' | 'chat'>('threads');
	const [realtimeStatus, setRealtimeStatus] = useState<RealtimeStatus>(() =>
		client.getRealtimeStatus(),
	);
	const wasOfflineRef = useRef(false);
	const [reconnectionCount, setReconnectionCount] = useState(0);
	const lastCatchUpRef = useRef(0);

	// The list of chats
	const [folder, setFolder] = useState<InboxFolder>('primary');
	const folderRef = useRef(folder);
	folderRef.current = folder;
	const inboxRef = useRef<Inbox | undefined>(undefined);
	inboxRef.current ??= new Inbox(async (threadId, itemId, isLive) =>
		isLive
			? client.markItemAsSeen(threadId, itemId)
			: client.markThreadAsSeen(threadId, itemId),
	);
	const inbox = inboxRef.current;
	const listPositionsRef = useRef(new Map<InboxFolder, ThreadListPosition>());
	const [listPosition, setListPosition] = useState<
		ThreadListPosition | undefined
	>(undefined);
	// The list could not be loaded because the network was down
	const [isListLost, setIsListLost] = useState(false);
	const automaticPagesRef = useRef(0);
	const isRefreshingRef = useRef(false);
	const unlistedThreadsRef = useRef(new Map<string, number>());
	const [notices, setNotices] = useState<ReadonlyMap<string, Notice>>(
		new Map(),
	);

	// The open chat. The number goes up every time a chat is opened or left:
	// answers to an earlier visit are thrown away
	const visitRef = useRef(0);
	const [chatStatus, setChatStatus] = useState<
		'loading' | 'ready' | 'failed' | 'lost'
	>('loading');
	const chatStatusRef = useRef(chatStatus);
	chatStatusRef.current = chatStatus;
	const [chatProblem, setChatProblem] = useState('');
	const scrollPositionRef = useRef<ScrollPosition | undefined>(undefined);
	const [isAtEnd, setIsAtEnd] = useState(false);
	/** For the messages: none in a window that is too low */
	const [messageRows, setMessageRows] = useState(0);
	const [isLoadingOlder, setIsLoadingOlder] = useState(false);
	const viewNumbersRef = useRef<ReadonlyMap<string, number>>(new Map());
	const markingRef = useRef(new Set<string>());

	// What is being written, by chat
	const drafts = useRef(new Map<string, string>()).current;
	// Goes up to put a text back in the composer
	const [composerVersion, setComposerVersion] = useState(0);
	const [replyTo, setReplyTo] = useState<Message | undefined>(undefined);
	const [isReacting, setIsReacting] = useState(false);
	const sendingCountRef = useRef(0);

	const [isSettingsOpen, setIsSettingsOpen] = useState(false);

	const [notification, setNotification] = useState<
		{text: string; isError: boolean} | undefined
	>(undefined);
	const showMessage = useCallback((text: string) => {
		setNotification({text, isError: false});
	}, []);
	const showError = useCallback((text: string) => {
		setNotification({text, isError: true});
	}, []);

	useEffect(() => {
		if (!notification) return;
		const timer = setTimeout(
			() => {
				setNotification(undefined);
			},
			notification.isError ? ERROR_MS : INFO_MS,
		);
		return () => {
			clearTimeout(timer);
		};
	}, [notification]);

	const {currentThread, messages} = chatState;
	const voice = useVoicePlayer({play: playVoice, messages, onError: showError});
	const hasVoiceBar = useVoicePlayback(Boolean, voice);
	const playingId = useVoicePlayback(
		playback => (playback?.isPlaying ? playback.message.id : undefined),
		voice,
	);
	const media = useMediaOpener({
		client,
		isRequest: Boolean(currentThread?.isRequest),
		// Opening something and leaving the chat is changing one's mind
		getVisit: useCallback(() => visitRef.current, []),
		onVoice: voice.toggle,
		onUpdated: useCallback((updated: Message) => {
			setChatState(previous => ({
				...previous,
				messages: previous.messages.map(message =>
					message.id === updated.id ? updated : message,
				),
			}));
		}, []),
		onError: showError,
	});
	const {viewOnce} = media;
	const isVideoShown =
		media.shown && 'item' in media.shown && media.shown.item.kind === 'video';
	useEffect(() => {
		if (isVideoShown) voice.pause();
	}, [isVideoShown, voice]);

	const hasOverlay = isSettingsOpen || media.shown !== undefined;
	const isReading =
		isWindowFocused &&
		currentView === 'chat' &&
		chatStatus === 'ready' &&
		!hasOverlay &&
		messageRows > 0 &&
		(isAtEnd || messages.length === 0) &&
		currentThread !== undefined &&
		!currentThread.isRequest;
	const isReadingRef = useRef(isReading);
	isReadingRef.current = isReading;

	/** Shows the chats as they are now: to call after every change of the inbox */
	const showInbox = useCallback(() => {
		setChatState(previous => {
			const list = inbox.getList(folderRef.current);
			const {currentThread} = previous;
			return {
				...previous,
				threads: list?.threads ?? [],
				hasMoreThreads: list?.hasMore,
				currentThread:
					currentThread && (inbox.getThread(currentThread.id) ?? currentThread),
			};
		});
	}, [inbox]);

	useSeenMarker({
		client,
		threadId: currentThread?.id,
		messages,
		readState: inbox.readState,
		isReading,
		connection: realtimeStatus,
		onSeen: showInbox,
	});

	/** From the list, without opening the chat */
	const toggleUnread = async (shown: Thread) => {
		const {id, title, isRequest} = shown;
		const {readState} = inbox;
		if (isRequest) {
			showError(acceptFirstMessage);
			return;
		}

		if (markingRef.current.has(id)) return;

		// Something can come right before the key: then the user has not seen it,
		// and wants what the screen still says
		const {unread, lastMessage} = inbox.getThread(id) ?? shown;
		if (unread !== shown.unread || lastMessage?.id !== shown.lastMessage?.id) {
			showError(`Not marked: ${title} has just changed`);
			return;
		}

		markingRef.current.add(id);
		try {
			if (readState.isUnread(id)) {
				const receipt = readState.getReceipt(id);
				if (receipt) await readState.mark(id, receipt);
				showMessage(
					receipt
						? `Marked as read: ${title} can see it`
						: 'Not marked: open the chat to read it',
				);
			} else {
				await client.markThreadAsUnread(id);
				readState.markUnread(id);
				showMessage(`Marked as unread: ${title}`);
			}

			showInbox();
		} catch (error) {
			showError(`Not marked: ${getErrorText(error)}`);
		} finally {
			markingRef.current.delete(id);
		}
	};

	/** Loads the first page of the chat that is open now */
	const loadChat = async (selected: Thread) => {
		const visit = visitRef.current;
		const isCurrent = () => visitRef.current === visit;

		let thread = selected;
		// People found by searching don't have a chat yet, or it is not known
		if (selected.id.startsWith('PENDING_')) {
			const person = selected.id.replace('PENDING_', '');
			thread = inbox.open(await client.ensureThread(person));
			if (!isCurrent()) return;

			const typed = drafts.get(selected.id);
			if (typed && !drafts.has(thread.id)) drafts.set(thread.id, typed);
			drafts.delete(selected.id);
			const found = thread;
			setChatState(previous => ({...previous, currentThread: found}));
		}

		const askedAt = inbox.now();
		const page = await client.getMessages(thread.id);
		// An earlier attempt can answer after the one that worked
		if (!isCurrent() || chatStatusRef.current === 'ready') return;

		inbox.addPage(thread.id, page, askedAt);
		setChatState(previous => ({
			...previous,
			// Some may have arrived while loading
			messages: mergeMessages(page.messages, previous.messages),
			messageCursor: page.cursor,
		}));
		showInbox();
		setChatStatus('ready');
	};

	const openThread = async (selected: Thread) => {
		const visit = ++visitRef.current;

		chatStatusRef.current = 'loading';
		scrollPositionRef.current = undefined;
		viewNumbersRef.current = new Map();
		setIsAtEnd(false);
		setReplyTo(undefined);
		setIsLoadingOlder(false);
		setCurrentView('chat');
		setChatStatus('loading');
		setNotices(previous => {
			const others = new Map(previous);
			others.delete(selected.id);
			return others;
		});
		setChatState(previous => ({
			...previous,
			currentThread: selected.id.startsWith('PENDING_')
				? selected
				: inbox.open(selected),
			messages: [],
			messageCursor: undefined,
			selectedMessageId: undefined,
			isSelectionMode: false,
		}));

		try {
			await loadChat(selected);
		} catch (error) {
			if (visitRef.current !== visit) return;
			setChatStatus(isConnectionProblem(error) ? 'lost' : 'failed');
			setChatProblem(getErrorText(error));
		}
	};

	useRetry(
		currentView === 'chat' && chatStatus === 'lost',
		async () => {
			const thread = currentThreadRef.current;
			if (thread) await client.runInBackground(async () => loadChat(thread));
		},
		{
			startAgain: realtimeStatus,
			scope: String(visitRef.current),
			onGiveUp(error) {
				setChatStatus('failed');
				setChatProblem(getErrorText(error));
			},
		},
	);

	const closeThread = () => {
		visitRef.current++;
		setCurrentView('threads');
		setReplyTo(undefined);
		setIsReacting(false);
		media.cancelViewOnce();
		setChatState(previous => ({
			...previous,
			currentThread: undefined,
			messages: [],
			messageCursor: undefined,
			selectedMessageId: undefined,
			isSelectionMode: false,
		}));
	};

	const search = useChatSearch({
		client,
		initialSearch:
			initialSearchMode && initialSearchQuery
				? {mode: initialSearchMode, query: initialSearchQuery}
				: undefined,
		onOpen(thread) {
			search.close();
			void openThread(thread);
		},
		onError: showError,
	});
	// In the list "/" starts a search: "/settings" works there too
	const isSettingsQuery =
		search.mode === 'title' && search.query.trim().toLowerCase() === 'settings';

	// Load threads when client is ready and when the folder changes
	useEffect(() => {
		let isCurrent = true;

		const loadThreads = async () => {
			const list = inbox.getList(folder);
			if (list && Date.now() - list.loadedAt < FOLDER_CACHE_MS) return;

			automaticPagesRef.current = 0;
			setIsListLost(false);
			try {
				setChatState(previous => ({...previous, loading: true}));
				const askedAt = inbox.now();
				const page = await client.getThreads(false, folder);
				inbox.addFirstPage(folder, {...page, askedAt});
				showInbox();
				if (!isCurrent) return;
				setChatState(previous => ({
					...previous,
					loading: false,
					error: undefined,
				}));
			} catch (error) {
				if (!isCurrent) return;
				setIsListLost(isConnectionProblem(error));
				setChatState(previous => ({
					...previous,
					loading: false,
					error: getErrorText(error),
				}));
			}
		};

		void loadThreads();

		return () => {
			isCurrent = false;
		};
	}, [client, folder, inbox, showInbox]);

	/** They load again when they are opened */
	const expireOtherFolders = useCallback(() => {
		for (const name of FOLDERS) {
			if (name !== folderRef.current) inbox.expire(name);
		}
	}, [inbox]);

	// Loads the first page of the current folder again, on top of the list
	const refreshThreads = useCallback(async () => {
		if (isRefreshingRef.current) return;

		isRefreshingRef.current = true;
		const refreshed = folderRef.current;
		const askedAt = inbox.now();
		try {
			const page = await client.getThreads(false, refreshed);
			inbox.addFirstPage(refreshed, {...page, askedAt});
			showInbox();
			if (folderRef.current !== refreshed) return;
			setIsListLost(false);
			setChatState(previous => ({
				...previous,
				loading: false,
				error: undefined,
			}));
		} finally {
			isRefreshingRef.current = false;
		}
	}, [client, inbox, showInbox]);

	useRetry(isListLost, async () => client.runInBackground(refreshThreads), {
		startAgain: realtimeStatus,
		scope: folder,
		onGiveUp(error) {
			setIsListLost(false);
			setChatState(previous => ({
				...previous,
				error: getErrorText(error),
			}));
		},
	});
	// Opening it can also take a while: the attempts go on until it is there
	useRetry(
		realtimeStatus !== 'connected' && client.hasLostRealtime(),
		async () => client.runInBackground(async () => client.retryRealtime()),
		{
			onGiveUp(error) {
				setLiveProblem(`Realtime connection failed: ${getErrorText(error)}`);
			},
		},
	);

	// Looks for new messages in the open chat; returns whether there were any
	const refreshMessages = useCallback(async (): Promise<boolean> => {
		const thread = currentThreadRef.current;
		if (!thread || chatStatusRef.current !== 'ready') return false;

		const visit = visitRef.current;
		const askedAt = inbox.now();
		const page = await client.getMessages(thread.id);
		if (visitRef.current !== visit) return false;

		const {messages: latest, cursor} = page;
		const known = new Set(messagesRef.current.map(({id}) => id));
		const {hasGap} = catchUpMessages(messagesRef.current, latest);
		inbox.addPage(thread.id, page, askedAt);
		setChatState(previous => ({
			...previous,
			messages: catchUpMessages(previous.messages, latest).messages,
			messageCursor: hasGap ? cursor : previous.messageCursor,
		}));
		showInbox();
		return latest.some(({id}) => !known.has(id));
	}, [client, inbox, showInbox]);

	const refreshByHand = async () => {
		showMessage('Refreshing...');
		try {
			await refreshThreads();
			setLiveProblem(undefined);
			await client.retryRealtime();
			showMessage('Up to date');
		} catch (error) {
			showError(getErrorText(error));
		}
	};

	const switchFolder = (nextFolder: InboxFolder) => {
		if (nextFolder === folderRef.current) return;

		// At once: another key can come before the next render
		folderRef.current = nextFolder;
		setFolder(nextFolder);
		setIsListLost(false);
		setListPosition(undefined);
		setChatState(previous => ({
			...previous,
			loading: !inbox.getList(nextFolder),
			loadingMoreThreads: false,
			error: undefined,
		}));
		showInbox();
	};

	// Effect for realtime status and errors (no thread dependency)
	useEffect(() => {
		const handleError = (error: Error) => {
			setLiveProblem(error.message);
		};

		// Said once for each interruption, and not at every attempt
		const reasons = new Set<string>();
		let isInterrupted = false;
		const noteStatus = (status: RealtimeStatus) => {
			setRealtimeStatus(status);
			const isDropped = status === 'disconnected' || status === 'error';
			const isBack = isInterrupted && status === 'connected';
			if (!isDropped && !isBack) return;

			isInterrupted = isDropped;
			// It can drop and be back before the next render
			if (isDropped) {
				inbox.readState.interrupt();
				wasOfflineRef.current = true;
			} else {
				inbox.readState.resume();
				setReconnectionCount(count => count + 1);
			}
		};

		const handleStatus = (status: RealtimeStatus, reason?: string) => {
			noteStatus(status);
			if (status === 'connected') {
				setLiveProblem(undefined);
				if (reasons.size > 0) showMessage('Connected again');
				reasons.clear();
			} else if (reason && !reasons.has(reason)) {
				showError(reason);
				reasons.add(reason);
			}
		};

		client.on('realtimeStatus', handleStatus);
		client.on('error', handleError);
		noteStatus(client.getRealtimeStatus());

		return () => {
			client.off('realtimeStatus', handleStatus);
			client.off('error', handleError);
		};
	}, [client, inbox, showError, showMessage]);

	// Effect for message events: refs, so that none is lost between two chats
	useEffect(() => {
		const handleMessage = (message: Message) => {
			const {threadId} = message;
			const isOpen = currentThreadRef.current?.id === threadId;
			const isNews = inbox.receive(message);
			setChatState(previous => receiveMessage(previous, message));
			showInbox();

			// The chat may be new, or further down a list
			const lastTry = unlistedThreadsRef.current.get(threadId) ?? 0;
			if (
				!inbox.isListed(threadId) &&
				Date.now() - lastTry > UNLISTED_INTERVAL_MS
			) {
				unlistedThreadsRef.current.set(threadId, Date.now());
				expireOtherFolders();
				// On its own: if it fails, the list stays as it is
				client.runInBackground(refreshThreads).catch(() => undefined);
			}

			const thread = inbox.getThread(threadId);
			if (!isNews || thread?.muted) return;
			if (isOpen && isReadingRef.current) return;

			const title = thread?.title ?? `@${message.username}`;
			if (!isOpen) {
				setNotices(previous => {
					// The latest goes last
					const updated = new Map(previous);
					updated.delete(threadId);
					return updated.set(threadId, {
						title,
						count: (previous.get(threadId)?.count ?? 0) + 1,
					});
				});
			}

			// Realtime message pks don't always match the pk format cached from
			// the inbox fetch, so fall back to the sole participant on 1:1 DMs.
			const sender =
				thread?.users.find(({pk}) => pk === message.userId) ??
				(thread?.users.length === 1 ? thread.users[0] : undefined);
			void sendDesktopNotification({
				title,
				message: getMessagePreviewText(message),
				iconUrl: sender?.profilePicUrl,
			});
		};

		// A like: the chat is to read, but nobody wrote
		const handleActivity = (activity: Message) => {
			inbox.receive(activity);
			showInbox();
		};

		client.on('message', handleMessage);
		client.on('activity', handleActivity);

		return () => {
			client.off('message', handleMessage);
			client.off('activity', handleActivity);
		};
	}, [client, inbox, refreshThreads, expireOtherFolders, showInbox]);

	// Effect for threadseen events
	useEffect(() => {
		const handleThreadSeen = ({threadId, itemId}: SeenEvent) => {
			const seen = messagesRef.current.find(({id}) => id === itemId);
			const seenAt = seen?.timestamp ?? new Date();
			inbox.setSeenByOthers(threadId, seenAt);
			showInbox();
		};

		client.on('threadSeen', handleThreadSeen);

		return () => {
			client.off('threadSeen', handleThreadSeen);
		};
	}, [client, inbox, showInbox]);

	// Effect for reaction events
	useEffect(() => {
		const handleReaction = (event: ReactionEvent) => {
			setChatState(previous =>
				previous.currentThread?.id === event.threadId
					? {...previous, messages: addReaction(previous.messages, event)}
					: previous,
			);
		};

		client.on('reaction', handleReaction);

		return () => {
			client.off('reaction', handleReaction);
		};
	}, [client]);

	useIncompleteNews({
		client,
		getOpenThreadId: () => currentThreadRef.current?.id,
		// What is loading now was asked for before
		isLoading: () =>
			isRefreshingRef.current ||
			(currentThreadRef.current !== undefined &&
				chatStatusRef.current === 'loading'),
		refreshMessages,
		async refreshThreads() {
			expireOtherFolders();
			await refreshThreads();
		},
	});

	// Without the live connection, check the open chat now and then
	const openThreadId = currentThread?.id;
	const isOffline =
		realtimeStatus === 'disconnected' || realtimeStatus === 'error';
	useEffect(() => {
		if (!openThreadId || !isOffline) return;

		let delay = FIRST_CHECK_MS;
		let timer: NodeJS.Timeout | undefined;
		let isCurrent = true;

		const check = async () => {
			let hasNews = false;
			try {
				hasNews = await client.runInBackground(refreshMessages);
			} catch {
				// Already logged by the client: the next check comes later
			}

			if (!isCurrent) return;
			delay = hasNews ? FIRST_CHECK_MS : Math.min(delay * 2, MAX_CHECK_MS);
			timer = setTimeout(check, delay);
		};

		timer = setTimeout(check, delay);

		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	}, [client, openThreadId, isOffline, refreshMessages]);

	// Once the live connection is back, load what arrived in the meantime
	useEffect(() => {
		if (realtimeStatus !== 'connected' || !wasOfflineRef.current) return;

		const catchUp = async () => {
			wasOfflineRef.current = false;
			lastCatchUpRef.current = Date.now();
			try {
				await client.runInBackground(async () => {
					await refreshThreads();
					// The list can take a while: the wait starts from the last request
					lastCatchUpRef.current = Date.now();
					await refreshMessages();
				});
			} catch {
				// Already logged by the client; new messages arrive live again
			}
		};

		const elapsed = Date.now() - lastCatchUpRef.current;
		const timer = setTimeout(
			catchUp,
			Math.max(0, CATCH_UP_INTERVAL_MS - elapsed),
		);
		return () => {
			clearTimeout(timer);
		};
	}, [
		client,
		realtimeStatus,
		reconnectionCount,
		refreshThreads,
		refreshMessages,
	]);

	// If that did not work, the open chat was still loading, or the list tells of
	// more, something is missing: until it is there, nothing new is marked as seen
	useRetry(
		realtimeStatus === 'connected' &&
			currentView === 'chat' &&
			chatStatus === 'ready' &&
			currentThread !== undefined &&
			inbox.readState.isBehind(currentThread.id),
		async () => {
			if (Date.now() - lastCatchUpRef.current < CATCH_UP_INTERVAL_MS) return;
			lastCatchUpRef.current = Date.now();
			await client.runInBackground(refreshMessages);
		},
		{scope: String(visitRef.current)},
	);

	// Close the live connection when leaving, not every time its status changes
	useEffect(
		() => () => {
			// Nothing more is asked for the open chat
			currentThreadRef.current = undefined;
			void client.shutdown();
		},
		[client],
	);

	const handleOpenSettings = useCallback(() => {
		setIsSettingsOpen(true);
	}, []);
	const handleCloseSettings = useCallback(() => {
		setIsSettingsOpen(false);
	}, []);

	/** Shows at once what is sent from here, and later what became of it */
	const showOwnMessage = useCallback(
		(own: OwnMessage, replacedId?: string) => {
			const message = makeOwnMessage(
				{...own, username: client.getUsername() ?? 'You'},
				messagesRef.current.at(-1)?.timestamp.getTime() ?? 0,
			);
			if (own.delivery === 'sent') inbox.addOwn(message);
			setChatState(previous => addOwnMessage(previous, message, replacedId));
			showInbox();
		},
		[client, inbox, showInbox],
	);

	/** Another chat can be open by now, and its end would count as seen */
	const scrollToOwn = (threadId: string) => {
		if (currentThreadRef.current?.id !== threadId) return;
		scrollViewRef.current?.scrollToEnd(false);
	};

	const photo = usePhotoDraft({
		thread: currentThread,
		messages,
		isReady: chatStatus === 'ready',
		readClipboard,
		async send(threadId, photoToSend, view) {
			const id = await client.sendPhoto(threadId, photoToSend, view);
			// Instagram tells of these in its own way, and perhaps late
			if (view !== 'keep') {
				showOwnMessage({id, threadId, view, delivery: 'sent'});
				scrollToOwn(threadId);
			}

			return id;
		},
		onMessage: showMessage,
		onError: showError,
	});

	/** A text that was not sent goes back to where it was written */
	const giveBack = (threadId: string, text: string) => {
		const typed = drafts.get(threadId);
		drafts.set(threadId, typed ? `${text} ${typed}` : text);
		setComposerVersion(version => version + 1);
	};

	// What was left of a text whose photo was sent: until it changes, it cannot
	// send another photo
	const photoTextRef = useRef<string | undefined>(undefined);
	const sendText = async (
		thread: Thread,
		text: string,
		{original, hasPhoto}: {original?: Message; hasPhoto: boolean},
	) => {
		const threadId = thread.id;
		const sendingId = `sending_${++sendingCountRef.current}`;
		let unsent = text;
		showOwnMessage({
			id: sendingId,
			threadId,
			text,
			replyTo: original,
			delivery: 'sending',
		});
		scrollToOwn(threadId);

		const removeSending = () => {
			setChatState(previous => ({
				...previous,
				messages: previous.messages.filter(({id}) => id !== sendingId),
			}));
		};

		try {
			const finalText = await preprocessMessage(text, {
				client,
				threadId,
				hasPhoto,
				onPhotoSent(rest) {
					// Trying again must not send the same photo twice
					unsent = rest;
				},
			});
			if (!finalText) {
				removeSending();
				showMessage('Sent');
				return;
			}

			// Files are already sent: only the text is left to try again
			unsent = finalText;
			const id = original
				? await client.sendReply(threadId, finalText, original)
				: await client.sendMessage(threadId, finalText);
			showOwnMessage(
				{id, threadId, text: finalText, replyTo: original, delivery: 'sent'},
				sendingId,
			);
		} catch (error) {
			removeSending();
			const text = unsent.startsWith(':') ? `:${unsent}` : unsent;
			giveBack(threadId, text);
			if (hasPhoto) photoTextRef.current = text;
			if (original && currentThreadRef.current?.id === threadId) {
				setReplyTo(original);
			}

			const what = hasPhoto ? 'Only the photo was sent to' : 'Not sent to';
			showError(describeSendProblem(`${what} ${thread.title}`, error));
		}
	};

	const handleSend = async (text: string, hasPhoto = false) => {
		const thread = currentThread;
		if (!thread) return;

		const refuse = (reason: string) => {
			giveBack(thread.id, text);
			showError(reason);
		};

		const result = await parseAndDispatchChatCommand(text, {
			client,
			chatState,
			setChatState,
			height,
			scrollViewRef,
			viewNumbers,
			onOpenMessage: media.open,
			onOpenSettings: handleOpenSettings,
			onAccepted(accepted) {
				inbox.accept(accepted);
				showInbox();
				// The other folders load again when they are opened
				if (folderRef.current !== 'requests') {
					client.runInBackground(refreshThreads).catch(() => undefined);
				}
			},
			onSent(sent) {
				showOwnMessage({...sent, delivery: 'sent'});
				scrollToOwn(sent.threadId);
			},
		});

		if (result.isCommand && result.isDone) {
			if (result.systemMessage) showMessage(result.systemMessage);
		} else if (result.isCommand) {
			refuse(result.systemMessage ?? 'Not done');
		} else if (thread.isRequest) {
			refuse(acceptFirstMessage);
		} else if (chatStatus === 'ready') {
			setReplyTo(undefined);
			const finalText = result.processedText ?? text;
			await sendText(thread, finalText, {original: replyTo, hasPhoto});
		} else {
			refuse(notLoadedMessage);
		}
	};

	/** The photo goes first and the text after it, as in the Instagram app */
	const handleSubmit = async (text: string) => {
		if (isChatCommand(text)) {
			await handleSend(text);
			return;
		}

		const threadId = currentThread!.id;
		const keep = (reason?: string) => {
			if (text) giveBack(threadId, text);
			if (reason) showError(reason);
		};

		if (photo.isPasting()) {
			keep('Wait: something is still being pasted');
			return;
		}

		const draft = photo.getDraft();
		if (draft) {
			if (text && (await hasPhotoPath(text))) {
				keep(onePhotoMessage);
				return;
			}

			if (!(await photo.sendDraft(draft))) {
				keep();
				return;
			}
		}

		const isWithPhoto = draft !== undefined || text === photoTextRef.current;
		if (text) await handleSend(text, isWithPhoto);
	};

	const handleDraftChange = (text: string) => {
		if (!currentThread) return;
		if (isDraft(text)) {
			drafts.set(currentThread.id, text);
		} else {
			drafts.delete(currentThread.id);
		}
	};

	const handleReact = async (emoji: string) => {
		const selected = messages.find(
			({id}) => id === chatState.selectedMessageId,
		);
		setIsReacting(false);
		if (!currentThread || !selected) return;
		try {
			await client.sendReaction(currentThread.id, selected.id, emoji);
			showMessage(`${emoji} sent`);
		} catch (error) {
			showError(getErrorText(error));
		}
	};

	const selectedMessage = messages.find(
		({id}) => id === chatState.selectedMessageId,
	);
	// Several keys can come before the next render
	const selectedIdRef = useRef(chatState.selectedMessageId);
	selectedIdRef.current = chatState.selectedMessageId;
	const settings = getChatSettings();
	const {isCompact} = settings;
	const layout = isCompact ? 'compact' : 'classic';
	const voiceRows = hasVoiceBar ? 1 : 0;
	const canOpen = (message?: Message) =>
		message !== undefined && isViewable(message, settings);

	const enterMessages = () => {
		const index = scrollViewRef.current?.getLastVisibleChild() ?? -1;
		const selected = messages[index] ?? messages.at(-1);
		if (!selected) return;
		selectedIdRef.current = selected.id;
		setChatState(previous => ({
			...previous,
			isSelectionMode: true,
			selectedMessageId: selected.id,
		}));
	};

	const leaveMessages = (isSelectionKept = false) => {
		setChatState(previous => ({
			...previous,
			isSelectionMode: false,
			selectedMessageId: isSelectionKept
				? previous.selectedMessageId
				: undefined,
		}));
	};

	const loadOlder = async () => {
		const cursor = messageCursorRef.current;
		if (!cursor || !currentThread || isLoadingOlder) return;

		const visit = visitRef.current;
		setIsLoadingOlder(true);
		try {
			const page = await client.getMessages(currentThread.id, cursor);
			if (visitRef.current !== visit) return;

			setChatState(previous => {
				// The list may have started again from the latest page meanwhile
				if (previous.messageCursor !== cursor) return previous;
				const updated = mergeMessages(page.messages, previous.messages);
				const isStart = updated.length === previous.messages.length;
				return {
					...previous,
					messages: updated,
					messageCursor: isStart ? undefined : page.cursor,
				};
			});
		} catch (error) {
			if (visitRef.current !== visit) return;
			showError(`Older messages not loaded: ${getErrorText(error)}`);
		}

		setIsLoadingOlder(false);
	};

	const moveSelection = (step: number) => {
		const index = messages.findIndex(({id}) => id === selectedIdRef.current);
		const start = index === -1 ? messages.length : index;
		const next = Math.max(0, Math.min(messages.length - 1, start + step));
		const selectedMessageId = messages[next]?.id;
		selectedIdRef.current = selectedMessageId;
		setChatState(previous => ({...previous, selectedMessageId}));
		scrollViewRef.current?.scrollToChild(next);
		if (next === 0) void loadOlder();
	};

	const scrollPages = (pages: number) => {
		scrollViewRef.current?.scrollTo(
			offset =>
				offset +
				pages * Math.max(1, height - PAGE_CHROME_ROWS[layout] - voiceRows),
		);
	};

	const isComposing =
		currentView === 'chat' &&
		!hasOverlay &&
		!viewOnce &&
		!isReacting &&
		!chatState.isSelectionMode;

	// The keys that need a message Instagram knows
	const handleMessageAction = (input: string, message: Message) => {
		const canAnswer = !currentThread?.isRequest;
		switch (input) {
			case 'v': {
				// If not, it is chosen for a command such as :react
				if (canOpen(message) || canStillOpen(message)) {
					void media.openOrExplain(message);
				} else {
					leaveMessages(true);
				}

				break;
			}

			case 'd': {
				if (message.itemType === 'media') void handleSend(':download');
				break;
			}

			case 'r': {
				if (canAnswer) {
					setReplyTo(message);
					leaveMessages();
				} else {
					showError(acceptFirstMessage);
				}

				break;
			}

			case 'a': {
				if (canAnswer) setIsReacting(true);
				else showError(acceptFirstMessage);
				break;
			}

			case ':': {
				// A command about this message, such as :unsend
				leaveMessages(true);
				if (!drafts.has(message.threadId)) giveBack(message.threadId, ':');
				break;
			}

			default: {
				break;
			}
		}
	};

	const {isLocked, lock} = useEscapeLock();
	const handleMessagesKey = (input: string, key: Partial<Key> = {}) => {
		// Ctrl+D is not "d"
		if (key.ctrl) return;

		// Escape and a key pressed right after it come as one, as if with Alt
		const {escape = false, meta = false, return: isEnter = false} = key;
		const isEscape = escape || (meta && (isEnter || input !== ''));
		if (isEscape) lock();
		if (isEscape && settings.vimKeys) {
			closeThread();
			return;
		}

		if (isEscape || key.tab === true || input === 'i') {
			leaveMessages();
			return;
		}

		const step = getSelectionStep(input, key, messages.length);
		if (step !== undefined) {
			moveSelection(step);
			return;
		}

		const selected = messages.find(({id}) => id === selectedIdRef.current);
		if (selected && selected.delivery !== 'sending') {
			handleMessageAction(key.return ? 'v' : input, selected);
		}
	};

	const handleListKey = (input: string, key: Key) => {
		// Ctrl+S is not "s"
		if (key.ctrl) return;

		if (key.escape && !isCompact) {
			exit();
			return;
		}

		if (key.tab) {
			const step = key.shift ? FOLDERS.length - 1 : 1;
			const next = (FOLDERS.indexOf(folder) + step) % FOLDERS.length;
			switchFolder(FOLDERS[next]!);
			return;
		}

		switch (input) {
			case 'q': {
				exit();
				break;
			}

			case '/': {
				search.start('title');
				break;
			}

			case '@': {
				search.start('username');
				break;
			}

			case '1':
			case '2':
			case '3': {
				switchFolder(FOLDERS[Number(input) - 1]!);
				break;
			}

			case 'r': {
				if (!chatState.loading) void refreshByHand();
				break;
			}

			case 's': {
				handleOpenSettings();
				break;
			}

			default: {
				break;
			}
		}
	};

	// Without anyone listening, a pasted text would come as keys, and each letter
	// here does something: whoever has a text to write listens on its own
	usePaste(() => undefined);
	useEscapeSequences();

	useInput((input, key) => {
		// The composer clears its text first
		if (!isComposing && key.ctrl && input === 'c') {
			exit();
			return;
		}

		if (isLocked()) return;

		// The search row, the prompts and what covers the chat have their own keys
		if (hasOverlay || viewOnce !== undefined) return;
		if (search.mode !== undefined || isReacting) return;

		if (currentView === 'threads') {
			handleListKey(input, key);
		} else if (key.pageUp) {
			scrollPages(-1);
		} else if (key.pageDown) {
			scrollPages(1);
		} else if (chatState.isSelectionMode) {
			handleMessagesKey(input, key);
		}
	});

	const handleMessageClick = useCallback((index: number) => {
		const clicked = messagesRef.current[index];
		if (!clicked) return;
		setChatState(previous => ({
			...previous,
			isSelectionMode: true,
			selectedMessageId: clicked.id,
		}));
	}, []);

	const handleScroll = useCallback((position: ScrollPosition) => {
		scrollPositionRef.current = position;
		setIsAtEnd(position.isFollowing);
	}, []);

	const handleListPosition = useCallback((position: ThreadListPosition) => {
		listPositionsRef.current.set(folderRef.current, position);
		setListPosition(position);
	}, []);

	const handleSearchSubmit = (value: string) => {
		if (isSettingsQuery) {
			search.close();
			handleOpenSettings();
		} else if (value.trim().length === 0) {
			search.close();
		}
		// Otherwise the list opens the selected result, if there is one
	};

	const handleLoadMoreThreads = async (isAutomatic = false) => {
		if (!chatState.hasMoreThreads || chatState.loadingMoreThreads) return;

		setChatState(previous => ({...previous, loadingMoreThreads: true}));
		try {
			const askedAt = inbox.now();
			const load = async () => client.getThreads(true, folder);
			const page = isAutomatic
				? await client.runInBackground(load)
				: await load();
			inbox.addNextPage(folder, {...page, askedAt});
			showInbox();
			if (folderRef.current !== folder) return;
			setChatState(previous => ({...previous, loadingMoreThreads: false}));
		} catch (error) {
			// Don't retry on its own after a failure
			automaticPagesRef.current = MAX_AUTOMATIC_PAGES;
			setChatState(previous => ({...previous, loadingMoreThreads: false}));
			if (!isAutomatic) {
				showError(`Other chats not loaded: ${getErrorText(error)}`);
			}
		}
	};

	// Keep loading pages until the list fills the screen
	useEffect(() => {
		if (
			currentView !== 'threads' ||
			search.mode !== undefined ||
			chatState.loading ||
			chatState.loadingMoreThreads === true ||
			!chatState.hasMoreThreads ||
			chatState.threads.length * getThreadRows(isCompact) >=
				height - LIST_CHROME_ROWS[layout] ||
			automaticPagesRef.current >= MAX_AUTOMATIC_PAGES
		) {
			return;
		}

		automaticPagesRef.current++;
		void handleLoadMoreThreads(true);
	});

	const viewNumbers = useMemo(() => {
		viewNumbersRef.current = addViewNumbers(
			viewNumbersRef.current,
			messages,
			getChatSettings(),
		);
		return viewNumbersRef.current;
		// The settings can only change while they cover the chat
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [messages, isSettingsOpen]);

	const renderThreads = () => {
		if (search.mode) {
			const canChoose =
				search.results !== undefined && !search.isSearching && !isSettingsQuery;
			return (
				<>
					<ThreadList
						key={`${search.mode}:${search.results ? search.query : ''}`}
						isSearchMode
						isCompact={isCompact}
						isActive={canChoose}
						threads={search.results ?? chatState.threads}
						emptyMessage={`Nobody found for "${search.query.trim()}"`}
						onSelect={thread => {
							search.close();
							void openThread(thread);
						}}
					/>
					<SearchInput
						isCompact={isCompact}
						mode={search.mode}
						value={search.query}
						isSearching={search.isSearching}
						resultCount={search.results?.length}
						onCancel={search.close}
						onChange={search.change}
						onSubmit={handleSearchSubmit}
					/>
				</>
			);
		}

		if (chatState.loading && chatState.threads.length === 0) {
			return (
				<Box flexGrow={1} justifyContent="center" alignItems="center">
					<Text dimColor>Loading...</Text>
				</Box>
			);
		}

		return (
			<ThreadList
				key={folder}
				isCompact={isCompact}
				threads={chatState.threads}
				drafts={drafts}
				emptyMessage={
					isListLost
						? 'No connection: the chats will load on their own when it is back.'
						: chatState.error
							? 'The chats could not be loaded. Press r to try again.'
							: undefined
				}
				initialPosition={listPositionsRef.current.get(folder)}
				onPositionChange={handleListPosition}
				onScrollToBottom={() => {
					void handleLoadMoreThreads();
				}}
				onToggleUnread={thread => {
					void toggleUnread(thread);
				}}
				onSelect={thread => {
					const position = listPositionsRef.current.get(folder);
					listPositionsRef.current.set(folder, {
						index: position?.index ?? 0,
						offset: position?.offset ?? 0,
						threadId: thread.id,
					});
					void openThread(thread);
				}}
			/>
		);
	};

	const getPlaceholder = (thread: Thread) => {
		if (!isCompact && chatState.isSelectionMode) {
			return `Selection mode — j/k to navigate, ${settings.vimKeys ? 'i to write' : 'Esc to exit'}`;
		}

		if (thread.isRequest) return ':accept to reply';
		if (replyTo) return 'Reply';
		return isCompact ? 'Message' : undefined;
	};

	const renderComposer = (thread: Thread) => {
		if (viewOnce) {
			return (
				<ViewOncePrompt
					message={viewOnce.message}
					isOpening={viewOnce.isOpening}
					onCancel={media.cancelViewOnce}
					onConfirm={canShowVideos => {
						void media.confirmViewOnce(canShowVideos);
					}}
				/>
			);
		}

		if (isReacting && selectedMessage) {
			return (
				<ReactionPicker
					username={
						selectedMessage.isOutgoing ? 'yourself' : selectedMessage.username
					}
					onCancel={() => {
						setIsReacting(false);
					}}
					onPick={emoji => {
						void handleReact(emoji);
					}}
				/>
			);
		}

		return (
			<>
				{replyTo && (
					<Text color="magenta" wrap="truncate">
						↪ {replyTo.isOutgoing ? 'You' : replyTo.username}:{' '}
						{getMessagePreviewText(replyTo).replaceAll(/\s+/g, ' ')}
					</Text>
				)}
				{photo.draft && (
					<PhotoDraftView
						draft={photo.draft}
						isCompact={isCompact}
						hasPreview={settings.previews !== 'off'}
					/>
				)}
				<InputBox
					key={`${thread.id}:${composerVersion}`}
					initialValue={drafts.get(thread.id)}
					hasAttachment={photo.draft !== undefined}
					isCompact={isCompact}
					isDisabled={chatState.isSelectionMode}
					isAltEscape={settings.vimKeys}
					placeholder={getPlaceholder(thread)}
					onChange={handleDraftChange}
					onSend={text => {
						void handleSubmit(text);
					}}
					onPaste={photo.paste}
					onTab={photo.isAttached ? photo.changeView : enterMessages}
					onEscape={next => {
						if (photo.isAttached || photo.isPasting()) photo.remove();
						else if (replyTo) setReplyTo(undefined);
						else if (settings.vimKeys && messages.length > 0) {
							enterMessages();
							if (next) handleMessagesKey(next);
						} else closeThread();
					}}
				/>
			</>
		);
	};

	const Messages = isCompact ? CompactMessageList : MessageList;
	const renderChat = (thread: Thread) => (
		<>
			<FreeSpace onRowsChange={setMessageRows}>
				{rows =>
					messages.length > 0 ? (
						<ScrollView
							key={thread.id}
							ref={scrollViewRef}
							height={rows}
							width={width}
							initialScrollPosition={scrollPositionRef.current ?? 'end'}
							firstChildKey={messages[0]!.id}
							rowsAbove={voiceRows}
							mouseScrollLines={3}
							onChildClick={handleMessageClick}
							onPositionChange={handleScroll}
							onScrollToStart={() => {
								void loadOlder();
							}}
						>
							<Messages
								currentThread={thread}
								messages={messages}
								selectedMessageId={chatState.selectedMessageId ?? replyTo?.id}
								viewNumbers={viewNumbers}
							/>
						</ScrollView>
					) : (
						<Box flexGrow={1} justifyContent="center" alignItems="center">
							<Text dimColor>
								{chatStatus === 'failed' &&
									`This chat could not be loaded: ${chatProblem}\n`}
								{emptyChatTexts[chatStatus]}
							</Text>
						</Box>
					)
				}
			</FreeSpace>
			{renderComposer(thread)}
		</>
	);

	// What went wrong with the list has nothing to do with the open chat
	const getProblem = () => {
		if (currentView === 'threads') return chatState.error ?? liveProblem;
		// Something may have arrived all the same: then the text is not there
		const isPartial = messages.length > 0;
		if (isPartial && chatStatus === 'lost') return emptyChatTexts.lost;
		return isPartial && chatStatus === 'failed'
			? `This chat could not be loaded: ${chatProblem}`
			: liveProblem;
	};

	const problem = getProblem();
	const getStatusMessage = () => {
		if (notification) return notification;
		if (problem) return {text: problem, isError: true};
		if (isLoadingOlder && currentView === 'chat') {
			return {text: 'Loading older messages...', isError: false};
		}

		return chatState.loadingMoreThreads && currentView === 'threads'
			? {text: 'Loading more chats...', isError: false}
			: undefined;
	};

	const renderHeader = () => (
		<ChatHeader
			isCompact={isCompact}
			realtimeStatus={realtimeStatus}
			searchMode={search.mode}
			thread={currentView === 'chat' ? currentThread : undefined}
			notices={[...notices.values()]}
			hasNewBelow={
				Boolean(currentThread?.unread) && !isAtEnd && chatStatus === 'ready'
			}
			folder={folder}
			folders={FOLDERS.map(name => {
				const list = inbox.getList(name);
				return {
					folder: name,
					unread: list?.threads.filter(({unread}) => unread).length,
					hasMore: list?.hasMore,
				};
			})}
			total={chatState.threads.length}
			offset={listPosition?.offset ?? 0}
			rows={listPosition?.rows}
			isLoading={
				chatState.loading ||
				(currentView === 'chat' && chatStatus === 'loading')
			}
			error={problem}
		/>
	);

	const renderOverlay = () => {
		if (isSettingsOpen) {
			return (
				<SettingsView
					usage={client.getRequestUsage()}
					onClose={handleCloseSettings}
				/>
			);
		}

		if (!media.shown) return undefined;
		return 'post' in media.shown ? (
			<SinglePostView
				post={media.shown.post}
				protocol={imageProtocol}
				onClose={media.close}
			/>
		) : (
			<MediaViewer
				item={media.shown.item}
				protocol={imageProtocol}
				hasSound={settings.sound}
				onClose={media.close}
			/>
		);
	};

	const {hints, back} = getKeyHints({
		screen: search.mode ? 'search' : currentView,
		isCompact,
		hasVimKeys: settings.vimKeys && messages.length > 0,
		isSettingsQuery,
		isSelectedUnread: Boolean(
			chatState.threads.find(({id}) => id === listPosition?.threadId)?.unread,
		),
		isRequest: Boolean(currentThread?.isRequest),
		isReplying: replyTo !== undefined,
		hasPhoto: photo.isAttached,
		isReacting,
		isOpeningViewOnce: viewOnce !== undefined,
		isSelecting: chatState.isSelectionMode,
		canOpenSelected: canOpen(selectedMessage),
		voiceAction:
			selectedMessage?.itemType === 'voice'
				? selectedMessage.id === playingId
					? 'pause'
					: 'play'
				: undefined,
		canDownloadSelected: selectedMessage?.itemType === 'media',
	});
	const statusMessage = getStatusMessage();

	// The provider asks the terminal what it can show, with the screen empty
	// meanwhile: it stays there while other things cover the chat
	return (
		<InkPictureProvider>
			{renderOverlay() ?? (
				<VoiceContext.Provider value={voice}>
					<FullScreen>
						<Box flexDirection="column" height="100%" width="100%">
							{renderHeader()}
							<VoiceBar player={voice} isCompact={isCompact} />
							{currentView === 'chat' && currentThread
								? renderChat(currentThread)
								: renderThreads()}
							<KeyHelp
								hints={hints}
								back={back}
								message={statusMessage?.text}
								isError={statusMessage?.isError}
							/>
						</Box>
					</FullScreen>
				</VoiceContext.Provider>
			)}
		</InkPictureProvider>
	);
}
