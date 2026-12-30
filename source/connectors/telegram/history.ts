import type {tl} from '@mtcute/core';
import Long from 'long';
import type {PageOptions} from '../../chat/connector.js';
import type {MessagePage} from '../../chat/types.js';
import {createContextualLogger} from '../../utils/logger.js';
import {getRepliedId} from './message-parser.js';
import {askMessages, getPeer, type Access} from './requests.js';

const logger = createContextualLogger('TelegramHistory');

/** The most that Telegram gives at a time */
const MAX_AT_ONCE = 100;
/** The most requests for a page, however few come with each */
const MAX_TURNS = 5;

/** Asks for what the replies of a page answer, if nobody has seen it yet */
async function loadReplied(
	access: Access,
	threadId: string,
	messages: readonly tl.TypeMessage[],
): Promise<void> {
	const numbers = new Set(messages.map(({id}) => `${threadId}/${id}`));
	const missing = messages.flatMap(message => {
		if (message._ !== 'message') return [];
		const id = getRepliedId(threadId, message);
		// What is in another chat stays as the reply tells it
		if (!id?.startsWith(`${threadId}/`)) return [];
		return numbers.has(id) || access.memory.getMessage(id) ? [] : [id];
	});
	if (missing.length === 0) return;
	try {
		await askMessages(access, threadId, [...new Set(missing)]);
	} catch {
		// The chat can be read all the same: the replies say that it is missing
		logger.warn('Did not load what some messages answer');
	}
}

/** The latest messages of a chat, or those before a cursor. */
export async function loadHistory(
	access: Access,
	threadId: string,
	{limit, cursor}: PageOptions & {readonly cursor?: string},
): Promise<MessagePage> {
	const peer = await getPeer(access, threadId);
	const askedAt = performance.now();
	const found: tl.TypeMessage[] = [];
	let offsetId = Number(cursor ?? 0);
	let isOver = false;
	for (let turn = 0; turn < MAX_TURNS && !isOver; turn++) {
		const missing = limit - found.length;
		if (missing <= 0) break;
		// eslint-disable-next-line no-await-in-loop -- each says where the next starts
		const answer = await access.library.call({
			_: 'messages.getHistory',
			peer,
			offsetId,
			offsetDate: 0,
			addOffset: 0,
			limit: Math.min(missing, MAX_AT_ONCE),
			maxId: 0,
			minId: 0,
			hash: Long.ZERO,
		});
		if (answer._ === 'messages.messagesNotModified') break;

		const {messages, users, chats} = answer;
		access.memory.people.learn({users, chats}, askedAt);
		found.push(...messages.filter(({_: kind}) => kind !== 'messageEmpty'));
		offsetId = Math.min(...messages.map(({id}) => id));
		// Only an empty answer says for sure that nothing comes before
		isOver =
			answer._ === 'messages.messages' ||
			messages.length === 0 ||
			(!cursor && answer.count <= found.length);
	}

	await loadReplied(access, threadId, found);
	const {memory} = access;
	const page = memory.addMessages(
		{messages: found, users: [], chats: []},
		askedAt,
	);
	if (!cursor) memory.chats.noteLatest(threadId, page.at(-1), askedAt);
	return {
		messages: page,
		cursor: isOver ? undefined : String(offsetId),
	};
}
