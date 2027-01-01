import {EventEmitter} from 'node:events';
import type {VideoCall} from '../chat/video-call.js';
import type {
	Connector,
	ConnectorEvents,
	Folder,
	PageOptions,
	TextOptions,
} from '../chat/connector.js';
import type {
	MediaFile,
	Message,
	MessagePage,
	Thread,
	ThreadPage,
} from '../chat/types.js';
import {startDownload, type MediaDownload} from '../media/media-download.js';
import type {MediaToSend, MediaView} from '../media/to-send.js';
import {
	whatsapp,
	sharesTyping,
	whatsappSettings,
} from '../connectors/whatsapp/settings.js';
import {ME, type MadeUpChat} from './made-up-chats.js';
import {makeFile} from './made-up-media.js';

const ANSWER_MS = 1500;
const MINUTE_MS = 60_000;
const ALL = 'all';
const REQUESTS = 'requests';

type Chat = {
	readonly folder: string;
	readonly thread: Thread;
	readonly messages: Message[];
};

/**
 * A messaging service where everyone is made up and nothing leaves the computer,
 * to try the screen. It is also the shortest example of a connector.
 */
export class DemoConnector
	// eslint-disable-next-line unicorn/prefer-event-target
	extends EventEmitter<ConnectorEvents>
	implements Connector
{
	public readonly folders: readonly Folder[];
	public readonly settings: Connector['settings'];
	public readonly updateTyping?: Connector['updateTyping'];
	private readonly name: string;
	private readonly chats = new Map<string, Chat>();
	private readonly sent = new Map<string, Uint8Array>();
	private readonly timers = new Set<NodeJS.Timeout>();
	private readonly openedAt = Date.now();
	private lastId = 0;

	constructor(name: string, chats: readonly MadeUpChat[]) {
		super();
		this.name = name;
		this.settings = name === whatsapp.name ? whatsappSettings : [];
		if (name === whatsapp.name) {
			this.updateTyping = async (_id, action) =>
				action === 'subscribe' || sharesTyping();
		}

		this.folders = [
			{id: ALL, label: 'Chats'},
			...(chats.some(({isRequest}) => isRequest)
				? [{id: REQUESTS, label: 'Requests', isRequests: true}]
				: []),
		];
		for (const chat of chats) this.addChat(chat);
	}

	public get maxMediaTogether() {
		return 1;
	}

	public getMediaViews(): readonly MediaView[] {
		return ['keep', 'once', 'replayable'];
	}

	public getUsername(): string {
		return ME;
	}

	public videoCall(): VideoCall {
		return {
			kind: 'native',
			simulated: true,
			async start(context) {
				context.controls(async () => {});
				context.status('Connected');
				const pixels = new Uint8Array(64 * 48 * 1.5).fill(128);
				let phase = 0;
				const draw = () => {
					for (let i = 0; i < 64 * 48; i++)
						pixels[i] = 32 + (((i % 64) + phase) % 64) * 3;
					phase++;
					context.picture({pixels, width: 64, height: 48, rotation: 0});
				};

				draw();
				const timer = setInterval(draw, 200);
				context.signal.addEventListener(
					'abort',
					() => {
						clearInterval(timer);
					},
					{once: true},
				);
			},
		};
	}

	public getStatus() {
		return 'connected' as const;
	}

	public getProblem() {
		return undefined;
	}

	public isLost(): boolean {
		return false;
	}

	public async reconnect(): Promise<void> {
		// It never drops
	}

	public async close(): Promise<void> {
		for (const timer of this.timers) clearTimeout(timer);
	}

	public async runInBackground<T>(work: () => Promise<T>): Promise<T> {
		return work();
	}

	public getReport() {
		return [{text: `${this.name}: everything here is made up`}];
	}

	public async getThreads(
		folder: string,
		{limit, isNextPage = false}: PageOptions & {readonly isNextPage?: boolean},
	): Promise<ThreadPage> {
		const threads = [...this.chats.values()]
			.filter(chat => chat.folder === folder)
			.map(chat => this.getThread(chat))
			.sort((a, b) => b.lastActivity.getTime() - a.lastActivity.getTime());
		// The first page has them all: there are only a few
		return {threads: isNextPage ? [] : threads.slice(0, limit), hasMore: false};
	}

	public async searchThreads(query: string): Promise<Thread[]> {
		return [...this.chats.values()]
			.map(chat => this.getThread(chat))
			.filter(({title}) => title.toLowerCase().includes(query.toLowerCase()));
	}

	public async searchPeople(query: string): Promise<Thread[]> {
		const people = await this.searchThreads(query);
		return people
			.filter(({isGroup}) => !isGroup)
			.map(thread => ({
				...thread,
				id: `person_${thread.id}`,
				personId: thread.id,
			}));
	}

	public async openPerson(personId: string): Promise<Thread> {
		return this.getThread(this.getChat(personId));
	}

	public async acceptRequest(threadId: string): Promise<void> {
		const chat = this.getChat(threadId);
		const thread = {...chat.thread, isRequest: false};
		this.chats.set(threadId, {...chat, folder: ALL, thread});
	}

	public async markAsSeen(threadId: string): Promise<void> {
		this.setUnread(threadId, false);
	}

	public async markAsUnread(threadId: string): Promise<void> {
		this.setUnread(threadId, true);
	}

	public async getMessages(threadId: string): Promise<MessagePage> {
		return {messages: [...this.getChat(threadId).messages], cursor: undefined};
	}

	public async getMessage(
		threadId: string,
		messageId: string,
	): Promise<Message | undefined> {
		return this.getChat(threadId).messages.find(({id}) => id === messageId);
	}

	public async getPost() {
		return undefined;
	}

	public async markAsOpened(
		threadId: string,
		messageId: string,
		isReplay: boolean,
	): Promise<void> {
		this.change(threadId, messageId, message =>
			message.itemType === 'view_once'
				? {...message, openCount: isReplay ? 2 : 1, isOver: true}
				: message,
		);
	}

	public download({ref}: MediaFile): MediaDownload {
		const sent = this.sent.get(ref);
		return startDownload(async function* () {
			yield sent ?? (await makeFile(ref));
		});
	}

	public getWebAddress() {
		return undefined;
	}

	public async sendText(
		threadId: string,
		text: string,
		{replyTo}: TextOptions,
	): Promise<string> {
		const {id} = this.add(threadId, ME, {
			itemType: 'text',
			text,
			repliedTo: replyTo && {
				id: replyTo.id,
				userId: replyTo.userId,
				username: replyTo.username,
				itemType: replyTo.itemType,
				text: replyTo.itemType === 'text' ? replyTo.text : undefined,
			},
		});
		this.answer(threadId, `You wrote "${text}"`);
		return id;
	}

	public async sendMedia(
		threadId: string,
		media: readonly MediaToSend[],
		view: MediaView,
	): Promise<string[]> {
		const messages = media.map(({kind, data, width, height}) => {
			const ref = `sent-${this.lastId}`;
			if (view === 'keep') this.sent.set(ref, data);
			const files = [{ref, width, height}];
			return this.add(
				threadId,
				ME,
				view === 'keep'
					? {
							itemType: 'media',
							media: {
								id: ref,
								kind,
								photos: kind === 'photo' ? files : [],
								videos: kind === 'video' ? files : [],
							},
						}
					: {
							itemType: 'view_once',
							viewMode: view,
							mediaKind: kind,
							openCount: 0,
						},
			);
		});
		// As a service does; what disappears is shown by the app on its own
		if (view === 'keep') {
			for (const message of messages) this.emit('message', message);
		}

		this.answer(threadId, 'How nice!');
		return messages.map(({id}) => id);
	}

	public async sendReaction(
		threadId: string,
		messageId: string,
		emoji: string,
	): Promise<void> {
		this.change(threadId, messageId, message => ({
			...message,
			reactions: [...(message.reactions ?? []), {emoji, senderId: ME}],
		}));
		this.emit('reaction', {threadId, messageId, emoji, senderId: ME});
	}

	public async unsend(threadId: string, messageId: string): Promise<void> {
		const {messages} = this.getChat(threadId);
		const index = messages.findIndex(({id}) => id === messageId);
		if (index !== -1) messages.splice(index, 1);
	}

	private addChat({name, members = [name], lines, ...state}: MadeUpChat): void {
		const {isRequest = false, isUnread = false, isMuted = false} = state;
		this.chats.set(name, {
			folder: isRequest ? REQUESTS : ALL,
			messages: [],
			thread: {
				id: name,
				title: name,
				users: members.map(id => ({id, username: id, fullName: id})),
				lastActivity: this.getTime(0),
				unread: isUnread,
				muted: isMuted,
				isGroup: members.length > 1,
				isRequest,
				seenAt:
					state.seenMinutesAgo === undefined
						? undefined
						: this.getTime(state.seenMinutesAgo),
			},
		});
		for (const [username, minutesAgo, content] of lines) {
			this.add(name, username, content, this.getTime(minutesAgo));
		}
	}

	private add(
		threadId: string,
		username: string,
		content: Record<string, unknown>,
		timestamp = new Date(),
	): Message {
		const message = {
			id: String(++this.lastId),
			threadId,
			userId: username,
			username,
			isOutgoing: username === ME,
			timestamp,
			...content,
		} as unknown as Message;
		this.getChat(threadId).messages.push(message);
		return message;
	}

	private answer(threadId: string, text: string): void {
		const [person] = this.getChat(threadId).thread.users;
		if (!person) return;
		this.emit('typing', {
			threadId,
			userId: person.id,
			username: person.username,
			isTyping: true,
		});
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			this.setUnread(threadId, true);
			this.emit(
				'message',
				this.add(threadId, person.username, {itemType: 'text', text}),
			);
		}, ANSWER_MS);
		this.timers.add(timer);
	}

	private change(
		threadId: string,
		messageId: string,
		update: (message: Message) => Message,
	): void {
		const {messages} = this.getChat(threadId);
		const index = messages.findIndex(({id}) => id === messageId);
		if (index !== -1) messages[index] = update(messages[index]!);
	}

	private getChat(threadId: string): Chat {
		const chat = this.chats.get(threadId);
		if (!chat) throw new Error('There is no such chat');
		return chat;
	}

	private getThread({thread, messages}: Chat): Thread {
		const lastMessage = messages.at(-1);
		return {
			...thread,
			lastMessage,
			lastActivity: lastMessage?.timestamp ?? thread.lastActivity,
		};
	}

	private setUnread(threadId: string, unread: boolean): void {
		const chat = this.getChat(threadId);
		this.chats.set(threadId, {...chat, thread: {...chat.thread, unread}});
	}

	private getTime(minutesAgo: number): Date {
		return new Date(this.openedAt - minutesAgo * MINUTE_MS);
	}
}
