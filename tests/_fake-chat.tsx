/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Buffer} from 'node:buffer';
import {EventEmitter} from 'node:events';
import {stripVTControlCharacters} from 'node:util';
import React from 'react';
import type {ExecutionContext} from 'ava';
import {render} from 'ink-testing-library';
import {InkPictureProvider} from 'ink-picture';
import type {
	ConnectionStatus,
	Connector,
	ConnectorEvents,
	Folder,
	MessagePageOptions,
	ServiceInfo,
	TextOptions,
} from '../source/chat/connector.js';
import type {
	MediaFile,
	Message,
	MessagePage,
	Thread,
	ThreadPage,
	ViewOnceMessage,
} from '../source/chat/types.js';
import type {ClipboardContent} from '../source/media/clipboard.js';
import {startDownload} from '../source/media/media-download.js';
import type {MediaToSend, MediaView} from '../source/media/to-send.js';
import type {startPlayback} from '../source/media/video-player.js';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {default: ChatView} = await import('../source/ui/views/chat-view.js');
const {HubContext} = await import('../source/ui/context/hub-context.js');
const {Hub} = await import('../source/chat/hub.js');
const {MouseProvider} = await import('../source/ui/context/mouse-context.js');
const {ConfigManager} = await import('../source/config.js');

// The chat screen with a made-up service behind it

export const setVimKeys = async (vimKeys: boolean) => {
	await ConfigManager.getInstance().set('chat.vimKeys', vimKeys);
};

export const ENTER = '\r';
export const ESCAPE = '\u001B';
export const TAB = '\t';
export const UP = '\u001B[A';
export const DOWN = '\u001B[B';
export const RIGHT = '\u001B[C';
export const LEFT = '\u001B[D';
export const PASTE = '\u0016';
export const paste = (text: string) => `\u001B[200~${text}\u001B[201~`;
export const FOCUS_IN = '\u001B[I';
export const FOCUS_OUT = '\u001B[O';
export const MOUSE_MOVE = '\u001B[<35;12;8M';

export const delay = async (ms: number) =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

// Chats labelled "Today" must stay on the current day just after midnight.
let clock = Math.max(Date.now() - 3_600_000, new Date().setHours(0, 0, 0, 0));
const getNextTime = () => {
	clock += 1000;
	return new Date(clock);
};

export const makeMessage = (
	threadId: string,
	text: string,
	isOutgoing = false,
): Message => ({
	id: `${threadId}:${text}`,
	threadId,
	text,
	isOutgoing,
	itemType: 'text',
	timestamp: getNextTime(),
	userId: isOutgoing ? 'me' : threadId,
	username: isOutgoing ? 'me' : threadId,
});

/** A like: only the list shows it */
export const makeLike = (threadId: string, name = 'like'): Message => ({
	id: `${threadId}:${name}`,
	threadId,
	text: 'Liked a message',
	isOutgoing: false,
	itemType: 'placeholder',
	timestamp: getNextTime(),
	userId: threadId,
	username: threadId,
	isHidden: true,
});

/** Something that ends when the test says so */
export const makeGate = () => {
	let open = () => {};
	const gate = new Promise<void>(resolve => {
		open = resolve;
	});
	return {gate, open};
};

/** What the library throws while the network is down */
export const makeNetworkError = () => {
	const cause = Object.assign(
		new Error('getaddrinfo ENOTFOUND i.instagram.com'),
		{code: 'ENOTFOUND'},
	);
	return Object.assign(new Error(String(cause), {cause}), {
		name: 'RequestError',
	});
};

export const makeThread = (
	id: string,
	changes: Partial<Thread> = {},
): Thread => ({
	id,
	title: id,
	users: [{id, username: id, fullName: id}],
	lastMessage: makeMessage(id, `hello from ${id}`),
	lastActivity: new Date(clock),
	unread: true,
	muted: false,
	...changes,
});

/** A busy computer can take a few seconds to draw a screen */
const MAX_WAIT_MS = 10_000;
/** A pause that ends later than this means that there is something else to do */
const LATE_MS = 25;
/** Messages at the bottom do not stay there for long */
const MAX_SETTLE_MS = 1000;

/** Waits, and a bit more if the app had no time for what it has to do */
const settle = async (ms: number) => {
	const end = performance.now() + MAX_SETTLE_MS;
	let start: number;
	do {
		start = performance.now();
		// eslint-disable-next-line no-await-in-loop -- one pause after the other
		await delay(ms);
	} while (performance.now() - start > ms + LATE_MS && start < end);
};

/** Each time some sound starts: nothing is heard for real */
type Sound = Parameters<typeof startPlayback>[0] & {isStopped: boolean};

export const makeInfo = (
	name: string,
	shortName = name.slice(0, 2).toUpperCase(),
): ServiceInfo => ({
	id: name.toLowerCase(),
	name,
	shortName,
	colors: ['#ff0000', '#0000ff'],
});

/** The chats of one service, as the screen sees them */
export const makeHub = (connector: Connector, info = makeInfo('Service')) =>
	new Hub([{info, connector}]);

type Call = [name: string, ...arguments_: string[]];

export class FakeConnector
	// eslint-disable-next-line unicorn/prefer-event-target
	extends EventEmitter<ConnectorEvents>
	implements Connector
{
	folders: readonly Folder[] = [
		{id: 'primary', label: 'Primary'},
		{id: 'general', label: 'General'},
		{id: 'requests', label: 'Requests', isRequests: true},
	];

	readonly settings = [];
	incomingCall?: Connector['incomingCall'];
	videoCall?: Connector['videoCall'];
	updateTyping?: Connector['updateTyping'];
	maxMediaTogether = 1;
	calls: Call[] = [];
	/** Of each text, in the order they came */
	sendingIds: string[] = [];
	textOptions: TextOptions[] = [];
	threads: Record<string, Thread[]> = {primary: [], general: [], requests: []};
	messages: Record<string, Message[]> = {};
	/** Chats whose messages come only when this is resolved */
	delays: Record<string, Promise<void>> = {};
	/** The list and the receipts take until these are resolved */
	listDelay: Promise<void> | undefined;
	seenDelay: Promise<void> | undefined;
	/** Asking again for one message takes until this is resolved */
	messageDelay: Promise<void> | undefined;
	unreadDelay: Promise<void> | undefined;
	/** Receipts of these chats end when the test says so */
	seenDelays: Record<string, Promise<void>> = {};
	sendProblem: Error | undefined;
	/** What the others did last in a chat without writing */
	activities: Record<string, Message> = {};
	/** The live connection could not be opened: the app has to try again */
	isConnectionLost = false;
	status: ConnectionStatus = 'connected';
	/** Why nothing can be loaded or marked */
	problem: Error | undefined;
	/** Photos and videos take until this is resolved */
	mediaDelay: Promise<void> | undefined;
	found: Thread[] = [];
	/** The tests never read the real one */
	clipboard: ClipboardContent | Promise<ClipboardContent> = {};
	messageRequests = 0;
	listRequests = 0;
	sounds: Sound[] = [];
	/** The page before the one that opens */
	older: Message[] = [];

	changeFolders(folders: readonly Folder[]) {
		this.folders = folders;
		this.emit('folders');
	}

	setTyping(
		threadId: string,
		isTyping: boolean,
		userId = threadId,
		username?: string,
	) {
		this.emit('typing', {threadId, userId, username, isTyping});
	}

	/** A message that arrives while the app is open */
	receive(message: Message) {
		this.messages[message.threadId]?.push(message);
		this.emit('message', message);
	}

	retract({threadId, id}: Message) {
		this.messages[threadId] = (this.messages[threadId] ?? []).filter(
			message => message.id !== id,
		);
		this.emit('removal', {threadId, messageIds: [id]});
	}

	readonly playVoice: typeof startPlayback = options => {
		const sound = {...options, isStopped: false};
		this.sounds.push(sound);
		return () => {
			sound.isStopped = true;
		};
	};

	names() {
		return this.calls.map(call => call.join(' '));
	}

	/** Receipts leave after a while, longer on a busy computer */
	async waitForCall(name: string, count = 1) {
		const isThere = () =>
			this.names().filter(call => call.startsWith(name)).length >= count;
		const end = performance.now() + MAX_WAIT_MS;
		while (!isThere() && performance.now() < end) {
			// eslint-disable-next-line no-await-in-loop -- polling
			await delay(30);
		}

		if (!isThere()) {
			throw new Error(`"${name}" never came: ${this.names().join(', ')}`);
		}

		// Enough for it to be answered, and shown
		await settle(100);
	}

	getProblem() {
		return undefined;
	}

	getStatus() {
		return this.status;
	}

	isLost() {
		return this.isConnectionLost;
	}

	setStatus(status: ConnectionStatus, reason?: string) {
		this.status = status;
		this.emit('status', status, reason);
	}

	getMediaViews(): readonly MediaView[] {
		return ['keep', 'once', 'replayable'];
	}

	getUsername() {
		return 'me';
	}

	getReport() {
		return [{text: 'All is well'}];
	}

	async runInBackground<T>(work: () => Promise<T>) {
		return work();
	}

	async reconnect() {
		this.calls.push(['reconnect']);
	}

	async getThreads(folder: string): Promise<ThreadPage> {
		this.listRequests++;
		// As it was when it was asked
		const threads = this.threads[folder]!;
		await this.listDelay;
		if (this.problem) throw this.problem;
		return {threads, hasMore: false};
	}

	async getMessages(
		threadId: string,
		{cursor}: MessagePageOptions,
	): Promise<MessagePage> {
		if (cursor) {
			this.calls.push(['older', threadId]);
			return {messages: this.older, cursor: undefined};
		}

		this.messageRequests++;
		// As they were when they were asked
		const messages = this.messages[threadId] ?? [];
		await this.delays[threadId];
		if (this.problem) throw this.problem;
		return {
			activity: this.activities[threadId],
			messages,
			cursor: this.older.length > 0 ? 'older' : undefined,
		};
	}

	async searchPeople() {
		return this.found;
	}

	async searchThreads(query: string) {
		this.calls.push(['search', query]);
		await delay(200);
		return this.found;
	}

	async openPerson(personId: string) {
		this.calls.push(['person', personId]);
		return makeThread(personId, {unread: false});
	}

	async markAsSeen(threadId: string, messageId: string) {
		this.calls.push(['seen', threadId, messageId]);
		await (this.seenDelays[threadId] ?? this.seenDelay);
		if (this.problem) throw this.problem;
	}

	async markAsUnread(threadId: string) {
		if (this.problem) throw this.problem;
		this.calls.push(['unread', threadId]);
		await this.unreadDelay;
	}

	async sendText(threadId: string, text: string, options: TextOptions) {
		this.textOptions.push(options);
		const {replyTo, sendingId} = options;
		this.sendingIds.push(sendingId);
		this.calls.push(
			replyTo
				? ['reply', threadId, text, replyTo.id]
				: ['send', threadId, text],
		);
		await delay(100);
		if (this.sendProblem) throw this.sendProblem;
		return `sent:${text}`;
	}

	async sendReaction(threadId: string, messageId: string, emoji: string) {
		this.calls.push(['react', threadId, messageId, emoji]);
	}

	async sendMedia(
		threadId: string,
		media: readonly MediaToSend[],
		view: MediaView,
	) {
		const names = media.map(({width, height}) => `${width}x${height}`);
		// More than one together are told in the same call
		this.calls.push([media[0]!.kind, threadId, names.join('+'), view]);
		await (this.mediaDelay ?? delay(100));
		if (this.sendProblem) throw this.sendProblem;
		return names.map(name => `sent:${name}`);
	}

	async unsend(threadId: string, messageId: string) {
		this.calls.push(['unsend', threadId, messageId]);
	}

	async acceptRequest(threadId: string) {
		this.calls.push(['accept', threadId]);
	}

	async getMessage(threadId: string, messageId: string) {
		this.calls.push(['again', threadId, messageId]);
		await this.messageDelay;
		return this.messages[threadId]?.find(({id}) => id === messageId);
	}

	async getPost() {
		return undefined;
	}

	async markAsOpened(threadId: string, messageId: string) {
		this.calls.push(['opened', threadId, messageId]);
	}

	download({ref}: MediaFile) {
		return startDownload(async function* () {
			if (ref !== PICTURE) throw new Error('It is not there');
			yield Buffer.from(ONE_DOT, 'base64');
		});
	}

	getWebAddress({ref}: MediaFile) {
		return `https://localhost:1/${ref}`;
	}

	async close() {
		this.calls.push(['close']);
	}
}

export const open = async (
	t: ExecutionContext,
	connector: FakeConnector,
	info?: ServiceInfo,
) =>
	openApp(t, makeHub(connector, info), {
		readClipboard: async () => connector.clipboard,
		playVoice: connector.playVoice,
	});

export const openApp = async (
	t: ExecutionContext,
	hub: InstanceType<typeof Hub>,
	properties: Parameters<typeof ChatView>[0] = {},
) => {
	const app = render(
		<InkPictureProvider>
			<MouseProvider>
				<HubContext.Provider value={hub}>
					<ChatView
						writeClipboard={async () => {
							throw new Error('No test clipboard');
						}}
						{...properties}
					/>
				</HubContext.Provider>
			</MouseProvider>
		</InkPictureProvider>,
	);
	t.teardown(() => {
		app.unmount();
	});

	const getFrame = () => stripVTControlCharacters(String(app.lastFrame()));
	const waitFor = async (text: string | RegExp) => {
		const isThere = () =>
			typeof text === 'string'
				? getFrame().includes(text)
				: text.test(getFrame());
		const end = performance.now() + MAX_WAIT_MS;
		while (!isThere() && performance.now() < end) {
			// eslint-disable-next-line no-await-in-loop -- polling
			await delay(30);
		}

		t.true(isThere(), `"${String(text)}" not found in:\n${getFrame()}`);
		// What has just appeared starts listening to the keys right after
		await settle(50);
	};

	const press = async (...keys: string[]) => {
		for (const key of keys) {
			app.stdin.write(key);
			let wait = key === ESCAPE ? 120 : 40;
			// The app holds it for an instant
			if (key.endsWith(ENTER)) wait += 25;
			// eslint-disable-next-line no-await-in-loop -- one key at a time
			await settle(wait);
		}
	};

	const write = (keys: string) => {
		app.stdin.write(keys);
	};

	const leave = () => {
		app.unmount();
	};

	return {getFrame, waitFor, press, write, leave};
};

export const makeConnector = (
	flags: Record<string, Partial<Pick<Thread, 'muted' | 'unread'>>> = {},
) => {
	const connector = new FakeConnector();
	connector.threads['primary'] = ['alice', 'bob', 'carol'].map(id =>
		makeThread(id, flags[id]),
	);
	for (const {id, lastMessage} of connector.threads['primary']) {
		connector.messages[id] = [lastMessage!];
	}

	return connector;
};

/** Eight seconds, louder and louder */
export const makeVoice = (
	threadId: string,
	name = 'voice',
	isUnheard?: boolean,
): Message => {
	const {id, timestamp, userId, username} = makeMessage(threadId, name);
	return {
		id,
		threadId,
		timestamp,
		userId,
		username,
		isOutgoing: false,
		itemType: 'voice',
		file: {ref: `${name}.m4a`},
		durationMs: 8000,
		isUnheard,
		waveform: Array.from({length: 80}, (_, index) => index / 80),
	};
};

/** One dot, the only thing that can be downloaded */
const PICTURE = 'picture';
const ONE_DOT =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const makeViewOnce = (ref: string): ViewOnceMessage => ({
	...makeMessage('alice', ''),
	id: 'secret',
	itemType: 'view_once',
	viewMode: 'once',
	mediaKind: 'photo',
	openCount: 0,
	media: {
		id: 'm',
		kind: 'photo',
		photos: [{ref, width: 10, height: 10}],
		videos: [],
	},
});

export const viewOnce = makeViewOnce(PICTURE);

/** Its address no longer works */
export const expiredViewOnce = makeViewOnce('expired');

/** The chat with alice, open, and with nothing of hers left to read */
export const openAlice = async (t: ExecutionContext) => {
	// Some of these take longer than AVA waits
	t.timeout(60_000);
	const connector = makeConnector();
	for (const text of ['one', 'two', 'three']) {
		connector.messages['alice']!.push(makeMessage('alice', text));
	}

	const app = await open(t, connector);
	await app.waitFor('hello from alice');
	await app.press(ENTER);
	await app.waitFor('three');
	await connector.waitForCall('seen');
	connector.calls = [];
	return {connector, ...app};
};
