import type {PeersIndex, tl} from '@mtcute/core';
import type {ConnectorEvents} from '../../chat/connector.js';
import type {Message, Thread} from '../../chat/types.js';
import {withOpenCount} from '../../chat/view-once.js';
import {ARCHIVE, type ChatGroup} from './chats.js';
import type {Memory} from './memory.js';
import {parseReactions, toHeard, toMessageId} from './message-parser.js';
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
			case 'updateNewMessage':
			case 'updateNewChannelMessage': {
				this.receive(update.message);
				break;
			}

			case 'updateEditMessage':
			case 'updateEditChannelMessage': {
				const message = this.options.memory.addMessage(update.message);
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
				this.noteOpened(this.options.memory.findByNumbers(update.messages));
				break;
			}

			case 'updateChannelReadMessagesContents': {
				const threadId = toChannelId(update.channelId);
				this.noteOpened(
					update.messages
						.map(number =>
							this.options.memory.getMessage(toMessageId(threadId, number)),
						)
						.filter(message => message !== undefined),
				);
				break;
			}

			case 'updateDeleteMessages': {
				const gone = this.options.memory.findByNumbers(update.messages);
				for (const threadId of new Set(gone.map(one => one.threadId))) {
					this.remove(
						threadId,
						gone.filter(one => one.threadId === threadId).map(({id}) => id),
					);
				}

				break;
			}

			case 'updateDeleteChannelMessages': {
				const threadId = toChannelId(update.channelId);
				this.remove(
					threadId,
					update.messages.map(number => toMessageId(threadId, number)),
				);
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
		for (const id of memory.people.learn(peers)) {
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

	public remove(threadId: string, messageIds: readonly string[]): void {
		const {memory, emit} = this.options;
		memory.forgetMessages(threadId, messageIds);
		emit('removal', {threadId, messageIds});
		this.tellThread(threadId);
	}

	/** What happens to a chat, and not to what is written in it */
	private handleChat(update: tl.TypeUpdate): void {
		const {memory, emit} = this.options;
		switch (update._) {
			case 'updateReadHistoryInbox': {
				this.changeChat(toId(update.peer), {
					readByMe: update.maxId,
					unreadCount: update.stillUnreadCount,
				});
				break;
			}

			case 'updateReadChannelInbox': {
				this.changeChat(toChannelId(update.channelId), {
					readByMe: update.maxId,
					unreadCount: update.stillUnreadCount,
				});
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

	private replace(message: Message): void {
		this.options.memory.replaceMessage(message);
		this.options.emit('change', message);
	}

	private changeReactions({
		peer,
		msgId,
		reactions,
	}: tl.RawUpdateMessageReactions): void {
		const {memory} = this.options;
		const message = memory.getMessage(toMessageId(toId(peer), msgId));
		if (!message) return;
		this.replace({
			...message,
			reactions: parseReactions(
				reactions,
				memory.people.getSelfId() ?? '',
				message.reactions,
			),
		});
	}

	/** From another device: what can be opened once is over, a voice was heard. */
	private noteOpened(messages: readonly Message[]): void {
		for (const message of messages) {
			if (message.isOutgoing) continue;
			if (message.itemType === 'voice' && message.isUnheard) {
				this.replace(toHeard(message));
			} else if (message.itemType === 'view_once' && !message.isOver) {
				this.replace(withOpenCount(message, 1));
			}
		}
	}

	private noteSeen(threadId: string, number: number): void {
		const {memory, emit} = this.options;
		memory.chats.change(threadId, {readByOthers: number});
		// In a group it says that someone has read, but not who
		const {kind} = memory.people.get(threadId) ?? {};
		if (kind !== 'person' && kind !== 'bot') return;
		const seen = memory.getLatest(threadId, number);
		if (seen) emit('seen', {threadId, messageId: seen.id});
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
