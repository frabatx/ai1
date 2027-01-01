/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import {Buffer} from 'node:buffer';
import {EventEmitter} from 'node:events';
import type {ExecutionContext} from 'ava';
import {
	initAuthCreds,
	proto,
	type BaileysEventMap,
	type WAMessage,
	type WAMessageKey,
} from 'baileys';
import type {
	AccountChange,
	LiveEvent,
	SavedAccount,
} from '../source/connectors/whatsapp/protocol.js';
import {
	Engine,
	type EngineNews,
	type EngineOptions,
} from '../source/connectors/whatsapp/worker/engine.js';
import {Keys} from '../source/connectors/whatsapp/worker/keys.js';
import {
	socketConfig,
	type Socket,
	type SocketOptions,
} from '../source/connectors/whatsapp/worker/library.js';

// Nobody has these numbers: they are of the ones kept for films
export const me = '15550100000@s.whatsapp.net';
export const myHidden = '900000000000@lid';
export const anna = '15550100001@s.whatsapp.net';
export const annaHidden = '900000000001@lid';
export const bruno = '15550100002@s.whatsapp.net';
export const brunoHidden = '900000000002@lid';
export const group = '120363000000000001@g.us';

/** The seconds of a fixed moment, some minutes ago */
export const start = Math.floor(Date.now() / 1000) - 3600;

/** As it comes from WhatsApp: written and read again */
export const pack = (content: proto.IMessage): proto.IMessage =>
	proto.Message.decode(proto.Message.encode(content).finish());

export function makeMessage(
	key: Partial<WAMessageKey> & {readonly id: string},
	content: proto.IMessage | string | undefined,
	seconds = 0,
	rest: Partial<WAMessage> = {},
): WAMessage {
	const message =
		typeof content === 'string' ? {conversation: content} : content;
	return {
		key: {remoteJid: anna, fromMe: false, ...key},
		message: message && pack(message),
		messageTimestamp: start + seconds,
		...rest,
	};
}

type Sent = {
	readonly to: string;
	readonly message: proto.IMessage;
	readonly options: {
		readonly messageId?: string;
		readonly awaitServerAck?: boolean;
		readonly additionalAttributes?: Record<string, string>;
	};
};

/** How the screen calls what others sent: the id alone could be of two chats */
export const inChat = (chatId: string, id: string) => `${chatId}/${id}`;
/** And what was sent from this account */
export const mineIn = (chatId: string, id: string) => `${chatId}|${id}`;

/** What the library does, without a network: the tests say what happens. */
export class FakeSocket {
	// eslint-disable-next-line unicorn/prefer-event-target -- as the library
	public readonly events = new EventEmitter();
	public readonly ev = {
		on: (name: string, listener: (value: unknown) => void) => {
			this.events.on(name, listener);
		},
		flush: () => true,
	};

	public readonly options: SocketOptions;
	/** Everything it was asked to send, also what then went wrong */
	public readonly asked: Array<Sent['options']> = [];
	public readonly sent: Sent[] = [];
	/** The name of everything that was asked for, in order */
	public readonly calls: string[] = [];
	public readonly presence: Array<[string, string]> = [];
	public readonly read: WAMessageKey[] = [];
	public readonly receipts: Array<{keys: WAMessageKey[]; type: string}> = [];
	public readonly changes: Array<{change: unknown; jid: string}> = [];
	public readonly olderAsked: Array<{key: WAMessageKey; time: number}> = [];
	public readonly lastAsked: string[][] = [];
	/** What goes wrong at the next message sent */
	public sendError: Error | undefined;
	/** And at the next receipt */
	public receiptError: Error | undefined;
	public groups: Record<string, unknown> = {};
	public onOlderAsked:
		| ((id: string, key: WAMessageKey, time: number) => void)
		| undefined;

	public onLastAsked: ((keys: WAMessageKey[]) => void) | undefined;
	/** What happens while a message is leaving */
	public onSend: (() => void) | undefined;

	constructor(options: SocketOptions) {
		this.options = options;
	}

	public emit<Name extends keyof BaileysEventMap>(
		name: Name,
		value: BaileysEventMap[Name],
	): void {
		this.events.emit(name, value);
	}

	public async connect(): Promise<void> {
		this.calls.push('connect');
	}

	public async disconnect(): Promise<void> {
		this.calls.push('disconnect');
		this.emit('connection.update', {connection: 'close'});
	}

	public async destroy(): Promise<void> {
		this.calls.push('destroy');
	}

	public async logout(): Promise<void> {
		this.calls.push('logout');
	}

	public async presenceSubscribe(jid: string): Promise<void> {
		this.presence.push(['subscribe', jid]);
	}

	public async sendPresenceUpdate(state: string, jid: string): Promise<void> {
		this.presence.push([state, jid]);
	}

	public async relayMessage(
		to: string,
		message: proto.IMessage,
		options: Sent['options'],
	): Promise<string> {
		this.calls.push('relayMessage');
		this.asked.push(options);
		this.onSend?.();
		if (this.sendError) throw this.sendError;
		this.sent.push({to, message, options});
		return options.messageId ?? '';
	}

	public async fetchMessageHistory(
		_count: number,
		key: WAMessageKey,
		time: number,
	): Promise<string> {
		this.calls.push('fetchMessageHistory');
		this.olderAsked.push({key, time});
		const id = `request-${this.olderAsked.length}`;
		setImmediate(() => this.onOlderAsked?.(id, key, time));
		return id;
	}

	public async sendPeerDataOperationMessage({
		placeholderMessageResendRequest: requests = [],
	}: proto.Message.IPeerDataOperationRequestMessage): Promise<string> {
		this.calls.push('sendPeerDataOperationMessage');
		const keys = (requests ?? []).map(({messageKey}) => messageKey!);
		this.lastAsked.push(keys.map(({id}) => id ?? ''));
		setImmediate(() => this.onLastAsked?.(keys));
		return 'last';
	}

	public async resyncAppState(): Promise<void> {
		this.calls.push('resyncAppState');
	}

	public async groupFetchAllParticipating() {
		this.calls.push('groupFetchAllParticipating');
		return this.groups;
	}

	public async readMessages(keys: WAMessageKey[]): Promise<void> {
		this.calls.push('readMessages');
		this.read.push(...keys);
	}

	public async sendReceipts(keys: WAMessageKey[], type: string) {
		this.calls.push('sendReceipts');
		if (this.receiptError) throw this.receiptError;
		this.receipts.push({keys, type});
	}

	public async chatModify(
		change: {readonly markRead?: boolean},
		jid: string,
	): Promise<void> {
		this.calls.push('chatModify');
		this.changes.push({change, jid});
		// The library tells its own changes too, unless it is asked not to
		if (!socketConfig.emitOwnEvents) return;
		const unreadCount = change.markRead ? 0 : -1;
		this.emit('chats.update', [{id: jid, unreadCount}]);
	}

	public async updateMediaMessage(message: WAMessage): Promise<WAMessage> {
		this.calls.push('updateMediaMessage');
		return message;
	}

	public async refreshMediaConn() {
		this.calls.push('refreshMediaConn');
		return {auth: 'made-up', hosts: [{hostname: 'mmg.whatsapp.net'}]};
	}
}

/** An account already linked, that knows these chats */
export async function makeAccount(
	chats: readonly unknown[] = [],
	savedKeys: SavedAccount['keys'] = [],
): Promise<SavedAccount> {
	const saved: AccountChange[] = [];
	const keys = new Keys(undefined, async change => {
		saved.push(change);
	});
	Object.assign(keys.state.creds, initAuthCreds(), {
		me: {id: '15550100000:7@s.whatsapp.net', lid: '900000000000:7@lid'},
	});
	await keys.saveCredentials();
	return {
		credentials: saved[0]!.credentials!,
		chats: JSON.stringify(chats),
		keys: savedKeys,
	};
}

/** A chat as it is kept on the disk, with its last message */
export const makeSavedChat = (
	id: string,
	lastId: string,
	seconds = 0,
	rest: Record<string, unknown> = {},
) => ({
	id,
	jids: [id],
	address: id,
	last: {id: lastId, fromMe: false, time: (start + seconds) * 1000},
	...rest,
});

type TestOptions = Partial<EngineOptions> & {
	readonly isNew?: boolean;
	readonly chats?: readonly unknown[];
	readonly keys?: SavedAccount['keys'];
	/** Whether it is connected at once */
	readonly isOpen?: boolean;
};

export async function openEngine({
	isNew = false,
	chats,
	keys,
	isOpen = true,
	...options
}: TestOptions = {}) {
	const news: EngineNews[] = [];
	const saved: AccountChange[] = [];
	const sockets: FakeSocket[] = [];
	const engine = new Engine({
		account: isNew ? undefined : await makeAccount(chats, keys),
		async save(change) {
			saved.push(change);
		},
		tell(item) {
			news.push(item);
		},
		open(socketOptions) {
			const socket = new FakeSocket(socketOptions);
			sockets.push(socket);
			return socket as unknown as Socket;
		},
		...options,
	});
	engine.start();
	const getSocket = () => sockets.at(-1)!;
	const connect = async () => {
		getSocket().emit('connection.update', {connection: 'open'});
		// The names and the groups come at once
		await settle();
	};

	if (isOpen) await connect();
	return {
		engine,
		news,
		saved,
		sockets,
		getSocket,
		connect,
		/** What the screen was told, of one kind */
		getLive<Name extends LiveEvent['name']>(name: Name) {
			return news
				.filter(item => item.type === 'live' && item.name === name)
				.map(item => (item as {value: unknown}).value) as Array<
				Extract<LiveEvent, {name: Name}>['value']
			>;
		},
		receive(...messages: WAMessage[]) {
			getSocket().emit('messages.upsert', {messages, type: 'notify'});
		},
	};
}

/** Lets what was started finish, when nothing in it takes time */
export const settle = async (): Promise<void> =>
	new Promise(resolve => {
		setTimeout(resolve, 5);
	});

export const makeBoom = (statusCode: number, data?: unknown): Error =>
	Object.assign(new Error('Made up'), {output: {statusCode}, data});

export const toBytes = (text: string): Uint8Array => Buffer.from(text);

/** Time goes by at once, for what waits for who does not answer */
export function skipWaits(t: ExecutionContext): void {
	const {setTimeout: original} = globalThis;
	const quick = (work: () => void, ms = 0) =>
		original(work, ms > 1000 ? 20 : ms);
	Object.assign(globalThis, {setTimeout: quick});
	t.teardown(() => {
		Object.assign(globalThis, {setTimeout: original});
	});
}
