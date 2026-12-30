import {useCallback, useEffect, useRef, useState} from 'react';
import type {InstagramClient} from '../../client.js';
import type {Thread} from '../../types/instagram.js';
import {getErrorText} from '../../utils/error-text.js';

export type SearchMode = 'username' | 'title';

const DEBOUNCE_MS = 600;
// A title this similar is opened without asking, when it comes from the shell
const SURE_SCORE = 0.6;

type Search = {readonly mode: SearchMode; readonly query: string};
type SearchResults = Search & {readonly threads: Thread[]};

type ChatSearchOptions = {
	readonly client: Pick<
		InstagramClient,
		'searchThreadByUsername' | 'searchThreadsByTitle'
	>;
	/** Search asked from the command line: a sure match is opened at once */
	readonly initialSearch?: Search;
	readonly onOpen: (thread: Thread) => void;
	readonly onError: (message: string) => void;
};

export type ChatSearch = {
	readonly mode: SearchMode | undefined;
	readonly query: string;
	/** What was found for exactly this query; missing until the answer comes */
	readonly results: Thread[] | undefined;
	readonly isSearching: boolean;
	readonly start: (mode: SearchMode) => void;
	readonly change: (query: string) => void;
	readonly close: () => void;
};

/** Search of chats and people: only the answer to the last query counts. */
export function useChatSearch({
	client,
	initialSearch,
	onOpen,
	onError,
}: ChatSearchOptions): ChatSearch {
	const [search, setSearch] = useState(initialSearch);
	const [found, setFound] = useState<SearchResults | undefined>(undefined);
	const [isSearching, setIsSearching] = useState(false);
	// The first value is the one that counts, as for the state above
	const initialRef = useRef(search);
	const handlersRef = useRef({onOpen, onError});
	handlersRef.current = {onOpen, onError};

	useEffect(() => {
		if (!search?.query.trim()) {
			setIsSearching(false);
			return;
		}

		const {mode, query} = search;
		const isInitial = initialRef.current === search;
		let isCurrent = true;

		const find = async () => {
			try {
				let sureMatch: Thread | undefined;
				let threads: Thread[] = [];
				if (mode === 'title') {
					const results = await client.searchThreadsByTitle(query.trim(), {
						threshold: 0.3,
						maxThreadsToSearch: 10,
					});
					threads = results.map(({thread}) => thread);
					if (results[0] && results[0].score > SURE_SCORE) {
						sureMatch = results[0].thread;
					}
				} else {
					if (isInitial) {
						const exact = await client.searchThreadByUsername(query.trim(), {
							forceExact: true,
						});
						sureMatch = exact[0]?.thread;
					}

					if (!sureMatch && isCurrent) {
						const results = await client.searchThreadByUsername(query.trim(), {
							forceExact: false,
						});
						threads = results.map(({thread}) => thread);
					}
				}

				if (!isCurrent) return;
				if (isInitial && sureMatch) {
					handlersRef.current.onOpen(sureMatch);
				} else {
					setFound({mode, query, threads});
				}
			} catch (error) {
				if (!isCurrent) return;
				handlersRef.current.onError(`Search failed: ${getErrorText(error)}`);
			}

			if (isCurrent) setIsSearching(false);
		};

		setIsSearching(true);
		const timer = setTimeout(find, isInitial ? 0 : DEBOUNCE_MS);
		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	}, [client, search]);

	const start = useCallback((mode: SearchMode) => {
		setSearch({mode, query: ''});
	}, []);
	const change = useCallback((query: string) => {
		setSearch(previous => previous && {...previous, query});
	}, []);
	const close = useCallback(() => {
		setSearch(undefined);
		setFound(undefined);
	}, []);

	return {
		mode: search?.mode,
		query: search?.query ?? '',
		results:
			found && found.query === search?.query && found.mode === search.mode
				? found.threads
				: undefined,
		isSearching,
		start,
		change,
		close,
	};
}
