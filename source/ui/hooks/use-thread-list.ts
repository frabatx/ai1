import {useCallback, useEffect, useRef, useState} from 'react';
import type {Connector} from '../../chat/connector.js';
import type {Inbox} from '../../chat/inbox.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {getErrorText, isConnectionProblem} from '../../utils/error-text.js';
import type {ThreadListPosition} from '../components/thread-list.js';
import {useRetry} from './use-retry.js';

// A folder opened again after this long is loaded from scratch
const FOLDER_CACHE_MS = 5 * 60_000;
// Pages loaded on their own to fill the screen, before waiting for the user
const MAX_AUTOMATIC_PAGES = 5;

type ThreadListOptions = {
	readonly connector: Connector;
	readonly inbox: Inbox;
	/** The state of the live connection: a change may mean that it is back */
	readonly connection: string;
	/** Whether the whole list is on screen, and not a search or a chat */
	readonly isShown: boolean;
	/** How many chats fit on screen */
	readonly rows: number;
	/** Called after every change of the inbox */
	readonly onChange: () => void;
	readonly onError: (text: string) => void;
};

/** The folders, and the chats of the one on screen a page at a time. */
export function useThreadList({
	connector,
	inbox,
	connection,
	isShown,
	rows,
	onChange,
	onError,
}: ThreadListOptions) {
	const [folder, setFolder] = useState(connector.folders[0]!.id);
	const folderRef = useRef(folder);
	folderRef.current = folder;
	const rowsRef = useRef(rows);
	rowsRef.current = rows;
	// Until the first chats are here, or it is known why they are not
	const [isStarting, setIsStarting] = useState(true);
	const [isLoading, setIsLoading] = useState(true);
	const [isLoadingMore, setIsLoadingMore] = useState(false);
	const [problem, setProblem] = useState<string | undefined>(undefined);
	// It could not be loaded because the network was down
	const [isLost, setIsLost] = useState(false);
	const automaticPagesRef = useRef(0);
	const isRefreshingRef = useRef(false);

	const positionsRef = useRef(new Map<string, ThreadListPosition>());
	const [position, setPosition] = useState<ThreadListPosition | undefined>(
		undefined,
	);

	/** Asks for the first page, which goes on top of what is there. */
	const loadFirstPage = useCallback(
		async (asked: string) => {
			const askedAt = inbox.now();
			const page = await connector.getThreads(asked, {
				// Enough to fill the screen at once
				limit: Math.max(getChatSettings().chatsAtOnce, rowsRef.current),
			});
			inbox.addFirstPage(asked, {...page, askedAt});
			onChange();
			if (folderRef.current !== asked) return;
			setIsLost(false);
			setIsLoading(false);
			setProblem(undefined);
		},
		[connector, inbox, onChange],
	);

	// At the beginning and when the folder changes
	useEffect(() => {
		let isCurrent = true;

		const load = async () => {
			const list = inbox.getList(folder);
			if (list && Date.now() - list.loadedAt < FOLDER_CACHE_MS) return;

			automaticPagesRef.current = 0;
			setIsLost(false);
			setIsLoading(true);
			try {
				await loadFirstPage(folder);
			} catch (error) {
				if (!isCurrent) return;
				setIsLost(isConnectionProblem(error));
				setIsLoading(false);
				setProblem(getErrorText(error));
			} finally {
				setIsStarting(false);
			}
		};

		void load();
		return () => {
			isCurrent = false;
		};
	}, [folder, inbox, loadFirstPage]);

	/** Asks for the folder on screen again. */
	const refresh = useCallback(async () => {
		if (isRefreshingRef.current) return;

		isRefreshingRef.current = true;
		const refreshed = folderRef.current;
		try {
			await loadFirstPage(refreshed);
		} catch (error) {
			// What is missing arrives on its own when the network is back
			if (folderRef.current === refreshed && isConnectionProblem(error)) {
				setIsLost(true);
			}

			throw error;
		} finally {
			isRefreshingRef.current = false;
		}
	}, [loadFirstPage]);

	useRetry(isLost, async () => connector.runInBackground(refresh), {
		startAgain: connection,
		scope: folder,
		onGiveUp(error) {
			setIsLost(false);
			setProblem(getErrorText(error));
		},
	});

	const switchFolder = (next: string | undefined) => {
		if (!next || next === folderRef.current) return;

		// At once: another key can come before the next render
		folderRef.current = next;
		setFolder(next);
		setIsLost(false);
		setIsLoading(!inbox.getList(next));
		setIsLoadingMore(false);
		setProblem(undefined);
		setPosition(undefined);
	};

	const list = inbox.getList(folder);

	const loadMore = async (isAutomatic = false) => {
		if (!list?.hasMore || isLoadingMore) return;

		setIsLoadingMore(true);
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
			onChange();
		} catch (error) {
			// Don't retry on its own after a failure
			automaticPagesRef.current = MAX_AUTOMATIC_PAGES;
			if (!isAutomatic) {
				onError(`Other chats not loaded: ${getErrorText(error)}`);
			}
		}

		if (folderRef.current === folder) setIsLoadingMore(false);
	};

	// The window can have become taller
	const isShort =
		isShown &&
		!isLoading &&
		!isLoadingMore &&
		list?.hasMore === true &&
		list.threads.length < rows;
	useEffect(() => {
		if (!isShort || automaticPagesRef.current >= MAX_AUTOMATIC_PAGES) return;
		automaticPagesRef.current++;
		void loadMore(true);
	});

	return {
		folder,
		/** The same, also before the next render */
		getFolder: useCallback(() => folderRef.current, []),
		threads: list?.threads ?? [],
		position,
		initialPosition: positionsRef.current.get(folder),
		isStarting,
		isLoading,
		isLoadingMore,
		isLost,
		problem,
		isRefreshing: useCallback(() => isRefreshingRef.current, []),
		refresh,
		loadMore,
		switchFolder,
		keepPosition: useCallback((latest: ThreadListPosition) => {
			positionsRef.current.set(folderRef.current, latest);
			setPosition(latest);
		}, []),
	};
}

export type ThreadListState = ReturnType<typeof useThreadList>;
