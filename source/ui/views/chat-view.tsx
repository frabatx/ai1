import React, {
	useCallback,
	useEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
} from 'react';
import {
	Box,
	Text,
	useInput,
	usePaste,
	useApp,
	useWindowSize,
	type Key,
} from 'ink';
import type {VideoCall} from '../../chat/video-call.js';
import CallView from '../components/call-view.js';
import type {Message, Thread} from '../../chat/types.js';
import AttachmentsView from '../components/attachments-view.js';
import MessageList from '../components/message-list.js';
import InputBox from '../components/input-box.js';
import ChatHeader, {type PlaceSummary} from '../components/chat-header.js';
import KeyHelp from '../components/key-help.js';
import FreeSpace from '../components/free-space.js';
import Loader from '../components/loader.js';
import ThreadList from '../components/thread-list.js';
import ScrollView, {
	type ScrollPosition,
	type ScrollViewRef,
} from '../components/scroll-view.js';
import {useHub} from '../context/hub-context.js';
import {
	acceptFirstMessage,
	getRefusal,
	isChatCommand,
	parseAndDispatchChatCommand,
} from '../../chat/chat-commands.js';
import {Drafts, type Draft} from '../../chat/drafts.js';
import {sliceMentions} from '../../chat/mentions.js';
import FullScreen from '../components/full-screen.js';
import StartScreen from '../components/start-screen.js';
import SearchInput from '../components/search-input.js';
import SinglePostView from '../components/single-post-view.js';
import MediaViewer from '../components/media-viewer.js';
import HelpView from '../components/help-view.js';
import SettingsView from '../components/settings-view.js';
import ViewOncePrompt from '../components/view-once-prompt.js';
import ReactionPicker from '../components/reaction-picker.js';
import VoiceBar from '../components/voice-bar.js';
import {useAttachments} from '../hooks/use-attachments.js';
import {useCatchUp} from '../hooks/use-catch-up.js';
import {useConnections} from '../hooks/use-connections.js';
import {useEscapeLock, useEscapeSequences} from '../hooks/use-escape.js';
import {getImageProtocol} from '../image-protocol.js';
import {useHistoryChecks} from '../hooks/use-history-checks.js';
import {useIncompleteNews} from '../hooks/use-incomplete-news.js';
import {useLiveEvents} from '../hooks/use-live-events.js';
import {useMediaOpener} from '../hooks/use-media-opener.js';
import {useNotice} from '../hooks/use-notice.js';
import {useOpenChat} from '../hooks/use-open-chat.js';
import {useOutbox} from '../hooks/use-outbox.js';
import {useThreadList} from '../hooks/use-thread-list.js';
import {
	VoiceContext,
	useVoicePlayback,
	useVoicePlayer,
} from '../hooks/use-voice-player.js';
import {useComposerTyping, useTyping} from '../hooks/use-typing.js';
import {useVisualSelection} from '../hooks/use-visual-selection.js';
import {useWindowFocus} from '../hooks/use-window-focus.js';
import {useChatSearch} from '../hooks/use-chat-search.js';
import {useSeenMarker} from '../hooks/use-seen-marker.js';
import {replaceMessage} from '../../chat/chat-updates.js';
import {History} from '../../chat/history.js';
import {Inbox} from '../../chat/inbox.js';
import {getNextPlace, type Place} from '../../chat/tabs.js';
import {getCopyText} from '../../chat/selection.js';
import {getMessagePreviewText} from '../../chat/thread-utils.js';
import {
	readClipboard as readSystemClipboard,
	writeClipboard as writeSystemClipboard,
} from '../../media/clipboard.js';
import {describeMedia} from '../../media/to-send.js';
import {sendDesktopNotification} from '../../utils/desktop-notifier.js';
import {appColors} from '../../utils/colors.js';
import {getErrorText} from '../../utils/error-text.js';
import {
	formatChatText,
	formatMessageText,
	getChatSettings,
} from '../../utils/chat-settings.js';
import {getKeyHints, getSelectionStep} from '../../utils/key-hints.js';
import type {startPlayback} from '../../media/video-player.js';
import {
	addViewNumbers,
	canDownload,
	canStillOpen,
	isViewable,
} from '../../chat/viewable.js';

// Header, help line and the row FullScreen leaves free
const LIST_CHROME_ROWS = 3;
// The same around a conversation, plus the composer and two rows to find the
// place again after moving by a page
const PAGE_CHROME_ROWS = 6;
/** For how long the same key again means yes */
const QUIT_AGAIN_MS = 5000;

const emptyChatTexts = {
	loading: 'Loading messages...',
	ready: 'No messages here yet.',
	failed: 'Press Esc and open it again.',
	lost: 'No connection: this chat will load on its own when it is back.',
};

const describeReturned = (count: number) =>
	`${count} message${count === 1 ? '' : 's'} waiting · Enter on an empty line brings ${count === 1 ? 'it' : 'the first'} back`;

// The author may be a participant in a group we have not listed yet.
const getNoticeTitle = (thread: Message['threadInfo']) => {
	if (!thread?.title) return thread?.isGroup ? 'Group' : 'New chat';
	if (!thread.isGroup || thread.title === 'Group') return thread.title;
	return `Group · ${thread.title}`;
};

type ChatViewProps = {
	readonly readClipboard?: typeof readSystemClipboard;
	readonly writeClipboard?: typeof writeSystemClipboard;
	readonly playVoice?: typeof startPlayback;
};

export default function ChatView({
	readClipboard = readSystemClipboard,
	writeClipboard = writeSystemClipboard,
	playVoice,
}: ChatViewProps) {
	const {exit} = useApp();
	const hub = useHub();
	const getTyping = useTyping(hub);
	const {columns: width, rows: height} = useWindowSize();
	const isWindowFocused = useWindowFocus();
	const imageProtocol = getImageProtocol();
	const scrollViewRef = useRef<ScrollViewRef | undefined>(undefined);

	// The chats and their messages are kept outside of React, up to date with
	// whatever arrives: to call after each change, for the screen to show it
	const [, showChanges] = useReducer((version: number) => version + 1, 0);
	const inbox = useMemo(() => new Inbox(hub), [hub]);
	const history = useMemo(() => new History(hub, inbox), [hub, inbox]);
	const {readState} = inbox;

	const markingRef = useRef(new Set<string>());

	// The open chat
	const scrollPositionRef = useRef<ScrollPosition | undefined>(undefined);
	const [isAtEnd, setIsAtEnd] = useState(false);
	/** For the messages: none in a window that is too low */
	const [messageRows, setMessageRows] = useState(0);
	const viewNumbersRef = useRef<ReadonlyMap<string, number>>(new Map());
	// An id and not a position: messages can be added on both sides
	const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
	const selectedIdRef = useRef(selectedId);
	const [isSelecting, setIsSelecting] = useState(false);

	const drafts = useMemo(() => new Drafts(), []);
	const [menu, setMenu] = useState<'mention' | 'emoji'>();
	const [isReacting, setIsReacting] = useState(false);

	const [call, setCall] = useState<{
		title: string;
		service: string;
		plan: VideoCall;
	}>();
	const incoming = hub.getIncomingCall();
	useEffect(() => {
		hub.on('incoming', showChanges);
		showChanges();
		return () => {
			hub.off('incoming', showChanges);
		};
	}, [hub]);
	const [isHelpOpen, setIsHelpOpen] = useState(false);
	const [isSettingsOpen, setIsSettingsOpen] = useState(false);

	const {notice, showMessage, showError} = useNotice();
	const {connections, reconnect} = useConnections({
		hub,
		onDropped(serviceId) {
			readState.interrupt(serviceId);
		},
		onBack(serviceId) {
			readState.resume(serviceId);
		},
		onMessage: showMessage,
		onError: showError,
	});

	const getConnection = (threadId: string) => {
		const service = hub.getService(threadId);
		return connections.find(connection => connection.service === service);
	};

	useEffect(() => {
		for (const {service, problem} of hub.closed) {
			showError(hub.sign(service, problem));
		}
	}, [hub, showError]);

	const chat = useOpenChat({
		hub,
		inbox,
		history,
		getConnection: threadId => getConnection(threadId)?.status ?? '',
		onChange: showChanges,
		onFound(person, thread) {
			drafts.move(person.id, thread.id);
		},
		onError: showError,
	});
	const {thread: currentThread, status: chatStatus} = chat;
	const {replyTo: originalReply} = drafts.get(currentThread?.id ?? '');
	const changeReply = (threadId: string, original: Message | undefined) => {
		drafts.answer(threadId, original);
		showChanges();
	};

	const messages = history.getShown(currentThread?.id);
	const replyTo =
		originalReply &&
		(messages.find(({id}) => id === originalReply.id) ?? originalReply);
	const selectedMessage = messages.find(({id}) => id === selectedId);
	const openService = currentThread && hub.getService(currentThread.id);
	const openConnection = currentThread && getConnection(currentThread.id);

	const search = useChatSearch({hub, onError: showError});
	const list = useThreadList({
		hub,
		inbox,
		connection: connections.map(({status}) => status).join(' '),
		isShown: currentThread === undefined && search.mode === undefined,
		rows: height - LIST_CHROME_ROWS,
		onChange: showChanges,
		onError: showError,
	});
	/** If it fails, the list stays as it is */
	const refreshOnItsOwn = (threadId: string) => {
		const {id} = hub.getService(threadId);
		hub
			.runInBackground(async () => list.refreshService(id))
			.catch(() => undefined);
	};

	const voice = useVoicePlayer({
		hub,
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
		hub,
		isRequest: Boolean(currentThread?.isRequest),
		// Opening something and leaving the chat is changing one's mind
		getVisit: chat.getVisit,
		getCurrent: ({threadId, id}) => history.getMessage(threadId, id),
		onVoice: voice.toggle,
		onUpdated(updated) {
			history.edit(updated.threadId, messages =>
				replaceMessage(messages, updated),
			);
			showChanges();
		},
		onError: showError,
	});
	const {viewOnce} = media;
	const isVideoShown =
		media.shown && 'item' in media.shown && media.shown.item.kind === 'video';
	useEffect(() => {
		if (isVideoShown) voice.pause();
	}, [isVideoShown, voice]);

	/** What is in front of the rest: the keys go only there */
	const getMode = () => {
		if (call !== undefined || isHelpOpen || isSettingsOpen || media.shown)
			return 'overlay';
		if (list.isStarting) return 'starting';
		if (!currentThread) return search.mode ? 'search' : 'list';
		if (viewOnce) return 'view-once';
		if (isReacting && selectedMessage) return 'reaction';
		return isSelecting ? 'messages' : 'writing';
	};

	const mode = getMode();
	const typing = useComposerTyping(
		hub,
		chatStatus === 'ready' && !currentThread?.isRequest
			? currentThread?.id
			: undefined,
		openConnection,
		isWindowFocused && mode === 'writing' && !currentThread?.isReadOnly,
	);
	// It must not come back for the next message that is selected
	const isReactingToNothing = isReacting && !selectedMessage;
	useEffect(() => {
		if (isReactingToNothing) setIsReacting(false);
	}, [isReactingToNothing]);

	const isReading =
		isWindowFocused &&
		mode !== 'overlay' &&
		chatStatus === 'ready' &&
		messageRows > 0 &&
		(isAtEnd || messages.length === 0) &&
		currentThread !== undefined &&
		!currentThread.isRequest &&
		!chat.isChecking &&
		!history.isIncomplete(currentThread.id);
	const isReadingRef = useRef(isReading);
	isReadingRef.current = isReading;

	const finishReadingOnReply = useSeenMarker({
		hub,
		threadId: currentThread?.id,
		messages,
		readState,
		isReading,
		connection: openConnection?.status ?? '',
		onSeen: showChanges,
	});

	useLiveEvents({
		hub,
		inbox,
		history,
		onChange: showChanges,
		onNews(message) {
			const {threadId} = message;
			const thread = inbox.getThread(threadId) ?? message.threadInfo;
			const isOpen = chat.getId() === threadId;
			if (thread?.muted === true || (isOpen && isReadingRef.current)) return;

			const title = getNoticeTitle(thread);
			const {name} = hub.getService(threadId);
			if (!isOpen) readState.announce(message);

			sendDesktopNotification({
				title: hub.hasMany ? `${title} (${name})` : title,
				message: getMessagePreviewText(message),
			});
		},
		onUnlisted(threadId) {
			refreshOnItsOwn(threadId);
		},
	});

	useIncompleteNews({
		hub,
		getOpenThreadId: chat.getId,
		isBehind: () => history.isBehind(chat.getId() ?? ''),
		// What is loading now was asked for before
		isLoading: () =>
			list.isRefreshing() ||
			chat.isRefreshing() ||
			(chat.getId() !== undefined && chat.getStatus() === 'loading'),
		refreshMessages: chat.refresh,
		async refreshThreads(threadIds) {
			const ids = new Set(threadIds.map(id => hub.getService(id).id));
			await Promise.all([...ids].map(async id => list.refreshService(id)));
		},
	});

	useHistoryChecks(hub, history, showChanges);
	useCatchUp({
		hub,
		connections,
		openThreadId: currentThread?.id,
		openConnection,
		isBehind:
			chatStatus === 'ready' &&
			currentThread !== undefined &&
			history.isBehind(currentThread.id),
		getAskedTime: () => history.getAskedTime(currentThread?.id ?? ''),
		visit: chat.visit,
		refreshMessages: chat.refresh,
		refreshThreads: list.refreshService,
	});

	// Close the live connection when leaving, not every time its status changes
	useEffect(
		() => () => {
			void hub.close();
		},
		[hub],
	);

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
				await hub.markAsUnread(id);
				readState.markUnread(id);
				showMessage(`Marked as unread: ${title}`);
			}

			showChanges();
		} catch (error) {
			showError(`Not marked: ${getErrorText(error)}`);
		} finally {
			markingRef.current.delete(id);
		}
	};

	const select = (messageId: string | undefined) => {
		// Another key can come before the next render
		selectedIdRef.current = messageId;
		setSelectedId(messageId);
	};

	const settings = getChatSettings();
	const visual = useVisualSelection({
		messages,
		reels: settings.reels,
		select,
		scroll: scrollViewRef,
		loadOlder() {
			void chat.loadOlder();
		},
		writeClipboard,
		showMessage,
		showError,
		getVisit: chat.getVisit,
	});

	/** What belongs to a chat and is not kept for the next time */
	const forgetPlace = () => {
		visual.cancel();
		scrollPositionRef.current = undefined;
		viewNumbersRef.current = new Map();
		setIsAtEnd(false);
		const left = chat.getId();
		if (left) drafts.leave(left);
		setIsReacting(false);
		setIsSelecting(false);
		select(undefined);
	};

	const openThread = async (selected: Thread) => {
		forgetPlace();
		await chat.open(selected);
	};

	const closeThread = () => {
		media.cancelViewOnce();
		forgetPlace();
		chat.close();
	};

	const refreshByHand = async () => {
		showMessage('Refreshing...');
		const {folders} = list.getPlace();
		const problems = [
			await reconnect(folders.map(({service}) => service)),
			await list.refresh(),
		];
		const problem = problems.find(text => text !== undefined);
		if (problem) showError(problem);
		else if (
			folders.some(({service}) => hub.getStatus(service.id) !== 'connected')
		)
			showMessage('List refreshed. Waiting for the connection.');
		else showMessage('Up to date');
	};

	const handleOpenSettings = useCallback(() => {
		setIsSettingsOpen(true);
	}, []);
	const handleCloseSettings = useCallback(() => {
		setIsSettingsOpen(false);
	}, []);

	const attachments = useAttachments({
		hub,
		drafts,
		thread: currentThread,
		readClipboard,
		onChange: showChanges,
		onMessage: showMessage,
		onError: showError,
	});

	const retriedVisitRef = useRef<number | undefined>(undefined);
	const outbox = useOutbox({
		hub,
		inbox,
		history,
		messages,
		onChange: showChanges,
		onShown(threadId) {
			// Another chat can be open by now, and its end would count as seen
			if (chat.getId() === threadId) scrollViewRef.current?.scrollToEnd();
		},
		onConfirmed(threadId) {
			if (!openService?.readOnReply || currentThread?.id !== threadId) return;
			if (history.isChecking(threadId)) return;
			if (history.isIncomplete(threadId)) {
				// Resume the pending check once per visit. Only the normal reader
				// can mark what the phone returns, after it appears on screen.
				if (
					chat.getVisit() === chat.visit &&
					!chat.isRefreshing() &&
					retriedVisitRef.current !== chat.visit
				) {
					retriedVisitRef.current = chat.visit;
					void hub
						.runInBackground(async () => {
							if (
								chat.getVisit() === chat.visit &&
								history.isIncomplete(threadId)
							)
								await chat.refresh();
						})
						.catch(() => undefined);
				}

				return;
			}

			if (!history.isBehind(threadId)) finishReadingOnReply();
		},
		onReturned(threadId, rest) {
			const isBusy = chat.getId() === threadId && attachments.isPreparing();
			drafts.giveBack(threadId, rest, isBusy);
			showChanges();
		},
		onMessage: showMessage,
		onError: showError,
	});

	const quitAskedAtRef = useRef(0);
	const quit = () => {
		const isSure = Date.now() - quitAskedAtRef.current < QUIT_AGAIN_MS;
		if (isSure || !outbox.isSending()) {
			exit();
			return;
		}

		quitAskedAtRef.current = Date.now();
		showError('Still sending: press it again to quit without the rest');
	};

	/** Runs a command, or says what is not one as it has to be sent. */
	const dispatch = async (
		thread: Thread,
		typed: string,
		original: Draft = drafts.get(thread.id),
	) =>
		parseAndDispatchChatCommand(typed, {
			hub,
			thread,
			messages: history.getShown(thread.id),
			// The selection can have moved since the last render
			selectedMessageId: selectedIdRef.current,
			isReady: chat.getStatus() === 'ready',
			viewNumbers,
			clearSelection() {
				select(undefined);
			},
			onVideoCall(plan) {
				voice.pause();
				setCall({
					title: thread.title,
					service: hub.getService(thread.id).name,
					plan,
				});
			},
			onOpenMessage: media.open,
			onOpenHelp() {
				setIsHelpOpen(true);
			},
			onOpenSettings: handleOpenSettings,
			async onCheck() {
				if (chat.isRefreshing()) return 'Already checking recent messages';
				const visit = chat.getVisit();
				const added = await chat.refresh(true);
				if (visit !== chat.getVisit()) return undefined;
				if (history.isIncomplete(thread.id))
					return 'Check incomplete. Try :check again.';
				if (history.getShown(thread.id).length === 0)
					return 'No recent messages to check';
				return added ? 'More messages loaded' : 'Recent messages reloaded';
			},
			onAccepted(accepted) {
				inbox.accept(accepted);
				showChanges();
				// The other folders load again when they are opened
				const {folders} = list.getPlace();
				if (!folders.some(({isRequests}) => isRequests)) {
					refreshOnItsOwn(accepted.id);
				}
			},
			onUnsent(message) {
				history.edit(thread.id, messages =>
					messages.filter(({id}) => id !== message.id),
				);
				showChanges();
			},
			async onReply(text, replyTo) {
				// What is attached goes with it
				const attached = drafts.get(thread.id).attachments;
				drafts.attach(thread.id, undefined);
				await outbox.send({
					thread,
					text,
					mentions: sliceMentions(original, text),
					replyTo,
					attachments: attached,
				});
			},
			async onUpload(readMore) {
				await outbox.send({thread, text: '', readMore});
			},
		});

	/** @param typed - It is no longer where it was written */
	const handleSubmit = async (typed: string) => {
		const thread = currentThread;
		if (!thread) return;

		const isCommand = isChatCommand(typed);
		// What is still being prepared would not leave with the rest
		if (attachments.isPreparing() && (!isCommand || /^:reply\s/.test(typed))) {
			drafts.renew(thread.id);
			showError('Wait: something is still being prepared');
			return;
		}

		// From now on something else can be written
		const original = drafts.get(thread.id);
		const draft = isCommand ? undefined : drafts.take(thread.id);
		if (isCommand) drafts.takeText(thread.id);
		const {isDone, systemMessage, textToSend} = await dispatch(
			thread,
			typed,
			original,
		);
		if (!isDone) {
			if (draft) drafts.giveBack(thread.id, draft);
			else
				drafts.giveBackText(thread.id, typed, sliceMentions(original, typed));
			showError(systemMessage ?? 'Not done');
		} else if (draft && textToSend !== undefined) {
			showChanges();
			await outbox.send({
				...draft,
				replyTo: draft.replyTo?.id === replyTo?.id ? replyTo : draft.replyTo,
				thread,
				text: textToSend,
				mentions: sliceMentions(draft, textToSend),
			});
		} else if (systemMessage) {
			showMessage(systemMessage);
		}
	};

	const handleEmptySend = () => {
		if (!currentThread || attachments.isPreparing()) return;
		const {id} = currentThread;
		if (drafts.countReturned(id) === 0) return;
		// An answer without a text is only an idea
		drafts.answer(id, undefined);
		if (drafts.bringBack(id)) showChanges();
	};

	const downloadSelected = async (thread: Thread) => {
		const {isDone, systemMessage} = await dispatch(thread, ':download');
		if (!systemMessage) return;
		if (isDone) showMessage(systemMessage);
		else showError(systemMessage);
	};

	const handleReact = async (emoji: string) => {
		setIsReacting(false);
		if (!currentThread || !selectedMessage) return;
		try {
			await hub.sendReaction(currentThread.id, selectedMessage.id, emoji);
			showMessage(`${formatChatText(emoji)} sent`);
		} catch (error) {
			showError(getErrorText(error));
		}
	};

	const voiceRows = hasVoiceBar ? 1 : 0;
	const canOpen = (message?: Message) =>
		message !== undefined && isViewable(message, settings);

	const enterMessages = () => {
		const index = scrollViewRef.current?.getLastVisibleChild() ?? -1;
		const selected = messages[index] ?? messages.at(-1);
		if (!selected) return;
		select(selected.id);
		setIsSelecting(true);
	};

	const leaveMessages = (isSelectionKept = false) => {
		setIsSelecting(false);
		if (!isSelectionKept) select(undefined);
	};

	const moveSelection = (step: number) => {
		const index = messages.findIndex(({id}) => id === selectedIdRef.current);
		const start = index === -1 ? messages.length : index;
		const next = Math.max(0, Math.min(messages.length - 1, start + step));
		select(messages[next]?.id);
		scrollViewRef.current?.scrollToChild(next);
		if (next === 0) void chat.loadOlder();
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
			case 'd': {
				if (currentThread && canDownload(message)) {
					void downloadSelected(currentThread);
				}

				break;
			}

			case 'r': {
				if (refusal) {
					showError(refusal);
				} else {
					changeReply(message.threadId, message);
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
				if (!drafts.get(message.threadId).text) {
					drafts.giveBackText(message.threadId, ':');
					showChanges();
				}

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
		const selected = messages.find(({id}) => id === selectedIdRef.current);
		if (input === 'h' && !isEscape) {
			setIsHelpOpen(true);
			return;
		}

		if (visual.handleKey(input, key, isEscape, selected)) return;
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

		if (!selected || selected.delivery === 'sending') return;
		if (!isEnter) handleMessageAction(input, selected);
		else if (canOpen(selected) || canStillOpen(selected)) {
			void media.openOrExplain(selected);
		} else {
			// Keep it chosen for a command such as :react.
			leaveMessages(true);
		}
	};

	const handleListKey = (input: string, key: Key) => {
		// Ctrl+S is not "s"
		if (key.ctrl) return;

		if (key.tab) {
			const step = key.shift ? -1 : 1;
			list.switchPlace(getNextPlace(list.tabs, list.place, step));
			return;
		}

		if (/^[1-9]$/.test(input)) {
			list.switchPlace(list.tabs[Number(input) - 1]?.places[0]);
			return;
		}

		switch (input) {
			case 'q': {
				quit();
				break;
			}

			case '/': {
				search.start('chats', list.place.service);
				break;
			}

			case '@': {
				search.start('people', list.place.service);
				break;
			}

			case 'r': {
				if (!list.isLoading) void refreshByHand();
				break;
			}

			case 'h': {
				if (!key.meta) setIsHelpOpen(true);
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
			quit();
			return;
		}

		if (
			incoming?.plan.available &&
			mode !== 'overlay' &&
			key.ctrl &&
			input === 'y'
		) {
			voice.pause();
			setCall(incoming);
			return;
		}

		if (isLocked()) return;

		// The other modes have their own keys
		switch (mode) {
			case 'starting': {
				if (input === 'q') exit();
				break;
			}

			case 'list': {
				handleListKey(input, key);
				break;
			}

			case 'messages':
			case 'writing': {
				if (key.pageUp) scrollPages(-1);
				else if (key.pageDown) scrollPages(1);
				else if (mode === 'messages') handleMessagesKey(input, key);
				break;
			}

			default: {
				break;
			}
		}
	});

	const handleMessageClick = (index: number) => {
		if (visual.range) return;
		const clicked = messages[index];
		if (!clicked) return;
		select(clicked.id);
		setIsSelecting(true);
	};

	const handleScroll = useCallback((position: ScrollPosition) => {
		scrollPositionRef.current = position;
		setIsAtEnd(position.isFollowing);
	}, []);

	// In the list "/" starts a search: "/settings" works there too
	const isSettingsQuery =
		search.mode === 'chats' && search.query.trim().toLowerCase() === 'settings';

	const handleSearchSubmit = (value: string) => {
		if (isSettingsQuery) {
			search.close();
			handleOpenSettings();
		} else if (value.trim().length === 0) {
			search.close();
		}
		// Otherwise the list opens the selected result, if there is one
	};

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

	// Where they are all of the same service, the top of the screen says it
	const getListService =
		hub.hasMany && !list.place.service
			? (threadId: string) => hub.getService(threadId)
			: undefined;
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
						threads={search.results ?? list.threads}
						getService={getListService}
						getTyping={getTyping}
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

		if (list.isLoading && list.threads.length === 0) {
			return <Loader text="Loading your chats..." colors={appColors} />;
		}

		return (
			<ThreadList
				key={list.place.id}
				threads={list.threads}
				getService={getListService}
				getTyping={getTyping}
				getDraft={threadId => drafts.getPreview(threadId)}
				emptyMessage={
					list.isDelayed
						? 'Waiting for chats. Press r to retry now.'
						: list.isLost
							? 'No connection: the chats will load on their own when it is back.'
							: list.problem
								? 'The chats could not be loaded. Press r to try again.'
								: undefined
				}
				initialPosition={list.initialPosition}
				onPositionChange={list.keepPosition}
				onScrollToBottom={() => {
					void list.loadMore();
				}}
				onToggleUnread={thread => {
					void toggleUnread(thread);
				}}
				onSelect={thread => {
					const {index = 0, offset = 0} = list.position ?? {};
					list.keepPosition({index, offset, threadId: thread.id});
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

		const returnedCount = drafts.countReturned(thread.id);
		const {isTextUncertain} = drafts.get(thread.id);
		return (
			<>
				{returnedCount > 0 && (
					<Text color="yellow" wrap="truncate">
						{describeReturned(returnedCount)}
					</Text>
				)}
				{isTextUncertain && (
					<Text color="yellow" wrap="truncate">
						Text may have been sent: check the chat
					</Text>
				)}
				{replyTo && (
					<Text color="magenta" wrap="truncate">
						↪ {replyTo.isOutgoing ? 'You' : formatChatText(replyTo.username)}:{' '}
						{formatMessageText(getMessagePreviewText(replyTo)).replaceAll(
							/\s+/g,
							' ',
						)}
					</Text>
				)}
				{attachments.current && (
					<AttachmentsView
						attachments={attachments.current}
						views={attachments.views}
						hasPreview={settings.previews !== 'off'}
					/>
				)}
				<InputBox
					key={`${thread.id}:${drafts.getVersion(thread.id)}`}
					initialValue={drafts.get(thread.id).text}
					hasAttachment={attachments.current !== undefined}
					isDisabled={isSelecting}
					isAltEscape={settings.vimKeys}
					placeholder={getPlaceholder(thread)}
					getMentionUsers={() => hub.getMentionUsers(thread, messages)}
					getMentions={() => drafts.get(thread.id).mentions}
					onMenu={setMenu}
					onChange={(text, cursor, added) => {
						drafts.write(thread.id, text, cursor, added);
						typing.edit(text);
						if (isTextUncertain) showChanges();
					}}
					onSend={text => {
						typing.stop();
						void handleSubmit(text);
					}}
					onEmptySend={handleEmptySend}
					onPaste={attachments.paste}
					onChangeQuality={attachments.changeQuality}
					onDrop={attachments.drop}
					onRemoveAttachment={attachments.removeLast}
					onQuit={quit}
					onTab={attachments.current ? attachments.changeView : enterMessages}
					onEscape={next => {
						if (
							attachments.current !== undefined ||
							attachments.isPreparing()
						) {
							attachments.remove();
						} else if (replyTo) changeReply(thread.id, undefined);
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
								void chat.loadOlder();
							}}
						>
							<MessageList
								viewportRows={rows}
								currentThread={thread}
								messages={messages}
								selectedMessageId={selectedId ?? replyTo?.id}
								highlights={visual.range?.highlights}
								cursorRef={visual.cursor}
								viewNumbers={viewNumbers}
								colors={hub.getService(thread.id).colors}
							/>
						</ScrollView>
					) : chatStatus === 'loading' ? (
						<Loader
							text={emptyChatTexts.loading}
							colors={hub.getService(thread.id).colors}
						/>
					) : (
						<Box flexGrow={1} justifyContent="center" alignItems="center">
							<Text dimColor>
								{chatStatus === 'failed' &&
									`This chat could not be loaded: ${chat.problem}\n`}
								{history.isIncomplete(thread.id)
									? 'Waiting for messages...'
									: emptyChatTexts[chatStatus]}
							</Text>
						</Box>
					)
				}
			</FreeSpace>
			{renderComposer(thread)}
		</>
	);

	// In a list of them all, all of them; and also those that are closed, if
	// there is only one left
	const shownService =
		openService ?? (hub.hasMany ? list.place.service : undefined);
	const shownConnections = connections
		.filter(({service}) => !shownService || service === shownService)
		.map(connection => ({
			...connection,
			isDelayed: currentThread
				? chatStatus === 'lost' ||
					chat.isChecking ||
					history.isIncomplete(currentThread.id)
				: list.delayed.has(connection.service.id),
		}));
	const getLiveProblem = () => {
		const wrong = shownConnections.find(({problem}) => problem !== undefined);
		return wrong && hub.sign(wrong.service, wrong.problem!);
	};

	// What went wrong with the list has nothing to do with the open chat
	const getProblem = () => {
		const liveProblem = getLiveProblem();
		if (!currentThread) return list.problem ?? liveProblem;

		// Something may have arrived all the same: then the text is not there
		const isPartial = messages.length > 0;
		if (isPartial && chatStatus === 'lost') return emptyChatTexts.lost;
		return isPartial && chatStatus === 'failed'
			? `This chat could not be loaded: ${chat.problem}`
			: liveProblem;
	};

	const problem = getProblem();
	const getStatusMessage = () => {
		// The header already shows pending and incomplete history checks.
		if (notice) return notice;
		if (problem) return {text: problem, isError: true};
		if (chat.isLoadingOlder && currentThread) {
			return {text: 'Loading older messages...', isError: false};
		}

		if (currentThread) return undefined;
		if (list.late.length > 0) {
			const names = list.late.map(({name}) => name).join(' and ');
			return {text: `Still loading ${names}...`, isError: false};
		}

		return list.isLoadingMore
			? {text: 'Loading more chats...', isError: false}
			: undefined;
	};

	const getSummary = ({folders}: Place): PlaceSummary => {
		const loaded = folders
			.map(({id}) => inbox.getList(id))
			.filter(folder => folder !== undefined);
		if (loaded.length === 0) return {};
		const threads = loaded.flatMap(({threads}) => threads);
		return {
			unread: threads.filter(({unread}) => unread).length,
			hasMore: loaded.some(({hasMore}) => hasMore),
		};
	};

	const renderHeader = () => (
		<ChatHeader
			connections={shownConnections}
			checkedAt={
				currentThread && !chat.isChecking && !history.isBehind(currentThread.id)
					? history.getCheckedTime(currentThread.id)
					: undefined
			}
			searchMode={search.mode}
			thread={currentThread}
			typing={currentThread && getTyping(currentThread)}
			sharingTyping={typing.sharing}
			service={hub.hasMany ? shownService : undefined}
			notices={readState.getNotices().map(({threadId, threadInfo, count}) => {
				const title = getNoticeTitle(inbox.getThread(threadId) ?? threadInfo);
				const {shortName} = hub.getService(threadId);
				return {title: hub.hasMany ? `${shortName} ${title}` : title, count};
			})}
			hasNewBelow={
				Boolean(currentThread?.unread) && !isAtEnd && chatStatus === 'ready'
			}
			tabs={list.tabs}
			current={list.place}
			getSummary={getSummary}
			total={list.threads.length}
			hasMore={list.hasMore}
			offset={list.position?.offset ?? 0}
			rows={list.position?.rows}
		/>
	);

	const renderOverlay = () => {
		if (call)
			return (
				<CallView
					plan={call.plan}
					service={call.service}
					title={call.title}
					onClose={() => {
						setCall(undefined);
					}}
				/>
			);
		if (isHelpOpen)
			return (
				<HelpView
					vim={settings.vimKeys}
					onClose={() => {
						setIsHelpOpen(false);
					}}
				/>
			);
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
		screen: search.mode ? 'search' : currentThread ? 'chat' : 'threads',
		hasVimKeys: settings.vimKeys && messages.length > 0,
		isSettingsQuery,
		serviceTabs: hub.hasMany ? list.tabs.length : undefined,
		hasFolders:
			!hub.hasMany ||
			list.tabs.some(
				({places}) => places.length > 1 && places.includes(list.place),
			),
		isSelectedUnread: Boolean(
			list.threads.find(({id}) => id === list.position?.threadId)?.unread,
		),
		isRequest: Boolean(currentThread?.isRequest),
		isReplying: replyTo !== undefined,
		menu,
		attached: attachments.current && describeMedia(attachments.current.media),
		canChangeView: attachments.views.length > 1,
		isReacting,
		isOpeningViewOnce: viewOnce !== undefined,
		isSelecting,
		selectedLines: visual.range?.selected.length,
		canCopySelected: Boolean(
			selectedMessage && getCopyText(selectedMessage, settings.reels),
		),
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
	const statusText = visual.range
		? statusMessage?.isError
			? `VISUAL ${visual.range.selected.length}   ${statusMessage.text}`
			: undefined
		: statusMessage?.text;

	const overlay = renderOverlay();
	if (overlay) return overlay;
	if (list.isStarting) {
		return <StartScreen text="Loading your chats..." />;
	}

	return (
		<VoiceContext.Provider value={voice}>
			<FullScreen>
				<Box flexDirection="column" height="100%" width="100%">
					{incoming && (
						<Text bold color="yellow" wrap="truncate">
							Ctrl+Y call options · {incoming.service} · Incoming{' '}
							{incoming.plan.video ? 'video' : 'voice'} call · {incoming.title}
						</Text>
					)}
					{renderHeader()}
					<VoiceBar player={voice} />
					{currentThread ? renderChat(currentThread) : renderThreads()}
					<KeyHelp
						hints={hints}
						back={back}
						message={statusText}
						isError={statusMessage?.isError}
					/>
				</Box>
			</FullScreen>
		</VoiceContext.Provider>
	);
}
