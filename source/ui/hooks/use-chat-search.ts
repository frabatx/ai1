import {useCallback, useEffect, useRef, useState} from 'react';
import type {Hub} from '../../chat/hub.js';
import type {ServiceInfo} from '../../chat/connector.js';
import type {Thread} from '../../chat/types.js';
import {getErrorText} from '../../utils/error-text.js';

export type SearchMode = 'chats' | 'people';

const DEBOUNCE_MS = 600;

type Search = {
	readonly mode: SearchMode;
	readonly query: string;
	/** Where to look, if not everywhere */
	readonly serviceId?: string;
};
type SearchResults = Search & {readonly threads: Thread[]};

type ChatSearchOptions = {
	readonly hub: Pick<Hub, 'searchThreads' | 'searchPeople'>;
	readonly onError: (message: string) => void;
};

export type ChatSearch = {
	readonly mode: SearchMode | undefined;
	readonly query: string;
	/** What was found for exactly this query; missing until the answer comes */
	readonly results: Thread[] | undefined;
	readonly isSearching: boolean;
	/** @param service - where to look, if not everywhere */
	readonly start: (mode: SearchMode, service?: ServiceInfo) => void;
	readonly change: (query: string) => void;
	readonly close: () => void;
};

/** Search of chats and people: only the answer to the last query counts. */
export function useChatSearch({hub, onError}: ChatSearchOptions): ChatSearch {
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

		const {mode, query, serviceId} = search;
		let isCurrent = true;

		const find = async () => {
			try {
				const {threads, missing} = await (mode === 'chats'
					? hub.searchThreads(query.trim(), serviceId)
					: hub.searchPeople(query.trim(), serviceId));
				if (!isCurrent) return;
				setFound({mode, query, threads});
				if (missing.length > 0) {
					const names = missing.map(({name}) => name).join(' and ');
					onErrorRef.current(`${names} did not answer the search`);
				}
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
	}, [hub, search]);

	const start = useCallback((mode: SearchMode, service?: ServiceInfo) => {
		setSearch({mode, query: '', serviceId: service?.id});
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
