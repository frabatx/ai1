import {useCallback, useEffect, useRef, useState} from 'react';
import type {Connector} from '../../chat/connector.js';
import type {Thread} from '../../chat/types.js';
import {getErrorText} from '../../utils/error-text.js';

export type SearchMode = 'chats' | 'people';

const DEBOUNCE_MS = 600;

type Search = {readonly mode: SearchMode; readonly query: string};
type SearchResults = Search & {readonly threads: Thread[]};

type ChatSearchOptions = {
	readonly connector: Pick<Connector, 'searchThreads' | 'searchPeople'>;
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
	connector,
	onError,
}: ChatSearchOptions): ChatSearch {
	const [search, setSearch] = useState<Search | undefined>(undefined);
	const [found, setFound] = useState<SearchResults | undefined>(undefined);
	const [isSearching, setIsSearching] = useState(false);
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;

	useEffect(() => {
		if (!search?.query.trim()) {
			setIsSearching(false);
			return;
		}

		const {mode, query} = search;
		let isCurrent = true;

		const find = async () => {
			try {
				const threads = await (mode === 'chats'
					? connector.searchThreads(query.trim())
					: connector.searchPeople(query.trim()));
				if (!isCurrent) return;
				setFound({mode, query, threads});
			} catch (error) {
				if (!isCurrent) return;
				onErrorRef.current(`Search failed: ${getErrorText(error)}`);
			}

			setIsSearching(false);
		};

		setIsSearching(true);
		const timer = setTimeout(find, DEBOUNCE_MS);
		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	}, [connector, search]);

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
