import type {PeersIndex, tl} from '@mtcute/core';
import type {ConnectorEvents} from '../../chat/connector.js';
import type {Thread} from '../../chat/types.js';
import {ARCHIVE, type ChatGroup} from './chats.js';
import {toChannel, type Memory} from './memory.js';
import {parseReactions, toOpened} from './message-parser.js';
import type {FoldersUpdate} from './folders.js';
import {toChannelId, toId} from './people.js';

type LiveOptions = {
	readonly memory: Memory;
	/** A chat as the list on screen shows it */
	readonly toThread: (id: string) => Thread;
	readonly emit: <Name extends keyof ConnectorEvents>(
		name: Name,
		...values: ConnectorEvents[Name]
	) => unknown;
	/** Which message became what was sent with a number made here */
	readonly onSent: (randomId: string, number: number) => void;
	/** The user changed the folders on another device */
	readonly onFolders: (update: FoldersUpdate) => void;
};

/** Tells the screen what happens, once and in order as the library gives it. */
export class LiveUpdates {
	private readonly options: LiveOptions;

	constructor(options: LiveOptions) {
		this.options = options;
	}

	public handle(update: tl.TypeUpdate, {users, chats}: PeersIndex): void {
		this.learn({users: users.values(), chats: chats.values()});
		switch (update._) {
			case 'updateUserTyping':
			case 'updateChatUserTyping':
			case 'updateChannelUserTyping': {
				const {people} = this.options.memory;
				const userId =
					update._ === 'updateUserTyping'
						? String(update.userId)
						: toId(update.fromId);
				if (userId === people.getSelfId()) break;
				const threadId =
					update._ === 'updateUserTyping'
						? userId
						: update._ === 'updateChatUserTyping'
							? toId({_: 'peerChat', chatId: update.chatId})
							: toChannelId(update.channelId);
				this.options.emit('typing', {
					threadId,
					userId,
					username: people.get(userId)?.name,
					isTyping: update.action._ === 'sendMessageTypingAction',
				});
				break;
			}

			case 'updateNewMessage':
			case 'updateNewChannelMessage': {
				this.receive(update.message);
				break;
			}

			case 'updateEditMessage':
			case 'updateEditChannelMessage': {
				const message = this.options.memory.editMessage(update.message);
				if (message) this.options.emit('change', message);
				break;
			}

			case 'updateMessageID': {
				this.options.onSent(update.randomId.toString(), update.id);
				break;
			}

			case 'updateMessageReactions': {
				this.changeReactions(update);
				break;
			}

			case 'updateReadMessagesContents': {
				this.changeMessages(undefined, update.messages, toOpened);
				break;
			}

			case 'updateChannelReadMessagesContents': {
				const channel = toChannelId(update.channelId);
				this.changeMessages(channel, update.messages, toOpened);
				break;
			}

			case 'updateDeleteMessages': {
				this.remove(undefined, update.messages);
				break;
			}

			case 'updateDeleteChannelMessages': {
				this.remove(toChannelId(update.channelId), update.messages);
				break;
			}

			case 'updateReadHistoryOutbox': {
				this.noteSeen(toId(update.peer), update.maxId);
				break;
			}

			default: {
				this.handleChat(update);
			}
		}
	}

	/** Chats that come with news, or on their own when too much was missed. */
	public learn(peers: Parameters<Memory['people']['learn']>[0]): void {
		const {memory, emit} = this.options;
		for (const id of memory.people.learn(peers, performance.now())) {
			if (!memory.chats.has(id)) continue;
			// The list no longer has it
			if (memory.people.get(id)?.isLeft) emit('incomplete', id);
			else this.tellThread(id);
		}
	}

	public tellThread(id: string): void {
		const {memory, emit, toThread} = this.options;
		if (memory.chats.has(id)) emit('thread', toThread(id));
	}

	/** @param channel - Missing when the numbers are of any other chat */
	public remove(channel: string | undefined, numbers: readonly number[]): void {
		const {memory, emit} = this.options;
		for (const event of memory.forget(channel, numbers)) {
			emit('removal', event);
			this.tellThread(event.threadId);
		}
	}

	/** What happens to a chat, and not to what is written in it */
	private handleChat(update: tl.TypeUpdate): void {
		const {memory, emit} = this.options;
		switch (update._) {
			case 'updateReadHistoryInbox': {
				this.noteRead(toId(update.peer), update);
				break;
			}

			case 'updateReadChannelInbox': {
				this.noteRead(toChannelId(update.channelId), update);
				break;
			}

			case 'updateDialogUnreadMark': {
				if (update.peer._ !== 'dialogPeer') break;
				this.changeChat(toId(update.peer.peer), {
					isMarkedUnread: update.unread === true,
				});
				break;
			}

			case 'updateDialogPinned': {
				if (update.peer._ !== 'dialogPeer') break;
				this.changeChat(toId(update.peer.peer), {
					isPinned: update.pinned === true,
				});
				break;
			}

			case 'updatePinnedDialogs': {
				this.changePinned(update);
				break;
			}

			case 'updateNotifySettings': {
				this.changeMuted(update);
				break;
			}

			case 'updateFolderPeers': {
				for (const {peer, folderId} of update.folderPeers) {
					const id = toId(peer);
					memory.chats.change(id, {isArchived: folderId === ARCHIVE});
					emit('incomplete', id);
				}

				break;
			}

			case 'updateDialogFilter':
			case 'updateDialogFilterOrder':
			case 'updateDialogFilters': {
				this.options.onFolders(update);
				break;
			}

			case 'updateUserName': {
				memory.people.rename(update);
				this.tellThread(String(update.userId));
				break;
			}

			default:
			// Nothing that this app shows
		}
	}

	private receive(raw: tl.TypeMessage): void {
		const {memory, emit} = this.options;
		const message = memory.addMessage(raw);
		if (!message) return;
		memory.chats.receive(message);
		emit('message', message);
	}

	private changeMessages(...change: Parameters<Memory['change']>): void {
		for (const message of this.options.memory.change(...change)) {
			this.options.emit('change', message);
		}
	}

	private changeReactions({
		peer,
		msgId,
		reactions,
	}: tl.RawUpdateMessageReactions): void {
		const selfId = this.options.memory.people.getSelfId() ?? '';
		this.changeMessages(toChannel(toId(peer)), [msgId], message => ({
			...message,
			reactions: parseReactions(reactions, selfId, message.reactions),
		}));
	}

	private noteSeen(threadId: string, number: number): void {
		const {memory, emit} = this.options;
		const readByOthers = memory.chats.noteSeen(threadId, number);
		// In a group it says that someone has read, but not who
		const {kind} = memory.people.get(threadId) ?? {};
		if (kind !== 'person' && kind !== 'bot') return;
		const seen = memory.getLatest(threadId, readByOthers);
		if (seen) emit('seen', {threadId, messageId: seen.id});
	}

	private noteRead(
		id: string,
		{
			maxId,
			stillUnreadCount,
		}: Pick<tl.RawUpdateReadHistoryInbox, 'maxId' | 'stillUnreadCount'>,
	): void {
		const {chats} = this.options.memory;
		if (chats.readElsewhere(id, maxId, stillUnreadCount)) this.tellThread(id);
	}

	private changeChat(
		id: string,
		changes: Parameters<Memory['chats']['change']>[1],
	): void {
		if (this.options.memory.chats.change(id, changes)) this.tellThread(id);
	}

	private changePinned({folderId, order}: tl.RawUpdatePinnedDialogs): void {
		const {chats} = this.options.memory;
		const ids = chats
			.getIds()
			.filter(id => chats.isArchived(id) === (folderId === ARCHIVE));
		if (!order) {
			// Something changed, without saying what
			if (ids[0]) this.options.emit('incomplete', ids[0]);
			return;
		}

		const pinned = new Set(
			order.flatMap(one => (one._ === 'dialogPeer' ? [toId(one.peer)] : [])),
		);
		for (const id of ids) {
			if (chats.isPinned(id) !== pinned.has(id)) {
				this.changeChat(id, {isPinned: pinned.has(id)});
			}
		}
	}

	private changeMuted({
		peer,
		notifySettings: {muteUntil},
	}: tl.RawUpdateNotifySettings): void {
		const {chats} = this.options.memory;
		const groups: Partial<Record<tl.TypeNotifyPeer['_'], ChatGroup>> = {
			notifyUsers: 'people',
			notifyChats: 'groups',
			notifyBroadcasts: 'channels',
		};
		if (peer._ === 'notifyPeer') {
			this.changeChat(toId(peer.peer), {mutedUntil: muteUntil});
			return;
		}

		const group = groups[peer._];
		if (!group) return;
		const wasMuted = new Set(chats.getIds().filter(id => chats.isMuted(id)));
		chats.muteGroup(group, muteUntil);
		for (const id of chats.getIds()) {
			if (chats.isMuted(id) !== wasMuted.has(id)) this.tellThread(id);
		}
	}
}
