import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react';
import type {Hub, ServiceFolder} from '../../chat/hub.js';
import type {Inbox} from '../../chat/inbox.js';
import {getTabs, joinFolders, type Place} from '../../chat/tabs.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {getErrorText, isConnectionProblem} from '../../utils/error-text.js';
import type {ThreadListPosition} from '../components/thread-list.js';
import {useRetry} from './use-retry.js';

// A folder opened again after this long is loaded from scratch
const FOLDER_CACHE_MS = 5 * 60_000;
// Pages loaded on their own to fill the screen, before waiting for the user
const MAX_AUTOMATIC_PAGES = 5;
// Once some chats are here, the first screen waits this long for the others
const START_GRACE_MS = 5000;

/** How it is going with a folder: nothing, when all is well */
type FolderState = {
	readonly isLoading?: boolean;
	readonly isLoadingMore?: boolean;
	readonly problem?: string;
	/** It could not be loaded because the network was down */
	readonly isLost?: boolean;
	/** Its older chats could not be loaded */
	readonly isStuck?: boolean;
};

type ThreadListOptions = {
	readonly hub: Hub;
	readonly inbox: Inbox;
	/** The state of the live connections: a change may mean that one is back */
	readonly connection: string;
	/** Whether the whole list is on screen, and not a search or a chat */
	readonly isShown: boolean;
	/** How many chats fit on screen */
	readonly rows: number;
	/** Called after every change of the inbox */
	readonly onChange: () => void;
	readonly onError: (text: string) => void;
};

/** The chats of the folder on screen, or of several, a page at a time. */
export function useThreadList({
	hub,
	inbox,
	connection,
	isShown,
	rows,
	onChange,
	onError,
}: ThreadListOptions) {
	const folders = useSyncExternalStore(
		useCallback(
			(onFolders: () => void) => {
				hub.on('folders', onFolders);
				return () => {
					hub.off('folders', onFolders);
				};
			},
			[hub],
		),
		() => hub.folders,
	);
	const tabs = useMemo(() => getTabs(folders), [folders]);
	const [placeId, setPlaceId] = useState<string | undefined>(undefined);
	const places = tabs.flatMap(tab => tab.places);
	// A folder can go away while it is on screen
	const place = places.find(({id}) => id === placeId) ?? places[0]!;
	const placeRef = useRef(place);
	placeRef.current = place;
	const rowsRef = useRef(rows);
	rowsRef.current = rows;
	const [states, setStates] = useState<ReadonlyMap<string, FolderState>>(
		// The first ones start to load right away
		() => new Map(place.folders.map(({id}) => [id, {isLoading: true}])),
	);
	// Until the first chats are here, or it is known why they are not
	const [isStarting, setIsStarting] = useState(true);
	const automaticPagesRef = useRef(0);
	const loadingRef = useRef(new Set<string>());
	const refreshingRef = useRef(new Set<string>());

	const positionsRef = useRef(new Map<string, ThreadListPosition>());
	const [position, setPosition] = useState<ThreadListPosition | undefined>(
		undefined,
	);

	const changeState = useCallback(
		(
			folder: string,
			getState: (previous: FolderState | undefined) => FolderState,
		) => {
			setStates(previous =>
				new Map(previous).set(folder, getState(previous.get(folder))),
			);
		},
		[],
	);

	const describe = useCallback(
		({service}: ServiceFolder, error: unknown) =>
			hub.sign(service, getErrorText(error)),
		[hub],
	);

	/** Asks for the first page, which goes on top of what is there. */
	const loadFirstPage = useCallback(
		async (folder: string) => {
			const askedAt = inbox.now();
			const page = await hub.getThreads(folder, {
				// Enough to fill the screen at once
				limit: Math.max(getChatSettings().chatsAtOnce, rowsRef.current),
			});
			inbox.addFirstPage(folder, {...page, askedAt});
			onChange();
			changeState(folder, () => ({}));
		},
		[hub, inbox, onChange, changeState],
	);

	// At the beginning and when the place changes
	useEffect(() => {
		const load = async (folder: ServiceFolder) => {
			const {id} = folder;
			const list = inbox.getList(id);
			if (list && Date.now() - list.loadedAt < FOLDER_CACHE_MS) return;
			// It was opened already, and its chats are on their way
			if (loadingRef.current.has(id)) return;

			loadingRef.current.add(id);
			automaticPagesRef.current = 0;
			changeState(id, () => ({isLoading: true}));
			try {
				await loadFirstPage(id);
			} catch (error) {
				changeState(id, () => ({
					problem: describe(folder, error),
					isLost: isConnectionProblem(error),
				}));
			} finally {
				loadingRef.current.delete(id);
			}
		};

		for (const folder of place.folders) void load(folder);
	}, [place, inbox, loadFirstPage, changeState, describe]);

	/** Asks for some folders again: all are asked for, also if one fails. */
	const refresh = useCallback(
		async (folders: readonly ServiceFolder[]) => {
			const load = async (folder: ServiceFolder) => {
				const {id} = folder;
				if (refreshingRef.current.has(id)) return;

				refreshingRef.current.add(id);
				try {
					await loadFirstPage(id);
				} catch (error) {
					changeState(id, (previous = {}) => {
						// What is missing arrives on its own when the network is back
						if (isConnectionProblem(error)) return {...previous, isLost: true};
						return previous.isLost
							? {problem: describe(folder, error)}
							: previous;
					});
					throw error;
				} finally {
					refreshingRef.current.delete(id);
				}
			};

			const answers = await Promise.allSettled(
				folders.map(async folder => load(folder)),
			);
			const problems = answers.flatMap((answer, index) =>
				answer.status === 'rejected'
					? [{folder: folders[index]!, error: answer.reason as unknown}]
					: [],
			);
			return (
				problems.find(({error}) => isConnectionProblem(error)) ?? problems[0]
			);
		},
		[loadFirstPage, changeState, describe],
	);

	/** Asks again for what is on screen of a service: the rest can wait. */
	const refreshService = useCallback(
		async (serviceId: string) => {
			const shown = placeRef.current.folders.filter(
				({service}) => service.id === serviceId,
			);
			inbox.expireOthers(
				serviceId,
				shown.map(({id}) => id),
			);
			const problem = await refresh(shown);
			if (problem) throw problem.error;
		},
		[inbox, refresh],
	);

	const lost = place.folders.filter(({id}) => states.get(id)?.isLost);
	useRetry(
		lost.length > 0,
		async () =>
			hub.runInBackground(async () => {
				const problem = await refresh(lost);
				if (problem) throw problem.error;
			}),
		{startAgain: connection, scope: place.id},
	);

	const switchPlace = (next: Place | undefined) => {
		if (!next || next === placeRef.current) return;

		// At once: another key can come before the next render
		placeRef.current = next;
		setPlaceId(next.id);
		setPosition(undefined);
	};

	const {threads, next} = joinFolders(
		place.folders.flatMap(({id}) => {
			const list = inbox.getList(id);
			return list
				? [{...list, id, isStuck: Boolean(states.get(id)?.isStuck)}]
				: [];
		}),
	);
	/** Those without anything to show yet */
	const missing = place.folders.filter(({id}) => !inbox.getList(id));
	const isWaiting = missing.some(({id}) => states.get(id)?.isLoading);
	const isLoading = place.folders.some(({id}) => states.get(id)?.isLoading);
	const isLoadingMore = place.folders.some(
		({id}) => states.get(id)?.isLoadingMore,
	);

	const hasSome = threads.length > 0;
	useEffect(() => {
		if (!isStarting || (isWaiting && !hasSome)) return;
		// Nobody waits long for a service that does not answer
		const timer = setTimeout(
			() => {
				setIsStarting(false);
			},
			isWaiting ? START_GRACE_MS : 0,
		);
		return () => {
			clearTimeout(timer);
		};
	}, [isStarting, isWaiting, hasSome]);

	const loadMore = async (isAutomatic = false) => {
		const folder = place.folders.find(({id}) => id === next);
		if (!folder || isLoadingMore) return;

		const {id} = folder;
		changeState(id, previous => ({...previous, isLoadingMore: true}));
		try {
			const askedAt = inbox.now();
			const load = async () =>
				hub.getThreads(id, {
					isNextPage: true,
					limit: getChatSettings().chatsAtOnce,
				});
			const page = isAutomatic ? await hub.runInBackground(load) : await load();
			inbox.addNextPage(id, {...page, askedAt});
			onChange();
			changeState(id, previous => ({
				...previous,
				isLoadingMore: false,
				isStuck: false,
			}));
		} catch (error) {
			// Don't retry on its own after a failure
			automaticPagesRef.current = MAX_AUTOMATIC_PAGES;
			changeState(id, previous => ({
				...previous,
				isLoadingMore: false,
				isStuck: true,
			}));
			if (!isAutomatic) {
				onError(`Other chats not loaded: ${describe(folder, error)}`);
			}
		}
	};

	// The window can have become taller
	const isShort =
		isShown &&
		!isLoading &&
		!isLoadingMore &&
		next !== undefined &&
		threads.length < rows;
	useEffect(() => {
		if (!isShort || automaticPagesRef.current >= MAX_AUTOMATIC_PAGES) return;
		automaticPagesRef.current++;
		void loadMore(true);
	});

	return {
		tabs,
		place,
		/** The same, also before the next render */
		getPlace: useCallback(() => placeRef.current, []),
		threads,
		hasMore: next !== undefined,
		position,
		initialPosition: positionsRef.current.get(place.id),
		isStarting,
		isLoading,
		isLoadingMore,
		/** The services whose chats are still to come, with others on screen */
		late: isWaiting && hasSome ? missing.map(({service}) => service) : [],
		isLost: lost.length > 0,
		problem: place.folders
			.map(({id}) => states.get(id)?.problem)
			.find(text => text !== undefined),
		isRefreshing: useCallback(() => refreshingRef.current.size > 0, []),
		/** Asks again for all that is on screen, and says what went wrong */
		async refresh(): Promise<string | undefined> {
			const problem = await refresh(placeRef.current.folders);
			return problem && describe(problem.folder, problem.error);
		},
		refreshService,
		loadMore,
		switchPlace,
		keepPosition: useCallback((latest: ThreadListPosition) => {
			positionsRef.current.set(placeRef.current.id, latest);
			setPosition(latest);
		}, []),
	};
}

export type ThreadListState = ReturnType<typeof useThreadList>;
