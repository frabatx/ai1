import {EventEmitter} from 'node:events';
import type {
	Connector,
	ConnectorEvents,
	PageOptions,
	ServiceInfo,
} from '../chat/connector.js';
import type {
	MediaFile,
	Message,
	MessagePage,
	Post,
	ShareMessage,
	Thread,
	ThreadPage,
} from '../chat/types.js';
import {startDownload, type MediaDownload} from '../media/media-download.js';
import type {MediaToSend, MediaView} from '../media/to-send.js';
import {makePhoto, makeSound, makeWaveform} from './made-up-media.js';

const ANSWER_MS = 1500;
const MINUTE_MS = 60_000;
const DAY = 24 * 60;
const ME = 'me';

const demo: ServiceInfo = {
	id: 'demo',
	name: 'the demo',
	shortName: 'DM',
	colors: ['#feda75', '#fa7e1e', '#d62976', '#962fbf', '#4f5bd5'],
};

const text = (text: string) => ({itemType: 'text', text});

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
	private readonly openedAt = Date.now();
	private lastId = 0;

	constructor() {
		super();
		this.files.set('landscape', async () => makePhoto(1200, 800));
		this.files.set('portrait', async () => makePhoto(800, 1200));
		this.addChats();
	}

	public get maxMediaTogether() {
		return 1;
	}

	public getService() {
		return demo;
	}

	public getMediaViews(): readonly MediaView[] {
		return ['keep', 'once', 'replayable'];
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

	public async sendMedia(
		threadId: string,
		media: readonly MediaToSend[],
		view: MediaView,
	): Promise<string[]> {
		const messages = media.map(({kind, data, width, height}) => {
			const ref = `sent-${this.lastId}`;
			if (view === 'keep') this.files.set(ref, async () => data);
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

	/** How many minutes ago each thing was written comes before it */
	private addChats(): void {
		this.addChat('Ada', {unread: true, seenAt: this.getTime(26)});
		this.addOld('Ada', 'Ada', 34, text('Look at this view'));
		this.addOld('Ada', 'Ada', 33, this.makePhoto('landscape', 1200, 800));
		this.addOld('Ada', ME, 27, {
			...text('Wonderful! Where is it?'),
			reactions: [{emoji: '😍', senderId: 'Ada'}],
		});
		this.addOld('Ada', 'Ada', 9, text('Two hours from home, above the lake'));
		this.addOld('Ada', 'Ada', 8, this.makeVoice(8));
		this.addOld('Ada', 'Ada', 7, this.makeVoice(5));

		this.addChat('Book club', {unread: true}, ['Grace', 'Alan']);
		this.addOld('Book club', 'Grace', 41, {
			itemType: 'link',
			link: {url: 'https://example.com', text: 'The next one: example.com'},
		});
		this.addOld('Book club', 'Alan', 12, text('I like it 📚'));

		this.addChat('Alan', {unread: true});
		this.addOld('Alan', 'Alan', 15, {
			...this.makePhoto('portrait', 800, 1200),
			itemType: 'view_once',
			viewMode: 'once',
			mediaKind: 'photo',
			openCount: 0,
		});

		this.addChat('Grace');
		this.addOld('Grace', 'Grace', 55, text('Dinner at eight?'));
		this.addOld('Grace', ME, 52, text("Perfect, I'll bring dessert"));
		this.addOld(
			'Grace',
			'Grace',
			50,
			this.makeShare('reel', 'portrait', {
				author: 'the.pastry.corner',
				caption: 'Tiramisu in five minutes, with no eggs and no excuses',
			}),
		);

		this.addChat('Climbing', {}, ['Barbara', 'Edsger']);
		this.addOld('Climbing', 'Barbara', DAY, text('Saturday, if it is sunny'));
		this.addOld('Climbing', 'Edsger', DAY - 2, text('I have the rope'));

		this.addChat('Margaret');
		this.addOld(
			'Margaret',
			'Margaret',
			2 * DAY,
			text('We got the tickets! 🎉'),
		);
		this.addOld(
			'Margaret',
			'Margaret',
			2 * DAY - 1,
			this.makeShare('post', 'landscape', {
				author: 'open.air.concerts',
				caption: 'One night only, at the foot of the mountains',
			}),
		);

		this.addChat('Neighbours', {muted: true}, ['Dennis', 'Radia']);
		this.addOld('Neighbours', 'Radia', 3 * DAY, text('The lift works again'));

		this.addChat('Katherine');
		this.addOld('Katherine', ME, 9 * DAY, text('Happy birthday! 🎂'));
		this.addOld('Katherine', 'Katherine', 9 * DAY - 5, text('Thank you!'));
		this.addOld('Katherine', 'Katherine', 8 * DAY, {
			...this.makeShare('story', 'portrait', {author: ME}),
			text: 'Wow, take me with you!',
		});

		this.addChat('Someone new', {unread: true, isRequest: true});
		this.addOld('Someone new', 'Someone new', 90, text('Can I write to you?'));
	}

	private addChat(
		name: string,
		changes: Partial<Thread> = {},
		members: string[] = [],
	): void {
		const names = members.length > 0 ? members : [name];
		this.chats.set(name, {
			folder: changes.isRequest ? 'requests' : 'all',
			messages: [],
			thread: {
				id: name,
				title: name,
				users: names.map(id => ({id, username: id, fullName: id})),
				lastActivity: this.getTime(0),
				unread: false,
				muted: false,
				isGroup: members.length > 0,
				...changes,
			},
		});
	}

	private addOld(
		threadId: string,
		username: string,
		minutesAgo: number,
		content: Record<string, unknown>,
	): void {
		this.add(threadId, username, content, this.getTime(minutesAgo));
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

	private getTime(minutesAgo: number): Date {
		return new Date(this.openedAt - minutesAgo * MINUTE_MS);
	}

	private makePhoto(ref: string, width: number, height: number) {
		const photos = [{ref, width, height}];
		return {
			itemType: 'media',
			media: {id: ref, kind: 'photo', photos, videos: []},
		};
	}

	private makeShare(
		shareKind: ShareMessage['shareKind'],
		ref: string,
		post: Pick<Post, 'author' | 'caption'>,
	) {
		const [width, height] = ref === 'portrait' ? [800, 1200] : [1200, 800];
		const {media} = this.makePhoto(ref, width, height);
		return {
			itemType: 'share',
			shareKind,
			post: {id: ref, likeCount: 12, commentCount: 3, items: [media], ...post},
		};
	}

	private makeVoice(seconds: number) {
		const ref = `voice-${seconds}`;
		this.files.set(ref, async () => makeSound(seconds));
		return {
			itemType: 'voice',
			file: {ref},
			durationMs: seconds * 1000,
			waveform: makeWaveform(seconds * 10),
		};
	}
}
