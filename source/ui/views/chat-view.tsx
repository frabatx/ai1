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
	Message,
	ReactionEvent,
	RemovalEvent,
	SeenEvent,
} from '../../chat/types.js';
import MessageList from '../components/message-list.js';
import InputBox from '../components/input-box.js';
import ChatHeader, {
	type Notice as ChatNotice,
} from '../components/chat-header.js';
import KeyHelp from '../components/key-help.js';
import FreeSpace from '../components/free-space.js';
import ThreadList, {
	type ThreadListPosition,
} from '../components/thread-list.js';
import ScrollView, {
	type ScrollPosition,
	type ScrollViewRef,
} from '../components/scroll-view.js';
import {useConnector} from '../context/connector-context.js';
import {
	acceptFirstMessage,
	getRefusal,
	isChatCommand,
	parseAndDispatchChatCommand,
} from '../../chat/chat-commands.js';
import FullScreen from '../components/full-screen.js';
import {onePhotoMessage, prepareText} from '../../chat/preprocess.js';
import {describeSendProblem} from '../../chat/send-problem.js';
import {expandEmojis} from '../../utils/emoji.js';
import SearchInput from '../components/search-input.js';
import SinglePostView from '../components/single-post-view.js';
import MediaViewer from '../components/media-viewer.js';
import SettingsView from '../components/settings-view.js';
import ViewOncePrompt from '../components/view-once-prompt.js';
import ReactionPicker from '../components/reaction-picker.js';
import VoiceBar from '../components/voice-bar.js';
import PhotoDraftView from '../components/photo-draft.js';
import {useCatchUp} from '../hooks/use-catch-up.js';
import {useConnection} from '../hooks/use-connection.js';
import {useEscapeLock, useEscapeSequences} from '../hooks/use-escape.js';
import {getImageProtocol} from '../image-protocol.js';
import {useIncompleteNews} from '../hooks/use-incomplete-news.js';
import {useMediaOpener} from '../hooks/use-media-opener.js';
import {useNotice} from '../hooks/use-notice.js';
import {usePhotoDraft} from '../hooks/use-photo-draft.js';
import {
	VoiceContext,
	useVoicePlayback,
	useVoicePlayer,
} from '../hooks/use-voice-player.js';
import {useWindowFocus} from '../hooks/use-window-focus.js';
import {useChatSearch} from '../hooks/use-chat-search.js';
import {useRetry} from '../hooks/use-retry.js';
import {useSeenMarker} from '../hooks/use-seen-marker.js';
import {
	addOwnMessage,
	addReaction,
	makeOwnMessage,
	receiveMessage,
	replaceMessage,
	type OwnMessage,
} from '../../chat/chat-updates.js';
import {
	catchUpMessages,
	getMessagePreviewText,
	mergeMessages,
} from '../../chat/thread-utils.js';
import {readClipboard as readSystemClipboard} from '../../media/clipboard.js';
import {sendDesktopNotification} from '../../utils/desktop-notifier.js';
import {getErrorText, isConnectionProblem} from '../../utils/error-text.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {Inbox} from '../../chat/inbox.js';
import {getSettledIds} from '../../chat/read-state.js';
import {getKeyHints, getSelectionStep} from '../../utils/key-hints.js';
import type {startPlayback} from '../../media/video-player.js';
import {
	addViewNumbers,
	canDownload,
	canStillOpen,
	isViewable,
} from '../../chat/viewable.js';

// A folder opened again after this long is loaded from scratch
const FOLDER_CACHE_MS = 5 * 60_000;
// A chat that is not in the list makes it load again at most this often
const UNLISTED_INTERVAL_MS = 5 * 60_000;
// Pages loaded on their own to fill the screen, before waiting for the user
const MAX_AUTOMATIC_PAGES = 5;
// Header, help line and the row FullScreen leaves free
const LIST_CHROME_ROWS = 3;
// The same around a conversation, plus the composer and two rows to find the
// place again after moving by a page
const PAGE_CHROME_ROWS = 6;

const emptyChatTexts = {
	loading: 'Loading messages...',
	ready: 'No messages here yet.',
	failed: 'Press Esc and open it again.',
	lost: 'No connection: this chat will load on its own when it is back.',
};

/** Commands are not worth keeping, unless they carry a text for someone. */
const isDraft = (text: string) =>
	text.trim() !== '' && !/^:(?!:|reply\s)/.test(text);

type SendOptions = {
	/** The message it answers */
	readonly original?: Message;
	/** Whether its photo was already sent */
	readonly isAfterPhoto?: boolean;
};

type ChatViewProps = {
	readonly readClipboard?: typeof readSystemClipboard;
	readonly playVoice?: typeof startPlayback;
};

export default function ChatView({
	readClipboard = readSystemClipboard,
	playVoice,
}: ChatViewProps) {
	const {exit} = useApp();
	const connector = useConnector();
	const {folders} = connector;
	const {columns: width, rows: height} = useWindowSize();
	const isWindowFocused = useWindowFocus();
	const imageProtocol = getImageProtocol();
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
	// Read by what runs later, so that it finds the latest state
	const messagesRef = useRef(chatState.messages);
	messagesRef.current = chatState.messages;
	const messageCursorRef = useRef(chatState.messageCursor);
	messageCursorRef.current = chatState.messageCursor;
	const currentThreadRef = useRef(chatState.currentThread);
	currentThreadRef.current = chatState.currentThread;
	const selectedIdRef = useRef(chatState.selectedMessageId);
	selectedIdRef.current = chatState.selectedMessageId;

	// The list of chats
	const [folder, setFolder] = useState(folders[0]!.id);
	const folderRef = useRef(folder);
	folderRef.current = folder;
	const inboxRef = useRef<Inbox | undefined>(undefined);
	inboxRef.current ??= new Inbox(connector);
	const inbox = inboxRef.current;
	const listPositionsRef = useRef(new Map<string, ThreadListPosition>());
	const [listPosition, setListPosition] = useState<
		ThreadListPosition | undefined
	>(undefined);
	// The list could not be loaded because the network was down
	const [isListLost, setIsListLost] = useState(false);
	const automaticPagesRef = useRef(0);
	const isRefreshingRef = useRef(false);
	const unlistedThreadsRef = useRef(new Map<string, number>());
	const [notices, setNotices] = useState<ReadonlyMap<string, ChatNotice>>(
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

	const {notice, showMessage, showError} = useNotice();
	const {readState} = inbox;
	const [reconnections, setReconnections] = useState(0);
	const {
		status,
		problem: liveProblem,
		reconnect,
	} = useConnection({
		connector,
		onDropped() {
			readState.interrupt();
		},
		onBack() {
			readState.resume();
			setReconnections(count => count + 1);
		},
		onMessage: showMessage,
		onError: showError,
	});

	const {currentThread, messages} = chatState;
	const currentView = currentThread ? 'chat' : 'threads';
	const selectedMessage = messages.find(
		({id}) => id === chatState.selectedMessageId,
	);
	const voice = useVoicePlayer({
		connector,
		play: playVoice,
		messages,
		threadId: chatStatus === 'ready' ? currentThread?.id : undefined,
		onError: showError,
	});
	const hasVoiceBar = useVoicePlayback(Boolean, voice);
	const playingId = useVoicePlayback(
		playback => (playback?.isPlaying ? playback.message.id : undefined),
		voice,
	);
	const media = useMediaOpener({
		connector,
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

	const search = useChatSearch({connector, onError: showError});

	/** What is in front of the rest: the keys go only there */
	const getMode = () => {
		if (isSettingsOpen || media.shown) return 'overlay';
		if (!currentThread) return search.mode ? 'search' : 'list';
		if (viewOnce) return 'view-once';
		if (isReacting) return 'reaction';
		return chatState.isSelectionMode ? 'messages' : 'writing';
	};

	const mode = getMode();
	const isReading =
		isWindowFocused &&
		mode !== 'overlay' &&
		chatStatus === 'ready' &&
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
		connector,
		threadId: currentThread?.id,
		messages,
		readState,
		isReading,
		connection: status,
		onSeen: showInbox,
	});

	/** From the list, without opening the chat */
	const toggleUnread = async (shown: Thread) => {
		const {id, title, isRequest} = shown;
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
				await connector.markAsUnread(id);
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
		if (selected.personId) {
			thread = inbox.open(await connector.openPerson(selected.personId));
			if (!isCurrent()) return;

			const typed = drafts.get(selected.id);
			if (typed && !drafts.has(thread.id)) drafts.set(thread.id, typed);
			drafts.delete(selected.id);
			const found = thread;
			setChatState(previous => ({...previous, currentThread: found}));
		}

		const askedAt = inbox.now();
		const page = await connector.getMessages(thread.id, {
			limit: getChatSettings().messagesAtOnce,
		});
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
		setChatStatus('loading');
		setNotices(previous => {
			const others = new Map(previous);
			others.delete(selected.id);
			return others;
		});
		setChatState(previous => ({
			...previous,
			currentThread: selected.personId ? selected : inbox.open(selected),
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
		currentThread !== undefined && chatStatus === 'lost',
		async () => {
			const thread = currentThreadRef.current;
			if (thread) await connector.runInBackground(async () => loadChat(thread));
		},
		{
			startAgain: status,
			scope: String(visitRef.current),
			onGiveUp(error) {
				setChatStatus('failed');
				setChatProblem(getErrorText(error));
			},
		},
	);

	const closeThread = () => {
		visitRef.current++;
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

	// In the list "/" starts a search: "/settings" works there too
	const isSettingsQuery =
		search.mode === 'chats' && search.query.trim().toLowerCase() === 'settings';

	// Load the chats at the beginning and when the folder changes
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
				const page = await connector.getThreads(folder, {
					limit: getChatSettings().chatsAtOnce,
				});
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
	}, [connector, folder, inbox, showInbox]);

	// Loads the first page of the current folder again, on top of the list
	const refreshThreads = useCallback(async () => {
		if (isRefreshingRef.current) return;

		isRefreshingRef.current = true;
		const refreshed = folderRef.current;
		const askedAt = inbox.now();
		try {
			const page = await connector.getThreads(refreshed, {
				limit: getChatSettings().chatsAtOnce,
			});
			inbox.addFirstPage(refreshed, {...page, askedAt});
			showInbox();
			if (folderRef.current !== refreshed) return;
			setIsListLost(false);
			setChatState(previous => ({
				...previous,
				loading: false,
				error: undefined,
			}));
		} catch (error) {
			// What is missing arrives on its own when the network is back
			if (folderRef.current === refreshed && isConnectionProblem(error)) {
				setIsListLost(true);
			}

			throw error;
		} finally {
			isRefreshingRef.current = false;
		}
	}, [connector, inbox, showInbox]);

	useRetry(isListLost, async () => connector.runInBackground(refreshThreads), {
		startAgain: status,
		scope: folder,
		onGiveUp(error) {
			setIsListLost(false);
			setChatState(previous => ({
				...previous,
				error: getErrorText(error),
			}));
		},
	});
	// Looks for new messages in the open chat; returns whether there were any
	const refreshMessages = useCallback(async (): Promise<boolean> => {
		const thread = currentThreadRef.current;
		if (!thread || chatStatusRef.current !== 'ready') return false;

		const visit = visitRef.current;
		const askedAt = inbox.now();
		const before = getSettledIds(messagesRef.current);
		const page = await connector.getMessages(thread.id, {
			limit: getChatSettings().messagesAtOnce,
		});
		if (visitRef.current !== visit) return false;

		const {messages: latest, cursor} = page;
		const known = new Set(messagesRef.current.map(({id}) => id));
		const catchUp = (current: Message[]) =>
			catchUpMessages(current, latest, {before, isWhole: !cursor});
		const {hasGap} = catchUp(messagesRef.current);
		inbox.addPage(thread.id, page, askedAt);
		setChatState(previous => ({
			...previous,
			messages: catchUp(previous.messages).messages,
			messageCursor: hasGap ? cursor : previous.messageCursor,
		}));
		showInbox();
		return latest.some(({id}) => !known.has(id));
	}, [connector, inbox, showInbox]);

	const refreshByHand = async () => {
		showMessage('Refreshing...');
		try {
			await refreshThreads();
			await reconnect();
			showMessage('Up to date');
		} catch (error) {
			showError(getErrorText(error));
		}
	};

	const switchFolder = (nextFolder: string | undefined) => {
		if (!nextFolder || nextFolder === folderRef.current) return;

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

	// What arrives live: refs, so that nothing is lost between two chats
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
				inbox.expireOthers(folderRef.current);
				// On its own: if it fails, the list stays as it is
				connector.runInBackground(refreshThreads).catch(() => undefined);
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

			sendDesktopNotification({title, message: getMessagePreviewText(message)});
		};

		// A like: the chat is to read, but nobody wrote
		const handleActivity = (activity: Message) => {
			inbox.receive(activity);
			showInbox();
		};

		const handleSeen = ({threadId, messageId}: SeenEvent) => {
			const known = [
				...messagesRef.current,
				inbox.getThread(threadId)?.lastMessage,
			];
			const seen = known.find(message => message?.id === messageId);
			// Of something never shown here there is nothing to say
			if (!seen) return;
			inbox.setSeenByOthers(threadId, seen.timestamp);
			showInbox();
		};

		const changeMessages = (
			threadId: string,
			change: (messages: Message[]) => Message[],
		) => {
			setChatState(previous =>
				previous.currentThread?.id === threadId
					? {...previous, messages: change(previous.messages)}
					: previous,
			);
		};

		const handleReaction = (event: ReactionEvent) => {
			changeMessages(event.threadId, messages => addReaction(messages, event));
		};

		const handleChange = (message: Message) => {
			inbox.changeMessage(message);
			changeMessages(message.threadId, messages =>
				replaceMessage(messages, message),
			);
			showInbox();
		};

		const handleRemoval = ({threadId, messageIds}: RemovalEvent) => {
			inbox.removeMessages(threadId, messageIds);
			changeMessages(threadId, messages =>
				messages.filter(({id}) => !messageIds.includes(id)),
			);
			showInbox();
		};

		const handleThread = (thread: Thread) => {
			inbox.changeThread(thread);
			showInbox();
		};

		connector.on('message', handleMessage);
		connector.on('activity', handleActivity);
		connector.on('seen', handleSeen);
		connector.on('reaction', handleReaction);
		connector.on('change', handleChange);
		connector.on('removal', handleRemoval);
		connector.on('thread', handleThread);

		return () => {
			connector.off('message', handleMessage);
			connector.off('activity', handleActivity);
			connector.off('seen', handleSeen);
			connector.off('reaction', handleReaction);
			connector.off('change', handleChange);
			connector.off('removal', handleRemoval);
			connector.off('thread', handleThread);
		};
	}, [connector, inbox, refreshThreads, showInbox]);

	useIncompleteNews({
		connector,
		getOpenThreadId: () => currentThreadRef.current?.id,
		// What is loading now was asked for before
		isLoading: () =>
			isRefreshingRef.current ||
			(currentThreadRef.current !== undefined &&
				chatStatusRef.current === 'loading'),
		refreshMessages,
		async refreshThreads() {
			inbox.expireOthers(folderRef.current);
			await refreshThreads();
		},
	});

	useCatchUp({
		connector,
		status,
		reconnections,
		openThreadId: currentThread?.id,
		isBehind:
			chatStatus === 'ready' &&
			currentThread !== undefined &&
			readState.isBehind(currentThread.id),
		visit: visitRef.current,
		refreshMessages,
		refreshThreads,
	});

	// Close the live connection when leaving, not every time its status changes
	useEffect(
		() => () => {
			// Nothing more is asked for the open chat
			currentThreadRef.current = undefined;
			void connector.close();
		},
		[connector],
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
				{...own, username: connector.getUsername() ?? 'You'},
				messagesRef.current.at(-1)?.timestamp.getTime() ?? 0,
			);
			if (own.delivery === 'sent') inbox.addOwn(message);
			setChatState(previous => addOwnMessage(previous, message, replacedId));
			showInbox();
		},
		[connector, inbox, showInbox],
	);

	/** Another chat can be open by now, and its end would count as seen */
	const scrollToOwn = (threadId: string) => {
		if (currentThreadRef.current?.id !== threadId) return;
		scrollViewRef.current?.scrollToEnd();
	};

	const photo = usePhotoDraft({
		connector,
		thread: currentThread,
		messages,
		isReady: chatStatus === 'ready',
		readClipboard,
		async send(threadId, photoToSend, view) {
			const [id] = await connector.sendMedia(threadId, [photoToSend], view);
			// The service can tell of these in its own way, and perhaps late
			if (id && view !== 'keep') {
				showOwnMessage({id, threadId, view, delivery: 'sent'});
				scrollToOwn(threadId);
			}

			return id;
		},
		onMessage: showMessage,
		onError: showError,
	});

	// What is left to send of texts whose photo was sent, by chat: only words,
	// even if they look like the path of another photo
	const restsRef = useRef(new Map<string, string>());
	/** A text that was not sent goes back to where it was written */
	const giveBack = (threadId: string, text: string, isAfterPhoto = false) => {
		const typed = drafts.get(threadId);
		drafts.set(threadId, typed ? `${text} ${typed}` : text);
		if (isAfterPhoto) restsRef.current.set(threadId, text);
		setComposerVersion(version => version + 1);
	};

	const sendText = async (
		thread: Thread,
		text: string,
		{original, isAfterPhoto = false}: SendOptions = {},
	) => {
		const threadId = thread.id;
		let isPhotoSent = isAfterPhoto;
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
			const {photo: found, rest} = isAfterPhoto
				? {photo: undefined, rest: text}
				: await prepareText(text);
			if (found) {
				// It would stay in the chat, whatever was chosen for the other one
				if (photo.getDraft()) throw new Error(onePhotoMessage);
				await connector.sendMedia(threadId, [found], 'keep');
				// Trying again must not send the same photo twice
				isPhotoSent = true;
				unsent = rest;
			}

			const finalText = expandEmojis(rest);
			if (!finalText) {
				removeSending();
				showMessage('Sent');
				return;
			}

			const id = await connector.sendText(threadId, finalText, original);
			showOwnMessage(
				{id, threadId, text: finalText, replyTo: original, delivery: 'sent'},
				sendingId,
			);
		} catch (error) {
			removeSending();
			const text = unsent.startsWith(':') ? `:${unsent}` : unsent;
			giveBack(threadId, text, isPhotoSent);
			if (original && currentThreadRef.current?.id === threadId) {
				setReplyTo(original);
			}

			const what = isPhotoSent ? 'Only the photo was sent to' : 'Not sent to';
			showError(describeSendProblem(`${what} ${thread.title}`, error));
		}
	};

	const handleSend = async (text: string, isAfterPhoto = false) => {
		const thread = currentThread;
		if (!thread) return;

		const result = await parseAndDispatchChatCommand(text, {
			connector,
			// The selection can have moved since the last render
			chatState: {...chatState, selectedMessageId: selectedIdRef.current},
			isReady: chatStatusRef.current === 'ready',
			setChatState,
			viewNumbers,
			onOpenMessage: media.open,
			onOpenSettings: handleOpenSettings,
			onAccepted(accepted) {
				inbox.accept(accepted);
				showInbox();
				// The other folders load again when they are opened
				if (!folders.find(({id}) => id === folderRef.current)?.isRequests) {
					connector.runInBackground(refreshThreads).catch(() => undefined);
				}
			},
			async onReply(reply, original) {
				await sendText(thread, reply, {original});
			},
		});

		if (!result.isDone) {
			giveBack(thread.id, text, isAfterPhoto);
			showError(result.systemMessage ?? 'Not done');
		} else if (result.textToSend !== undefined) {
			setReplyTo(undefined);
			await sendText(thread, result.textToSend, {
				original: replyTo,
				isAfterPhoto,
			});
		} else if (result.systemMessage) {
			showMessage(result.systemMessage);
		}
	};

	/** The photo goes first and the text after it */
	const handleSubmit = async (text: string) => {
		if (isChatCommand(text)) {
			await handleSend(text);
			return;
		}

		const threadId = currentThread!.id;
		const isRest = restsRef.current.get(threadId) === text;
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
			try {
				const isWritten = text !== '' && !isRest;
				const found = isWritten ? await prepareText(text) : undefined;
				if (found?.photo) throw new Error(onePhotoMessage);
			} catch (error) {
				keep(getErrorText(error));
				return;
			}

			if (!(await photo.sendDraft(draft))) {
				keep();
				return;
			}
		}

		if (!text) return;
		restsRef.current.delete(threadId);
		await handleSend(text, draft !== undefined || isRest);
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
		setIsReacting(false);
		if (!currentThread || !selectedMessage) return;
		try {
			await connector.sendReaction(currentThread.id, selectedMessage.id, emoji);
			showMessage(`${emoji} sent`);
		} catch (error) {
			showError(getErrorText(error));
		}
	};

	const settings = getChatSettings();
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
			const page = await connector.getMessages(currentThread.id, {
				cursor,
				limit: getChatSettings().messagesAtOnce,
			});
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
				offset + pages * Math.max(1, height - PAGE_CHROME_ROWS - voiceRows),
		);
	};

	// The keys that need a message that has been sent
	const handleMessageAction = (input: string, message: Message) => {
		const refusal = currentThread && getRefusal(currentThread);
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
				if (canDownload(message)) void handleSend(':download');
				break;
			}

			case 'r': {
				if (refusal) {
					showError(refusal);
				} else {
					setReplyTo(message);
					leaveMessages();
				}

				break;
			}

			case 'a': {
				if (currentThread?.isRequest) showError(acceptFirstMessage);
				else setIsReacting(true);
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

		if (key.tab) {
			const step = key.shift ? folders.length - 1 : 1;
			const index = folders.findIndex(({id}) => id === folder);
			switchFolder(folders[(index + step) % folders.length]?.id);
			return;
		}

		if (/^[1-9]$/.test(input)) {
			switchFolder(folders[Number(input) - 1]?.id);
			return;
		}

		switch (input) {
			case 'q': {
				exit();
				break;
			}

			case '/': {
				search.start('chats');
				break;
			}

			case '@': {
				search.start('people');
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
		if (mode !== 'writing' && key.ctrl && input === 'c') {
			exit();
			return;
		}

		if (isLocked()) return;

		// The other modes have their own keys
		if (mode === 'list') {
			handleListKey(input, key);
		} else if (mode === 'messages' || mode === 'writing') {
			if (key.pageUp) scrollPages(-1);
			else if (key.pageDown) scrollPages(1);
			else if (mode === 'messages') handleMessagesKey(input, key);
		}
	});

	const handleMessageClick = useCallback((index: number) => {
		const clicked = messagesRef.current[index];
		if (!clicked) return;
		// A key can come before the next render: it is about this one
		selectedIdRef.current = clicked.id;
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
			const load = async () =>
				connector.getThreads(folder, {
					isNextPage: true,
					limit: getChatSettings().chatsAtOnce,
				});
			const page = isAutomatic
				? await connector.runInBackground(load)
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
			currentThread !== undefined ||
			search.mode !== undefined ||
			chatState.loading ||
			chatState.loadingMoreThreads === true ||
			!chatState.hasMoreThreads ||
			chatState.threads.length >= height - LIST_CHROME_ROWS ||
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
						isActive={canChoose}
						threads={search.results ?? chatState.threads}
						emptyMessage={`Nobody found for "${search.query.trim()}"`}
						onSelect={thread => {
							search.close();
							void openThread(thread);
						}}
					/>
					<SearchInput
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
		if (thread.isRequest) return ':accept to reply';
		if (thread.isReadOnly) return 'You can only read here';
		if (replyTo) return 'Reply';
		return 'Message';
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
						views={connector.getMediaViews(thread.id, 'photo')}
						hasPreview={settings.previews !== 'off'}
					/>
				)}
				<InputBox
					key={`${thread.id}:${composerVersion}`}
					initialValue={drafts.get(thread.id)}
					hasAttachment={photo.draft !== undefined}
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
							initialPosition={scrollPositionRef.current}
							firstChildKey={messages[0]!.id}
							rowsAbove={voiceRows}
							mouseScrollLines={3}
							onChildClick={handleMessageClick}
							onPositionChange={handleScroll}
							onScrollToStart={() => {
								void loadOlder();
							}}
						>
							<MessageList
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
		if (!currentThread) return chatState.error ?? liveProblem;
		// Something may have arrived all the same: then the text is not there
		const isPartial = messages.length > 0;
		if (isPartial && chatStatus === 'lost') return emptyChatTexts.lost;
		return isPartial && chatStatus === 'failed'
			? `This chat could not be loaded: ${chatProblem}`
			: liveProblem;
	};

	const problem = getProblem();
	const getStatusMessage = () => {
		if (notice) return notice;
		if (problem) return {text: problem, isError: true};
		if (isLoadingOlder && currentThread) {
			return {text: 'Loading older messages...', isError: false};
		}

		return chatState.loadingMoreThreads && !currentThread
			? {text: 'Loading more chats...', isError: false}
			: undefined;
	};

	const renderHeader = () => (
		<ChatHeader
			status={status}
			searchMode={search.mode}
			thread={currentThread}
			notices={[...notices.values()]}
			hasNewBelow={
				Boolean(currentThread?.unread) && !isAtEnd && chatStatus === 'ready'
			}
			folder={folder}
			folders={folders.map(({id, label}) => {
				const list = inbox.getList(id);
				return {
					id,
					label,
					unread: list?.threads.filter(({unread}) => unread).length,
					hasMore: list?.hasMore,
				};
			})}
			total={chatState.threads.length}
			offset={listPosition?.offset ?? 0}
			rows={listPosition?.rows}
		/>
	);

	const renderOverlay = () => {
		if (isSettingsOpen) {
			return <SettingsView onClose={handleCloseSettings} />;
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
		canDownloadSelected:
			selectedMessage !== undefined && canDownload(selectedMessage),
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
							<VoiceBar player={voice} />
							{currentThread ? renderChat(currentThread) : renderThreads()}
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
