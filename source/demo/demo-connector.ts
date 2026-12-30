import {EventEmitter} from 'node:events';
import type {Connector, ConnectorEvents} from '../chat/connector.js';
import type {
	MediaFile,
	Message,
	MessagePage,
	Thread,
	ThreadPage,
} from '../chat/types.js';
import {startDownload, type MediaDownload} from '../media/media-download.js';
import type {Photo, PhotoView} from '../media/photo.js';
import {makePhoto, makeSound, makeWaveform} from './made-up-media.js';

const ANSWER_MS = 1500;
const VOICE_SECONDS = 8;
const ME = 'me';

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
	public readonly folders = [
		{id: 'all', label: 'All'},
		{id: 'requests', label: 'Requests', isRequests: true},
	];

	public readonly settings = [];
	private readonly chats = new Map<string, Chat>();
	private readonly files = new Map<string, () => Promise<Uint8Array>>();
	private readonly timers = new Set<NodeJS.Timeout>();
	private lastId = 0;
	/** When those already there were written, one after the other */
	private clock = Date.now() - 60 * 60_000;

	constructor() {
		super();
		this.files.set('landscape', async () => makePhoto(1200, 800));
		this.files.set('portrait', async () => makePhoto(800, 1200));
		this.files.set('voice', async () => makeSound(VOICE_SECONDS));
		this.addChats();
	}

	public get name() {
		return 'the demo';
	}

	public getUsername(): string {
		return ME;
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
		return [{text: 'Everything here is made up'}];
	}

	public async getThreads(folder: string): Promise<ThreadPage> {
		const threads = [...this.chats.values()]
			.filter(chat => chat.folder === folder)
			.map(chat => this.getThread(chat));
		return {threads, hasMore: false};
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
		this.chats.set(threadId, {...chat, folder: 'all', thread});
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
		const make = this.files.get(ref);
		return startDownload(async function* () {
			if (!make) throw new Error('This is not one of the demo');
			yield await make();
		});
	}

	public getWebAddress() {
		return undefined;
	}

	public async sendText(
		threadId: string,
		text: string,
		replyTo?: Message,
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

	public async sendPhoto(
		threadId: string,
		{data, width, height}: Photo,
		view: PhotoView,
	): Promise<string> {
		const ref = `photo-${this.lastId}`;
		this.files.set(ref, async () => data);
		const media = this.makeMedia(ref, width, height);
		const message = this.add(
			threadId,
			ME,
			view === 'keep'
				? {itemType: 'media', media}
				: {
						itemType: 'view_once',
						viewMode: view,
						mediaKind: 'photo',
						openCount: 0,
					},
		);
		// As a service does; what disappears is shown by the app on its own
		if (view === 'keep') this.emit('message', message);
		this.answer(threadId, 'What a nice photo!');
		return message.id;
	}

	public async sendVideo(): Promise<string> {
		throw new Error('Videos cannot be sent in the demo');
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

	private addChats(): void {
		this.addChat('Ada', 'all');
		this.addOld('Ada', 'Ada', {itemType: 'text', text: 'Look at this view'});
		this.addOld('Ada', 'Ada', {
			itemType: 'media',
			media: this.makeMedia('landscape', 1200, 800),
		});
		this.addOld('Ada', ME, {itemType: 'text', text: 'Wonderful! Where is it?'});
		this.addOld('Ada', 'Ada', {
			itemType: 'voice',
			file: {ref: 'voice'},
			durationMs: VOICE_SECONDS * 1000,
			waveform: makeWaveform(80),
		});

		this.addChat('Book club', 'all', {isGroup: true});
		this.addOld('Book club', 'Grace', {
			itemType: 'link',
			link: {url: 'https://example.com', text: 'The next one: example.com'},
		});
		this.addOld('Book club', 'Alan', {itemType: 'text', text: 'I like it 📚'});

		this.addChat('Alan', 'all');
		this.addOld('Alan', 'Alan', {
			itemType: 'view_once',
			viewMode: 'once',
			mediaKind: 'photo',
			media: this.makeMedia('portrait', 800, 1200),
			openCount: 0,
		});

		this.addChat('Someone new', 'requests', {isRequest: true});
		this.addOld('Someone new', 'Someone new', {
			itemType: 'text',
			text: 'Hi! Can I write to you?',
		});
	}

	private addChat(
		name: string,
		folder: string,
		changes: Partial<Thread> = {},
	): void {
		const names = changes.isGroup ? ['Grace', 'Alan'] : [name];
		this.chats.set(name, {
			folder,
			messages: [],
			thread: {
				id: name,
				title: name,
				users: names.map(id => ({id, username: id, fullName: id})),
				lastActivity: new Date(this.clock),
				unread: true,
				muted: false,
				...changes,
			},
		});
	}

	private addOld(
		threadId: string,
		username: string,
		content: Record<string, unknown>,
	): void {
		this.clock += 60_000;
		this.add(threadId, username, content, new Date(this.clock));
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
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			this.setUnread(threadId, true);
			this.emit(
				'message',
				this.add(threadId, person!.username, {itemType: 'text', text}),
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

	private makeMedia(ref: string, width: number, height: number) {
		const photos = [{ref, width, height}];
		return {id: ref, kind: 'photo' as const, photos, videos: []};
	}
}
