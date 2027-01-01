/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import net from 'node:net';
import type {ExecutionContext} from 'ava';
import {Long, MtTimeoutError, type tl} from '@mtcute/core';
import {defaultProductionDc, writeStringSession} from '@mtcute/core/utils.js';
import type {ConnectorEvents} from '../source/chat/connector.js';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {makeLibrary} = await import('../source/connectors/telegram/library.js');
const {TelegramClient} =
	await import('../source/connectors/telegram/client.js');

// Whatever a test does, nothing must leave this computer
net.Socket.prototype.connect = () => {
	throw new Error('A test tried to connect to something');
};

export const SELF = 1001;
export const ALICE = 2001;
export const BOB = 2002;
export const BOT = 2003;
export const GROUP = 3001;
export const CHANNEL = 4001;
export const BIG_GROUP = 4002;

/** Their chats, as this app calls them */
export const alice = String(ALICE);
export const bob = String(BOB);
export const group = `-${GROUP}`;
export const channel = `-100000000${CHANNEL}`;
export const bigGroup = `-100000000${BIG_GROUP}`;

const makeUser = (id: number, firstName: string, more = {}): tl.TypeUser => ({
	_: 'user',
	id,
	accessHash: Long.fromNumber(id * 7),
	firstName,
	...more,
});

const makeChannel = (id: number, title: string, more = {}): tl.TypeChat => ({
	_: 'channel',
	id,
	accessHash: Long.fromNumber(id * 7),
	title,
	photo: {_: 'chatPhotoEmpty'},
	date: 1_700_000_000,
	...more,
});

export const users = [
	makeUser(SELF, 'Me', {self: true, username: 'my_name'}),
	makeUser(ALICE, 'Alice', {username: 'alice_example', contact: true}),
	makeUser(BOB, 'Bob', {lastName: 'Example'}),
	makeUser(BOT, 'Weather', {bot: true}),
];

export const chats: tl.TypeChat[] = [
	{
		_: 'chat',
		id: GROUP,
		title: 'Walks',
		photo: {_: 'chatPhotoEmpty'},
		participantsCount: 3,
		date: 1_700_000_000,
		version: 1,
	},
	makeChannel(CHANNEL, 'News of the sea', {broadcast: true}),
	makeChannel(BIG_GROUP, 'Gardens', {megagroup: true}),
];

export const toPeer = (id: number): tl.TypePeer =>
	id >= CHANNEL
		? {_: 'peerChannel', channelId: id}
		: id >= GROUP
			? {_: 'peerChat', chatId: id}
			: {_: 'peerUser', userId: id};

const START = 1_760_000_000;

/** @param peer - The chat it is in; in one with a person, they wrote it */
export const makeMessage = (
	id: number,
	peer: number,
	more: Partial<tl.RawMessage> = {},
): tl.RawMessage => ({
	_: 'message',
	id,
	peerId: toPeer(peer),
	fromId: toPeer(more.out ? SELF : peer >= GROUP ? ALICE : peer),
	// Each a minute after the one before
	date: START + id * 60,
	message: `Text ${id}`,
	...more,
});

export const makeDialog = (
	peer: number,
	topMessage: number,
	more: Partial<tl.RawDialog> = {},
): tl.RawDialog => ({
	_: 'dialog',
	peer: toPeer(peer),
	topMessage,
	readInboxMaxId: topMessage,
	readOutboxMaxId: 0,
	unreadCount: 0,
	unreadMentionsCount: 0,
	unreadReactionsCount: 0,
	unreadPollVotesCount: 0,
	notifySettings: {_: 'peerNotifySettings'},
	...more,
});

export const makeDialogs = (
	dialogs: tl.RawDialog[],
	messages: tl.TypeMessage[],
): tl.messages.RawDialogs => ({
	_: 'messages.dialogs',
	dialogs,
	messages,
	users,
	chats,
});

export const refuse = (errorCode: number, errorMessage: string) => ({
	_: 'mt_rpc_error',
	errorCode,
	errorMessage,
});

/** Nobody knows whether Telegram did what it was asked */
export const noAnswer = async () => {
	const error: Error = new MtTimeoutError();
	throw error;
};

/** The same, as the library says it when it is the one that waits */
export const lateAnswer = () => refuse(400, 'TIMEOUT');

export const wrap = (...updates: tl.TypeUpdate[]): tl.RawUpdates => ({
	_: 'updates',
	updates,
	users,
	chats,
	date: START,
	seq: 0,
});

type Request = {_: string} & Record<string, any>;
type Answer = (request: Request) => unknown;

/** What Telegram answers here: only what each test says, and all made up */
export class FakeServer {
	public readonly asked: Request[] = [];
	public library!: ReturnType<typeof makeLibrary>;
	/** Without a network the library waits for one, and says nothing */
	public hasNetwork = true;
	private pts = 100;
	private readonly answers = new Map<string, Answer>([
		[
			'updates.getState',
			() => ({
				_: 'updates.state',
				pts: this.pts,
				qts: 0,
				date: START,
				seq: 0,
				unreadCount: 0,
			}),
		],
		[
			'updates.getDifference',
			() => ({_: 'updates.differenceEmpty', date: START, seq: 0}),
		],
		['users.getUsers', () => [users[0]]],
		[
			'messages.getDialogFilters',
			() => ({_: 'messages.dialogFilters', filters: []}),
		],
		['account.getNotifySettings', () => ({_: 'peerNotifySettings'})],
		['auth.logOut', () => ({_: 'auth.loggedOut'})],
	]);

	/** To give in the place of the one that connects */
	public readonly make: typeof makeLibrary = (codes, options) => {
		const library = makeLibrary(codes, options);
		this.library = library;
		const {network} = library.mt;
		Object.assign(network, {
			connect: async () => {
				if (this.hasNetwork) this.goUp();
			},
			getPoolSize: async () => 1,
			getPrimaryDcId: () => 2,
			_call: async (request: Request) => {
				this.asked.push(request);
				const answer = this.answers.get(request._);
				if (!answer) throw new Error(`Nobody expected ${request._}`);
				return answer(request);
			},
		});
		return library;
	};

	/** Each time it is asked; the last one stays */
	public answer(kind: string, ...answers: Answer[]): void {
		this.answers.set(kind, request => {
			const next = answers.length > 1 ? answers.shift()! : answers[0]!;
			return next(request);
		});
	}

	public getAsked(kind: string): Request[] {
		return this.asked.filter(request => request._ === kind);
	}

	/** The place in the count of what happens, for something new */
	public count(): {pts: number; ptsCount: number} {
		return {pts: ++this.pts, ptsCount: 1};
	}

	public push(...updates: tl.TypeUpdate[]): void {
		this.library.onServerUpdate.emit(wrap(...updates));
	}

	public pushMessage(message: tl.TypeMessage): void {
		this.push({_: 'updateNewMessage', message, ...this.count()});
	}

	public goUp(): void {
		setTimeout(() => {
			this.library.mt.onUsable.emit();
		});
	}

	public goDown(): void {
		this.library.mt.onConnecting.emit();
	}
}

/** The key of nobody: only zeros */
export const session = {
	apiId: 1,
	apiHash: '0'.repeat(32),
	key: writeStringSession({
		version: 3,
		primaryDcs: defaultProductionDc,
		self: {userId: SELF, isBot: false, isPremium: false, usernames: []},
		authKey: new Uint8Array(256),
	}),
};

type Event = {
	[Name in keyof ConnectorEvents]: [Name, ...ConnectorEvents[Name]];
}[keyof ConnectorEvents];

const NAMES: ReadonlyArray<keyof ConnectorEvents> = [
	'status',
	'problem',
	'message',
	'change',
	'removal',
	'seen',
	'thread',
	'incomplete',
	'reaction',
	'typing',
	'folders',
];

/** An app connected to the made up server, with what it tells the screen. */
export const open = async (
	t: ExecutionContext,
	server = new FakeServer(),
	maxOpeningMs?: number,
) => {
	const client = new TelegramClient(session, {
		makeLibrary: server.make,
		maxOpeningMs,
	});
	const events: Event[] = [];
	for (const name of NAMES) {
		client.on(name, (...values: unknown[]) => {
			events.push([name, ...values] as unknown as Event);
		});
	}

	t.teardown(async () => client.close());
	await client.open();
	return {
		client,
		server,
		events,
		getEvents: <Name extends keyof ConnectorEvents>(wanted: Name) =>
			events
				.filter(([name]) => name === wanted)
				.map(([, value]) => value) as Array<ConnectorEvents[Name][0]>,
	};
};

/** An app that has already shown its list of chats. */
export const openWith = async (
	t: ExecutionContext,
	dialogs: tl.RawDialog[],
	messages: tl.TypeMessage[],
) => {
	const app = await open(t);
	app.server.answer('messages.getDialogs', () =>
		makeDialogs(dialogs, messages),
	);
	await app.client.getThreads('main', {limit: 20});
	return app;
};

/** Until something is true, without looking at what has not come yet. */
export const until = async (isTrue: () => boolean): Promise<void> => {
	for (let turn = 0; turn < 200; turn++) {
		if (isTrue()) return;
		// eslint-disable-next-line no-await-in-loop -- it waits
		await new Promise(resolve => {
			setTimeout(resolve, 5);
		});
	}

	throw new Error('It did not happen');
};

/** Long enough for something that must not happen to happen */
export const aMoment = async () =>
	new Promise(resolve => {
		setTimeout(resolve, 50);
	});
