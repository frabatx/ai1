import type {tl} from '@mtcute/core';
import type {BaseTelegramClient} from '@mtcute/core/client.js';
import {parseMarkedPeerId} from '@mtcute/core/utils.js';
import type {TelegramConnection} from './connection.js';
import {toChannel, type Memory} from './memory.js';
import {getNumber, getThreadId} from './message-parser.js';
import {isChannelId} from './people.js';

/** What every part of the connector needs to ask something to Telegram */
export type Access = {
	readonly library: BaseTelegramClient;
	readonly connection: Pick<TelegramConnection, 'assertUp'>;
	readonly memory: Memory;
};

/**
 * How Telegram wants a chat to be told. Only from what came with the lists: a
 * chat that is not known is never looked for by its name or number.
 */
export async function getPeer(
	{library}: Pick<Access, 'library'>,
	threadId: string,
): Promise<tl.TypeInputPeer> {
	const [kind, chatId] = parseMarkedPeerId(Number(threadId));
	if (kind === 'chat') return {_: 'inputPeerChat', chatId};
	const peer = await library.storage.peers.getById(Number(threadId));
	if (!peer) {
		throw new Error('This chat is not known here yet: refresh the list');
	}

	return peer;
}

export async function getChannel(
	access: Pick<Access, 'library'>,
	threadId: string,
): Promise<tl.RawInputChannel> {
	const peer = await getPeer(access, threadId);
	if (peer._ !== 'inputPeerChannel') throw new Error('This is not a channel');
	return {
		_: 'inputChannel',
		channelId: peer.channelId,
		accessHash: peer.accessHash,
	};
}

/** Some messages of a chat as they are now, without those no longer there. */
export async function askMessages(
	access: Access,
	threadId: string,
	messageIds: readonly string[],
) {
	const {library, memory} = access;
	const id = messageIds.map(messageId => ({
		_: 'inputMessageID' as const,
		id: getNumber(messageId),
	}));
	const askedAt = performance.now();
	const answer = await library.call(
		isChannelId(threadId)
			? {
					_: 'channels.getMessages',
					channel: await getChannel(access, threadId),
					id,
				}
			: {_: 'messages.getMessages', id},
	);
	if (answer._ === 'messages.messagesNotModified') return [];
	const missing = answer.messages
		.filter(({_: kind}) => kind === 'messageEmpty')
		.map(({id: number}) => number);
	if (missing.length > 0) memory.forget(toChannel(threadId), missing);
	return memory.addMessages(
		{
			...answer,
			// The numbers of small chats are all in the same count
			messages: answer.messages.filter(
				message =>
					message._ !== 'messageEmpty' && getThreadId(message) === threadId,
			),
		},
		askedAt,
	);
}

/** Something that happened because of this app, as if it had come live. */
export function tellLibrary(
	{library}: Pick<Access, 'library'>,
	update: tl.TypeUpdate | tl.mtcute.RawDummyUpdate,
): void {
	const updates = [update];
	library.handleClientUpdate(
		{_: 'updates', updates, users: [], chats: [], date: 0, seq: 0},
		false,
	);
}

/**
 * Telegram counts what happens, for nothing to be missed. What was done from
 * here counts too, and is only told in the answer.
 *
 * @param threadId - Only for channels and big groups, which count on their own
 */
export function noteCount(
	access: Pick<Access, 'library'>,
	{pts, ptsCount}: tl.messages.RawAffectedMessages,
	threadId?: string,
): void {
	const channelId = threadId ? parseMarkedPeerId(Number(threadId))[1] : 0;
	tellLibrary(access, {_: 'mtcute.dummyUpdate', channelId, pts, ptsCount});
}
