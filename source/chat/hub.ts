import {EventEmitter} from 'node:events';
import type {MediaDownload} from '../media/media-download.js';
import type {MediaToSend, MediaView} from '../media/to-send.js';
import type {AppSetting} from '../utils/app-settings.js';
import type {IncomingCall} from './video-call.js';
import type {
	ConnectionStatus,
	Connector,
	ConnectorEvents,
	Folder,
	MessagePageOptions,
	PageOptions,
	ServiceInfo,
	ServiceReport,
	TextOptions,
} from './connector.js';
import {mapMessage, mapPost, mapThread} from './map-ids.js';
import type {
	Media,
	MediaFile,
	Message,
	MessagePage,
	Post,
	Thread,
	ThreadPage,
} from './types.js';

/** A service that is open */
export type Member = {
	readonly info: ServiceInfo;
	readonly connector: Connector;
};

/** A service that could not be opened, and why */
export type ClosedService = {
	readonly service: ServiceInfo;
	readonly problem: string;
};

export type ServiceFolder = Folder & {readonly service: ServiceInfo};

/** What was found, and the services that did not answer */
export type Found = {
	readonly threads: Thread[];
	readonly missing: readonly ServiceInfo[];
};

type HubEvents = Omit<ConnectorEvents, 'status' | 'problem' | 'incoming'> & {
	incoming: [call: IncomingCall, service: ServiceInfo];
	status: [serviceId: string, ...ConnectorEvents['status']];
	problem: [serviceId: string, ...ConnectorEvents['problem']];
};

/** The first of each list, then the second of each, and so on */
const interleave = <Item>(lists: readonly Item[][]): Item[] =>
	Array.from(
		{length: Math.max(0, ...lists.map(({length}) => length))},
		(_, index) => lists.flatMap(list => list.slice(index, index + 1)),
	).flat();

/**
 * Every open service, as if they were one: this is what the screen talks to.
 *
 * Two services can use the same id for different things. Here each id starts
 * with the service it comes from, as in `telegram:42`: so an answer can only go
 * to the chat it is for. The connectors never see this: they get back their own.
 */
// eslint-disable-next-line unicorn/prefer-event-target -- events with a type
export class Hub extends EventEmitter<HubEvents> {
	public readonly services: readonly ServiceInfo[];
	/** With more than one, the screen says which is which */
	public readonly hasMany: boolean;
	public readonly closed: readonly ClosedService[];
	private readonly members: readonly Member[];
	private readonly ringing = new Map<IncomingCall, ServiceInfo>();
	private currentFolders: readonly ServiceFolder[] = [];

	constructor(
		members: readonly Member[],
		closed: readonly ClosedService[] = [],
	) {
		super();
		this.members = members;
		this.closed = closed;
		this.services = members.map(({info}) => info);
		this.hasMany = members.length > 1;
		this.readFolders();
		for (const member of members) this.listen(member);
	}

	/** They can change: `folders` is emitted when they do. */
	public get folders(): readonly ServiceFolder[] {
		return this.currentFolders;
	}

	/** Says which service something is about, unless there is only one. */
	public sign({name}: ServiceInfo, text: string): string {
		return this.hasMany || this.closed.length > 0 ? `${name}: ${text}` : text;
	}

	public getService(threadId: string): ServiceInfo {
		return this.find(threadId).info;
	}

	public getUsername(threadId: string): string | undefined {
		return this.find(threadId).connector.getUsername();
	}

	public getSettings(): AppSetting[] {
		return this.members.flatMap(({info, connector}) =>
			connector.settings.map(setting => ({
				...setting,
				label: this.sign(info, setting.label),
			})),
		);
	}

	public getReport(): ServiceReport[] {
		return [
			...this.members.flatMap(({connector}) => connector.getReport()),
			...this.closed.map(({service, problem}) => ({
				text: this.sign(service, problem),
				isWarning: true,
			})),
		];
	}

	// The live connection of each service

	public getStatus(serviceId: string): ConnectionStatus {
		return this.getConnector(serviceId).getStatus();
	}

	public getProblem(serviceId: string): string | undefined {
		return this.getConnector(serviceId).getProblem();
	}

	public isLost(serviceId: string): boolean {
		return this.getConnector(serviceId).isLost();
	}

	public async reconnect(serviceId: string): Promise<void> {
		return this.getConnector(serviceId).reconnect();
	}

	public async close(): Promise<void> {
		await Promise.allSettled(
			this.members.map(async ({connector}) => connector.close()),
		);
	}

	/** Each service only counts the requests made to it. */
	public async runInBackground<T>(work: () => Promise<T>): Promise<T> {
		let run = work;
		for (const {connector} of this.members) {
			const inner = run;
			run = async () => connector.runInBackground(inner);
		}

		return run();
	}

	// The chats

	public async getThreads(
		folder: string,
		options: PageOptions & {readonly isNextPage?: boolean},
	): Promise<ThreadPage> {
		const {connector, id, add} = this.find(folder);
		const page = await connector.getThreads(id, options);
		return {
			...page,
			threads: page.threads.map(thread => mapThread(thread, add)),
		};
	}

	/** @param serviceId - where to look, if not everywhere */
	public async searchThreads(
		query: string,
		serviceId?: string,
	): Promise<Found> {
		return this.search(serviceId, async connector =>
			connector.searchThreads(query),
		);
	}

	public async searchPeople(query: string, serviceId?: string): Promise<Found> {
		return this.search(serviceId, async connector =>
			connector.searchPeople(query),
		);
	}

	public async openPerson(personId: string): Promise<Thread> {
		const {connector, id, add} = this.find(personId);
		return mapThread(await connector.openPerson(id), add);
	}

	public async acceptRequest(threadId: string): Promise<void> {
		const {connector, id} = this.find(threadId);
		return connector.acceptRequest(id);
	}

	public getIncomingCall() {
		for (const [plan, service] of this.ringing) {
			if (plan.available)
				return {plan, service: service.name, title: plan.title};
		}

		return undefined;
	}

	public videoCall(threadId: string) {
		const {connector, id} = this.find(threadId);
		return connector.videoCall?.(id);
	}

	public async markAsSeen(
		threadId: string,
		messageId: string,
		isLive: boolean,
	): Promise<void> {
		const {connector, id, remove} = this.find(threadId);
		return connector.markAsSeen(id, remove(messageId), isLive);
	}

	public async markAsUnread(threadId: string): Promise<void> {
		const {connector, id} = this.find(threadId);
		return connector.markAsUnread(id);
	}

	/** Bind the destination once, so a late stop always goes to the same chat. */
	public getTypingHandler(threadId: string) {
		const {connector, id} = this.find(threadId);
		return connector.updateTyping?.bind(connector, id);
	}

	// What is in a chat

	public async getMessages(
		threadId: string,
		options: MessagePageOptions,
	): Promise<MessagePage> {
		const {connector, id, add} = this.find(threadId);
		const {messages, activity, ...page} = await connector.getMessages(
			id,
			options,
		);
		return {
			...page,
			messages: messages.map(message => mapMessage(message, add)),
			activity: activity && mapMessage(activity, add),
		};
	}

	public async getMessage(
		threadId: string,
		messageId: string,
	): Promise<Message | undefined> {
		const {connector, id, add, remove} = this.find(threadId);
		const message = await connector.getMessage(id, remove(messageId));
		return message && mapMessage(message, add);
	}

	public async getPost(postId: string): Promise<Post | undefined> {
		const {connector, id, add} = this.find(postId);
		const post = await connector.getPost(id);
		return post && mapPost(post, add);
	}

	public async markAsOpened(
		threadId: string,
		messageId: string,
		isReplay: boolean,
	): Promise<void> {
		const {connector, id, remove} = this.find(threadId);
		return connector.markAsOpened(id, remove(messageId), isReplay);
	}

	public download(file: MediaFile): MediaDownload {
		const {connector, id} = this.find(file.ref);
		return connector.download({...file, ref: id});
	}

	public getWebAddress(file: MediaFile): string | undefined {
		const {connector, id} = this.find(file.ref);
		return connector.getWebAddress({...file, ref: id});
	}

	// What is sent

	public getMentionUsers(thread: Thread, messages: readonly Message[]) {
		const {connector} = this.find(thread.id);
		const authors = messages
			.filter(message => !message.isOutgoing && message.threadId === thread.id)
			.reverse();
		return connector.getMentionUsers?.(thread.users, authors) ?? thread.users;
	}

	public async sendText(
		threadId: string,
		text: string,
		{sendingId, replyTo, mentions}: TextOptions,
	): Promise<string> {
		const {connector, id, add, remove} = this.find(threadId);
		return add(
			await connector.sendText(id, text, {
				sendingId,
				...(mentions?.length ? {mentions} : {}),
				replyTo: replyTo && mapMessage(replyTo, remove),
			}),
		);
	}

	public getMaxMediaTogether(threadId: string): number {
		return this.find(threadId).connector.maxMediaTogether;
	}

	public getMediaViews(
		threadId: string,
		kind: Media['kind'],
	): readonly MediaView[] {
		const {connector, id} = this.find(threadId);
		return connector.getMediaViews(id, kind);
	}

	public async sendMedia(
		threadId: string,
		media: readonly MediaToSend[],
		view: MediaView,
	): Promise<string[]> {
		const {connector, id, add} = this.find(threadId);
		const ids = await connector.sendMedia(id, media, view);
		return ids.map(id => add(id));
	}

	public async sendReaction(
		threadId: string,
		messageId: string,
		emoji: string,
	): Promise<void> {
		const {connector, id, remove} = this.find(threadId);
		return connector.sendReaction(id, remove(messageId), emoji);
	}

	public async unsend(threadId: string, messageId: string): Promise<void> {
		const {connector, id, remove} = this.find(threadId);
		return connector.unsend(id, remove(messageId));
	}

	private getConnector(serviceId: string): Connector {
		return this.find(`${serviceId}:`).connector;
	}

	/** The service an id comes from, and how that service calls it. */
	private find(id: string) {
		const end = id.indexOf(':') + 1;
		const member = this.members.find(
			({info}) => `${info.id}:` === id.slice(0, end),
		);
		// It would be a mistake of ours: better nothing than the wrong chat
		if (!member) throw new Error('This belongs to no open service');
		return {...member, ...getPrefix(member.info), id: id.slice(end)};
	}

	private async search(
		serviceId: string | undefined,
		ask: (connector: Connector) => Promise<Thread[]>,
	): Promise<Found> {
		const members = this.members.filter(
			({info}) => serviceId === undefined || info.id === serviceId,
		);
		const answers = await Promise.all(
			members.map(async ({info, connector}) => {
				try {
					const threads = await ask(connector);
					const {add} = getPrefix(info);
					return {info, threads: threads.map(thread => mapThread(thread, add))};
				} catch (error) {
					return {info, threads: [], error: error as Error};
				}
			}),
		);
		const refused = answers.filter(({error}) => error !== undefined);
		if (refused.length === answers.length && refused[0]) {
			throw refused[0].error!;
		}

		return {
			threads: interleave(answers.map(({threads}) => threads)),
			missing: refused.map(({info}) => info),
		};
	}

	private readFolders(): void {
		this.currentFolders = this.members.flatMap(({info, connector}) =>
			connector.folders.map(folder => ({
				...folder,
				id: getPrefix(info).add(folder.id),
				service: info,
			})),
		);
	}

	private listen({info, connector}: Member): void {
		const {add} = getPrefix(info);
		const ring = (call: IncomingCall) => {
			if (!call.available || this.ringing.has(call)) return;
			this.ringing.set(call, info);
			call.signal.addEventListener(
				'abort',
				() => {
					this.ringing.delete(call);
					this.emit('incoming', call, info);
				},
				{once: true},
			);
			this.emit('incoming', call, info);
		};

		connector.on('incoming', ring);
		if (connector.incomingCall) ring(connector.incomingCall);
		connector.on('status', (...values) => {
			this.emit('status', info.id, ...values);
		});
		connector.on('problem', text => {
			this.emit('problem', info.id, text);
		});
		connector.on('message', message => {
			this.emit('message', mapMessage(message, add));
		});
		connector.on('activity', activity => {
			this.emit('activity', mapMessage(activity, add));
		});
		connector.on('change', message => {
			this.emit('change', mapMessage(message, add));
		});
		connector.on('typing', event => {
			this.emit('typing', {...event, threadId: add(event.threadId)});
		});
		connector.on('reaction', event => {
			this.emit('reaction', {
				...event,
				threadId: add(event.threadId),
				messageId: add(event.messageId),
			});
		});
		connector.on('seen', ({threadId, messageId}) => {
			this.emit('seen', {
				threadId: add(threadId),
				messageId: add(messageId),
			});
		});
		connector.on('removal', ({threadId, messageIds}) => {
			this.emit('removal', {
				threadId: add(threadId),
				messageIds: messageIds.map(id => add(id)),
			});
		});
		connector.on('thread', thread => {
			this.emit('thread', mapThread(thread, add));
		});
		connector.on('incomplete', threadId => {
			this.emit('incomplete', add(threadId));
		});
		connector.on('folders', () => {
			this.readFolders();
			this.emit('folders');
		});
	}
}

function getPrefix({id}: ServiceInfo) {
	const prefix = `${id}:`;
	return {
		add: (own: string) => `${prefix}${own}`,
		/** What was made here, such as a photo still on its way, has none */
		remove: (shared: string) =>
			shared.startsWith(prefix) ? shared.slice(prefix.length) : shared,
	};
}
