import {useCallback, useRef, useState} from 'react';
import type {Hub} from '../../chat/hub.js';
import type {History} from '../../chat/history.js';
import type {Inbox} from '../../chat/inbox.js';
import type {Thread} from '../../chat/types.js';
import {getErrorText, isConnectionProblem} from '../../utils/error-text.js';
import {useRetry} from './use-retry.js';

type OpenChatOptions = {
	readonly hub: Pick<Hub, 'openPerson' | 'runInBackground'>;
	readonly inbox: Inbox;
	readonly history: History;
	/** The state of the live connection for a chat: a change may mean that it is back */
	readonly getConnection: (threadId: string) => string;
	/** Called after every change of the messages, or of the chat */
	readonly onChange: () => void;
	/** Called when the chat with someone found by searching is known */
	readonly onFound: (person: Thread, thread: Thread) => void;
	readonly onError: (text: string) => void;
};

/** `lost` is tried again on its own, `failed` is left to the user */
export type ChatStatus = 'loading' | 'ready' | 'failed' | 'lost';

/** The chat on screen: which one, and whether its messages are here. */
export function useOpenChat({
	hub,
	inbox,
	history,
	getConnection,
	onChange,
	onFound,
	onError,
}: OpenChatOptions) {
	const [opened, setOpened] = useState<Thread | undefined>(undefined);
	const [status, setStatus] = useState<ChatStatus>('loading');
	const [problem, setProblem] = useState('');
	const [isLoadingOlder, setIsLoadingOlder] = useState(false);
	const [checkingVisit, setCheckingVisit] = useState<number>();
	// Goes up every time a chat is opened or left: answers to an earlier visit
	// are not for the one on screen
	const visitRef = useRef(0);
	const refreshingRef = useRef<number | undefined>(undefined);
	const statusRef = useRef(status);
	statusRef.current = status;
	const openedRef = useRef(opened);
	openedRef.current = opened;

	const changeStatus = (latest: ChatStatus) => {
		statusRef.current = latest;
		setStatus(latest);
	};

	const changeOpened = (thread: Thread | undefined) => {
		openedRef.current = thread;
		setOpened(thread);
	};

	/** Loads the latest messages of the chat that is open now. */
	const load = async (selected: Thread) => {
		const visit = visitRef.current;
		const isCurrent = () => visitRef.current === visit;

		let thread = selected;
		// People found by searching don't have a chat yet, or it is not known
		if (selected.personId) {
			thread = inbox.open(await hub.openPerson(selected.personId));
			if (!isCurrent()) return;
			onFound(selected, thread);
			history.open(thread.id);
			changeOpened(thread);
		}

		await history.load(thread.id);
		onChange();
		if (isCurrent()) changeStatus('ready');
	};

	/** Looks for new messages in the open chat, and says if there were any. */
	const refresh = useCallback(
		async (recheck = false): Promise<boolean> => {
			const {current: thread} = openedRef;
			if (!thread || statusRef.current !== 'ready') return false;

			const visit = visitRef.current;
			if (refreshingRef.current === visit) return false;
			refreshingRef.current = visit;
			if (recheck) setCheckingVisit(visit);
			try {
				const hasNews = await history.load(thread.id, recheck);
				onChange();
				return hasNews && visitRef.current === visit;
			} finally {
				if (refreshingRef.current === visit) refreshingRef.current = undefined;
				if (recheck)
					setCheckingVisit(current =>
						current === visit ? undefined : current,
					);
			}
		},
		[history, onChange],
	);

	const open = async (selected: Thread) => {
		const visit = ++visitRef.current;
		const isCurrent = () => visitRef.current === visit;
		const thread = selected.personId ? selected : inbox.open(selected);
		history.open(thread.id);
		changeOpened(thread);
		setIsLoadingOlder(false);

		if (history.isLoaded(thread.id)) {
			changeStatus('ready');
			if (!history.isBehind(thread.id)) return;
			try {
				await refresh();
			} catch (error) {
				if (isCurrent()) {
					onError(`New messages not loaded: ${getErrorText(error)}`);
				}
			}

			return;
		}

		changeStatus('loading');
		try {
			await load(selected);
		} catch (error) {
			if (!isCurrent()) return;
			changeStatus(isConnectionProblem(error) ? 'lost' : 'failed');
			setProblem(getErrorText(error));
		}
	};

	useRetry(
		opened !== undefined && status === 'lost',
		async () => {
			const {current: thread} = openedRef;
			if (thread) await hub.runInBackground(async () => load(thread));
		},
		{
			startAgain: opened && getConnection(opened.id),
			scope: String(visitRef.current),
			onGiveUp(error) {
				changeStatus('failed');
				setProblem(getErrorText(error));
			},
		},
	);

	const close = () => {
		visitRef.current++;
		history.close();
		changeOpened(undefined);
	};

	const loadOlder = async () => {
		const {current: thread} = openedRef;
		if (!thread || isLoadingOlder) return;
		if (history.showOlder(thread.id)) {
			onChange();
			return;
		}

		if (!history.hasOlder(thread.id)) return;
		const visit = visitRef.current;
		setIsLoadingOlder(true);
		try {
			await history.loadOlder(thread.id);
			onChange();
		} catch (error) {
			if (visitRef.current !== visit) return;
			onError(`Older messages not loaded: ${getErrorText(error)}`);
		}

		if (visitRef.current === visit) setIsLoadingOlder(false);
	};

	return {
		// It can have changed since it was opened
		thread: opened && (inbox.getThread(opened.id) ?? opened),
		/** Its id, also before the next render */
		getId: useCallback(() => openedRef.current?.id, []),
		status,
		getStatus: useCallback(() => statusRef.current, []),
		isRefreshing: () => refreshingRef.current === visitRef.current,
		problem,
		isLoadingOlder,
		isChecking: checkingVisit === visitRef.current,
		visit: visitRef.current,
		getVisit: useCallback(() => visitRef.current, []),
		open,
		close,
		refresh,
		loadOlder,
	};
}
