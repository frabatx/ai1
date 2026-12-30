/* eslint-disable @typescript-eslint/no-unsafe-call */

import {EventEmitter} from 'node:events';
import {stripVTControlCharacters} from 'node:util';
import React from 'react';
import type {ExecutionContext} from 'ava';
import {render} from 'ink-testing-library';
import type {InstagramClient} from '../source/client.js';
import type {Message, Thread} from '../source/types/instagram.js';
import type {ClipboardContent} from '../source/utils/clipboard.js';
import type {Photo} from '../source/utils/photo.js';
import type {startPlayback} from '../source/utils/video-player.js';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {default: ChatView} = await import('../source/ui/views/chat-view.js');
const {ClientContext} = await import('../source/ui/context/client-context.js');
const {MouseProvider} = await import('../source/ui/context/mouse-context.js');
const {ConfigManager} = await import('../source/config.js');

// The chat screen with a made-up Instagram behind it

/** The layout is one for the whole app: a test file uses only one of them */
export const setCompact = async (isCompact: boolean) => {
	await ConfigManager.getInstance().set('chat.compact', isCompact);
};

export const setVimKeys = async (vimKeys: boolean) => {
	await ConfigManager.getInstance().set('chat.vimKeys', vimKeys);
};

export const ENTER = '\r';
export const ESCAPE = '\u001B';
export const TAB = '\t';
export const UP = '\u001B[A';
export const DOWN = '\u001B[B';
export const PASTE = '\u0016';
export const paste = (text: string) => `\u001B[200~${text}\u001B[201~`;
export const FOCUS_IN = '\u001B[I';
export const FOCUS_OUT = '\u001B[O';
export const MOUSE_MOVE = '\u001B[<35;12;8M';

export const delay = async (ms: number) =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

let clock = Date.now() - 3_600_000;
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

/** A like: Instagram tells it like this, and only the list shows it */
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
	users: [{pk: id, username: id, fullName: id, isVerified: false}],
	lastMessage: makeMessage(id, `hello from ${id}`),
	lastActivity: new Date(clock),
	unread: true,
	muted: false,
	...changes,
});

/** Each time some sound starts: nothing is heard for real */
type Sound = Parameters<typeof startPlayback>[0] & {isStopped: boolean};

type Call = [name: string, ...arguments_: string[]];

// eslint-disable-next-line unicorn/prefer-event-target
export class FakeClient extends EventEmitter {
	calls: Call[] = [];
	folders: Record<string, Thread[]> = {primary: [], general: [], requests: []};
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
	isRealtimeLost = false;
	realtimeStatus = 'connected';
	/** Why nothing can be loaded or marked */
	problem: Error | undefined;
	/** In milliseconds */
	photoTime = 100;
	found: Thread[] = [];
	/** The tests never read the real one */
	clipboard: ClipboardContent | Promise<ClipboardContent> = {};
	messageRequests = 0;
	sounds: Sound[] = [];
	/** The page before the one that opens */
	older: Message[] = [];

	/** A message that arrives while the app is open */
	receive(message: Message) {
		this.messages[message.threadId]?.push(message);
		this.emit('message', message);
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
		for (let turn = 0; turn < 100 && !isThere(); turn++) {
			// eslint-disable-next-line no-await-in-loop -- polling
			await delay(30);
		}

		// Enough for it to be answered, and shown
		await delay(100);
	}

	getProblem() {
		return undefined;
	}

	getRealtimeStatus() {
		return this.realtimeStatus;
	}

	hasLostRealtime() {
		return this.isRealtimeLost;
	}

	setRealtimeStatus(status: string, reason?: string) {
		this.realtimeStatus = status;
		this.emit('realtimeStatus', status, reason);
	}

	getUsername() {
		return 'me';
	}

	getRequestUsage() {
		return {lastHour: 0, background: 0, total: 0};
	}

	async runInBackground<T>(work: () => Promise<T>) {
		return work();
	}

	async retryRealtime() {
		this.calls.push(['retry']);
	}

	async getThreads(_loadMore: boolean, folder: string) {
		// As it was when it was asked
		const threads = this.folders[folder]!;
		await this.listDelay;
		if (this.problem) throw this.problem;
		return {threads, hasMore: false};
	}

	async getMessages(threadId: string, cursor?: string) {
		if (cursor) {
			this.calls.push(['older', threadId]);
			return {messages: this.older, cursor: undefined};
		}

		this.messageRequests++;
		await this.delays[threadId];
		if (this.problem) throw this.problem;
		return {
			activity: this.activities[threadId],
			messages: this.messages[threadId] ?? [],
			cursor: this.older.length > 0 ? 'older' : undefined,
		};
	}

	async searchThreadByUsername() {
		return this.found.map(thread => ({thread, score: 1}));
	}

	async searchThreadsByTitle(query: string) {
		this.calls.push(['search', query]);
		await delay(200);
		return this.found.map(thread => ({thread, score: 1}));
	}

	async markThreadAsSeen(threadId: string, itemId: string) {
		this.calls.push(['seen', threadId, itemId]);
		await (this.seenDelays[threadId] ?? this.seenDelay);
		if (this.problem) throw this.problem;
	}

	async markThreadAsUnread(threadId: string) {
		if (this.problem) throw this.problem;
		this.calls.push(['unread', threadId]);
		await this.unreadDelay;
	}

	async markItemAsSeen(threadId: string, itemId: string) {
		await this.markThreadAsSeen(threadId, itemId);
	}

	async sendMessage(threadId: string, text: string) {
		this.calls.push(['send', threadId, text]);
		await delay(100);
		if (this.sendProblem) throw this.sendProblem;
		return `sent:${text}`;
	}

	async sendReply(threadId: string, text: string, message: Message) {
		this.calls.push(['reply', threadId, text, message.id]);
		return `sent:${text}`;
	}

	async sendReaction(threadId: string, itemId: string, emoji: string) {
		this.calls.push(['react', threadId, itemId, emoji]);
	}

	async sendPhoto(threadId: string, photo: string | Photo, view?: string) {
		const name =
			typeof photo === 'string' ? photo : `${photo.width}x${photo.height}`;
		this.calls.push(['photo', threadId, name, ...(view ? [view] : [])]);
		await delay(this.photoTime);
		if (this.sendProblem) throw this.sendProblem;
		return `sent:${name}`;
	}

	async acceptRequest(threadId: string) {
		this.calls.push(['accept', threadId]);
	}

	async getMessage(threadId: string, itemId: string) {
		this.calls.push(['again', threadId, itemId]);
		await this.messageDelay;
		return this.messages[threadId]?.find(({id}) => id === itemId);
	}

	async markViewOnceAsOpened(threadId: string, itemId: string) {
		this.calls.push(['opened', threadId, itemId]);
	}

	async shutdown() {
		this.calls.push(['shutdown']);
	}
}

export const open = async (t: ExecutionContext, client: FakeClient) => {
	const app = render(
		<MouseProvider>
			<ClientContext.Provider value={client as unknown as InstagramClient}>
				<ChatView
					readClipboard={async () => client.clipboard}
					playVoice={client.playVoice}
				/>
			</ClientContext.Provider>
		</MouseProvider>,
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
		for (let count = 0; count < 100 && !isThere(); count++) {
			// eslint-disable-next-line no-await-in-loop -- polling
			await delay(30);
		}

		t.true(isThere(), `"${String(text)}" not found in:\n${getFrame()}`);
		// What has just appeared starts listening to the keys right after
		await delay(50);
	};

	const press = async (...keys: string[]) => {
		for (const key of keys) {
			app.stdin.write(key);
			let wait = key === ESCAPE ? 120 : 40;
			// The app holds it for an instant
			if (key.endsWith(ENTER)) wait += 25;
			// eslint-disable-next-line no-await-in-loop -- one key at a time
			await delay(wait);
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

export const makeClient = () => {
	const client = new FakeClient();
	client.folders['primary'] = ['alice', 'bob', 'carol'].map(id =>
		makeThread(id),
	);
	for (const {id, lastMessage} of client.folders['primary']) {
		client.messages[id] = [lastMessage!];
	}

	return client;
};

/** Eight seconds, louder and louder */
export const makeVoice = (threadId: string, name = 'voice'): Message => {
	const {id, timestamp, userId, username} = makeMessage(threadId, name);
	return {
		id,
		threadId,
		timestamp,
		userId,
		username,
		isOutgoing: false,
		itemType: 'voice',
		audioUrl: `https://localhost:1/${name}.m4a`,
		durationMs: 8000,
		waveform: Array.from({length: 80}, (_, index) => index / 80),
	};
};

/** One dot: nothing has to be downloaded for real */
const PICTURE =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const makeViewOnce = (url: string) =>
	({
		...makeMessage('alice', ''),
		id: 'secret',
		itemType: 'view_once',
		viewMode: 'once',
		mediaKind: 'photo',
		openCount: 0,
		media: {
			id: 'm',
			media_type: 1,
			image_versions2: {
				candidates: [{url, width: 10, height: 10}],
			},
			original_width: 10,
			original_height: 10,
		},
	}) as unknown as Message;

export const viewOnce = makeViewOnce(PICTURE);

/** Its address no longer works */
export const expiredViewOnce = makeViewOnce('https://localhost:1/a.jpg');
