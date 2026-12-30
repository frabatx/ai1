import Fuse from 'fuse.js';
import {tl} from '@mtcute/core';
import type {Thread} from '../../chat/types.js';
import {loadChats} from './chat-lists.js';
import {toUser} from './chats.js';
import {toId, type Contact} from './people.js';
import type {Access} from './requests.js';

const MAX_RESULTS = 10;
/** Telegram gives a few of the user's and a few of all the others */
const ASKED = 30;
// 0 finds only the same words, 1 finds everything
const SEARCH_THRESHOLD = 0.3;

type Found = {
	/** The user's own chats and contacts */
	readonly own: readonly string[];
	readonly others: readonly string[];
};

/** Asks Telegram who and what has a name like this one. */
async function ask({library, memory}: Access, query: string): Promise<Found> {
	const askedAt = performance.now();
	try {
		const {myResults, results, users, chats} = await library.call({
			_: 'contacts.search',
			q: query,
			limit: ASKED,
		});
		memory.people.learn({users, chats}, askedAt);
		return {
			own: myResults.map(peer => toId(peer)),
			others: results.map(peer => toId(peer)),
		};
	} catch (error) {
		// With one or two letters there would be too many
		if (tl.RpcError.is(error, 'QUERY_TOO_SHORT')) return {own: [], others: []};
		throw error;
	}
}

/** Finds chats by their name: those already loaded, and the older ones. */
export async function searchChats(
	access: Access,
	query: string,
): Promise<string[]> {
	const {chats, people} = access.memory;
	const loaded = chats.getIds().map(id => chats.toThread(id));
	const near = new Fuse(loaded, {
		keys: ['title'],
		threshold: SEARCH_THRESHOLD,
	}).search(query, {limit: MAX_RESULTS});

	const {own} = await ask(access, query);
	const older = own.filter(id => !chats.has(id) && !people.get(id)?.isReplaced);
	if (older.length > 0) await loadChats(access, older);
	return (
		[...new Set([...near.map(({item}) => item.id), ...own])]
			// A contact can have no chat yet
			.filter(id => chats.getLastActivity(id).getTime() > 0)
			.slice(0, MAX_RESULTS)
	);
}

const isSomeone = (contact: Contact | undefined): contact is Contact =>
	contact?.kind === 'person' || contact?.kind === 'bot';

/** Finds people by their name or username, contacts first. */
export async function searchPeople(
	access: Access,
	query: string,
): Promise<Thread[]> {
	const {own, others} = await ask(access, query);
	return [...new Set([...own, ...others])]
		.map(id => access.memory.people.get(id))
		.filter(contact => isSomeone(contact))
		.map(contact => ({
			id: `person_${contact.id}`,
			personId: contact.id,
			title: contact.username
				? `${contact.name} (@${contact.username})`
				: contact.name,
			users: [toUser(contact)],
			lastActivity: new Date(),
			unread: false,
			muted: false,
		}));
}
