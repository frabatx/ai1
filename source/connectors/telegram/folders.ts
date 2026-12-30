import type {tl} from '@mtcute/core';
import type {Folder} from '../../chat/connector.js';
import {sanitizeText} from '../../utils/safe-content.js';
import type {Memory} from './memory.js';
import {toId} from './people.js';

/** Which chats go in a folder that the user made */
export type FolderRules = {
	readonly pinned: readonly tl.TypeInputPeer[];
	/** Chosen one by one */
	readonly included: readonly tl.TypeInputPeer[];
	readonly excluded: readonly tl.TypeInputPeer[];
	/** Whole kinds of chats; missing when they are only chosen one by one */
	readonly kinds?: tl.RawDialogFilter;
};

export const everything: Folder = {id: 'main', label: 'Chats'};
export const archive: Folder = {id: 'archive', label: 'Archived'};

/** What Telegram tells when the user changes them on another device */
export type FoldersUpdate =
	| tl.RawUpdateDialogFilter
	| tl.RawUpdateDialogFilterOrder
	| tl.RawUpdateDialogFilters;

/** That of "all the chats" has no number, and Telegram calls it 0 */
const getFilterId = (filter: tl.TypeDialogFilter): number =>
	filter._ === 'dialogFilterDefault' ? 0 : filter.id;

/** The folders after one was made, changed or taken away. */
export function changeFilter(
	filters: readonly tl.TypeDialogFilter[],
	{id, filter}: tl.RawUpdateDialogFilter,
): tl.TypeDialogFilter[] {
	const isKnown = filters.some(one => getFilterId(one) === id);
	if (filter && !isKnown) return [...filters, filter];
	return filters.flatMap(one =>
		getFilterId(one) === id ? (filter ?? []) : one,
	);
}

/** Those that are not in the order stay where they were, after the others. */
export function orderFilters(
	filters: readonly tl.TypeDialogFilter[],
	{order}: tl.RawUpdateDialogFilterOrder,
): tl.TypeDialogFilter[] {
	const getPlace = (filter: tl.TypeDialogFilter) => {
		const place = order.indexOf(getFilterId(filter));
		return place === -1 ? order.length : place;
	};

	return [...filters].sort((a, b) => getPlace(a) - getPlace(b));
}

const hasKinds = (filter: tl.RawDialogFilter): boolean =>
	[
		filter.contacts,
		filter.nonContacts,
		filter.groups,
		filter.broadcasts,
		filter.bots,
	].includes(true);

/** The folders that the user made, each with what goes in it. */
export function parseFolders(
	filters: readonly tl.TypeDialogFilter[],
): Array<{readonly folder: Folder; readonly rules: FolderRules}> {
	return filters.flatMap(filter => {
		// The place of "all the chats" among the others
		if (filter._ === 'dialogFilterDefault') return [];
		return [
			{
				folder: {
					id: `folder_${filter.id}`,
					label: sanitizeText(filter.title.text),
				},
				rules: {
					pinned: filter.pinnedPeers,
					included: filter.includePeers,
					excluded: filter._ === 'dialogFilter' ? filter.excludePeers : [],
					kinds:
						filter._ === 'dialogFilter' && hasKinds(filter)
							? filter
							: undefined,
				},
			},
		];
	});
}

/** The id of a chat as a folder tells it, where the user is "myself" */
export const getPeerId = (
	peer: tl.TypeInputPeer,
	{people}: Pick<Memory, 'people'>,
): string =>
	peer._ === 'inputPeerSelf' ? (people.getSelfId() ?? '') : toId(peer);

/** Whether a chat is in a folder because of what kind it is. */
export function isOfFolder(
	id: string,
	{kinds, excluded}: FolderRules,
	memory: Pick<Memory, 'people' | 'chats'>,
): boolean {
	const contact = memory.people.get(id);
	if (!kinds || !contact) return false;
	if (excluded.some(peer => getPeerId(peer, memory) === id)) return false;

	const {chats} = memory;
	if (kinds.excludeArchived && chats.isArchived(id)) return false;
	if (kinds.excludeMuted && chats.isMuted(id)) return false;
	if (kinds.excludeRead && !chats.isUnread(id)) return false;

	switch (contact.kind) {
		case 'bot': {
			return kinds.bots === true;
		}

		case 'group': {
			return kinds.groups === true;
		}

		case 'channel': {
			return kinds.broadcasts === true;
		}

		case 'self': {
			return kinds.contacts === true;
		}

		case 'person': {
			return (contact.isContact ? kinds.contacts : kinds.nonContacts) === true;
		}
	}
}
