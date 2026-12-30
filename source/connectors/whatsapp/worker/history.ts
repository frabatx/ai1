import {proto, toNumber, type WAMessage, type WAMessageKey} from 'baileys';
import {remember} from '../../../utils/remember.js';
import type {ProblemCode} from '../protocol.js';
import type {Chat, ChatStore, StoredMessage} from './chat-store.js';
import {splitName, toName} from './message-key.js';
import type {Anchor} from './saved-chats.js';
import {inTime, Problem} from './problem.js';
import type {Maybe} from './maybe.js';

/** What the phone can be asked for: only there the old messages still are */
export type Phone = {
	readonly isConnected: () => boolean;
	/** @returns the id that its answer will have */
	readonly askOlder: (
		before: WAMessageKey,
		time: number,
		count: number,
	) => Promise<string>;
	/** Asks once more for messages that are known by their id */
	readonly askAgain: (keys: WAMessageKey[]) => Promise<void>;
};

type OlderMessages = {
	readonly id?: Maybe<string>;
	readonly chats: readonly proto.IConversation[];
	readonly messages: readonly WAMessage[];
};

/** What is left to know of an answer, once its messages are in the chat */
type Answer = {
	readonly oldest: Anchor | undefined;
	readonly isEnd: boolean;
};

/** It never gives more than these at a time */
const MESSAGES_PER_REQUEST = 50;
const MAX_REQUESTS_PER_PAGE = 10;
/** A page with nothing in it cannot be shown before, a list can */
const PAGE_TIMEOUT_MS = 10_000;
const LIST_TIMEOUT_MS = 3000;
/** For the last message, once those before it have come */
const LAST_TIMEOUT_MS = 2000;
/** Once it did not answer it is likely off: the others do not wait as much */
const SILENT_TIMEOUT_MS = 3000;
const SILENCE_MS = 60_000;
/** For a question to leave, with a slow network */
const ASK_TIMEOUT_MS = 4000;
/** For all the requests of a page: the app does not wait for much longer */
const WHOLE_PAGE_TIMEOUT_MS = 18_000;

/** Instead of a chat, for an answer that has nowhere to go */
const NOBODY = '';

const {EndOfHistoryTransferType: End} = proto.Conversation;
const nothingElse = new Set<unknown>([
	End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
	End.COMPLETE_ON_DEMAND_SYNC_WITH_MORE_MSG_ON_PRIMARY_BUT_NO_ACCESS,
]);

/** Where the older messages start: also when, for when it is no longer here */
const makeCursor = (stored: StoredMessage): string =>
	`${stored.time}${toName(stored)}`;

const toAnchor = ({key, messageTimestamp}: WAMessage): Anchor => ({
	id: key.id ?? '',
	fromMe: key.fromMe === true,
	participant: key.participant ?? undefined,
	time: toNumber(messageTimestamp) * 1000,
});

/**
 * The messages from before the app was opened. WhatsApp does not have them: they
 * are asked to the phone when the user looks at them, and stay in memory.
 */
export class History {
	private readonly store: ChatStore;
	private readonly phone: Phone;
	/** Tells that a chat has more to show than what was given */
	private readonly tellIncomplete: (chatId: string) => void;
	private readonly answers = new Map<string, Answer>();
	/** Of which chat each question was: also for an answer that comes late */
	private readonly questions = new Map<string, string>();
	/** The chats whose last message was asked for: which one, and if it came */
	private readonly asked = new Map<string, {name: string; hasCome: boolean}>();
	/** Those that were given without waiting any longer */
	private readonly late = new Set<string>();
	private readonly checks = new Set<() => void>();
	private silentUntil = 0;

	constructor(
		store: ChatStore,
		phone: Phone,
		tellIncomplete: (chatId: string) => void,
	) {
		this.store = store;
		this.phone = phone;
		this.tellIncomplete = tellIncomplete;
	}

	/**
	 * The last message of each chat, for the list: only once, unless it came and
	 * then there was no more room for it.
	 *
	 * @returns the chats that the phone does not have, as far as it says
	 */
	public async loadLast(chats: readonly Chat[]): Promise<Chat[]> {
		const missing = chats.filter(
			({id, last, messages}) =>
				last &&
				!last.isGone &&
				messages.length === 0 &&
				this.asked.get(id)?.hasCome !== false,
		);
		if (missing.length === 0 || !this.phone.isConnected()) return [];

		const isSilent = Date.now() < this.silentUntil;
		if (!(await this.askLast(missing))) return [];
		await this.waitFor(
			() => missing.every(({messages}) => messages.length > 0),
			isSilent ? 0 : LIST_TIMEOUT_MS,
		);
		const without = missing.filter(({messages}) => messages.length === 0);
		if (without.length < missing.length) return without;
		this.silentUntil = Date.now() + SILENCE_MS;
		return [];
	}

	/** @throws if there is nothing to show because the phone does not answer */
	public async getPage(
		chatId: string,
		{limit, cursor}: {readonly limit: number; readonly cursor?: string},
	): Promise<{messages: StoredMessage[]; cursor: string | undefined}> {
		let problem: ProblemCode | undefined;
		const end = Date.now() + WHOLE_PAGE_TIMEOUT_MS;
		for (let request = 0; request < MAX_REQUESTS_PER_PAGE; request++) {
			// Again each time: it can become another one while it waits
			const chat = this.getChat(chatId);
			const isEnough = this.getBefore(chat, cursor).length >= limit;
			if (isEnough || chat.isWhole || problem !== undefined) break;
			const timeout = Math.min(this.getTimeout(), end - Date.now());
			// What there is can be shown, and the rest with the next page
			if (timeout <= 0) break;
			// eslint-disable-next-line no-await-in-loop -- each starts where the last one got to
			problem = await this.loadOlder(chat, timeout);
		}

		const chat = this.getChat(chatId);
		const older = this.getBefore(chat, cursor);
		if (older.length === 0 && problem) throw new Problem(problem);

		const messages = older.slice(-limit);
		const hasMore = older.length > messages.length || !chat.isWhole;
		const [first] = messages;
		// Not even there yet, if a lot was let go: it goes on the next time
		const next = first ? makeCursor(first) : cursor;
		return {messages, cursor: hasMore ? next : undefined};
	}

	/** Some older messages came: those asked for, or too late for that. */
	public receiveOlder({id, chats, messages}: OlderMessages): void {
		this.silentUntil = 0;
		if (id) {
			const [oldest] = messages
				.map(message => toAnchor(message))
				.sort((a, b) => a.time - b.time);
			const isEnd = chats.some(({endOfHistoryTransferType}) =>
				nothingElse.has(endOfHistoryTransferType),
			);
			remember(this.answers, id, {oldest, isEnd}, 100);
		}

		const chatId = this.questions.get(id ?? '');
		const chat = chatId === undefined ? undefined : this.store.lookUp(chatId);
		// Emptied or deleted in the meantime: these were there before
		const isLost = chatId !== undefined && !chat;
		this.add(isLost ? [] : messages, chat);
	}

	/** What was asked for a chat does not go there anymore. */
	public cancel(chat: Chat): void {
		for (const [id, chatId] of this.questions) {
			if (this.store.lookUp(chatId) === chat) this.questions.set(id, NOBODY);
		}
	}

	/** Messages that were known only by their id. */
	public receiveAgain(messages: readonly WAMessage[]): void {
		this.silentUntil = 0;
		for (const message of messages)
			this.add([message], this.findAsked(message));
	}

	/** The chat that a message was asked for. */
	private findAsked({key}: WAMessage): Chat | undefined {
		return [...this.asked]
			.filter(([, {name}]) => name === toName(key))
			.map(([chatId]) => this.store.lookUp(chatId))
			.find(chat => chat && this.store.canBeOf(chat, key.remoteJid));
	}

	private getChat(chatId: string): Chat {
		const chat = this.store.lookUp(chatId);
		if (!chat) throw new Problem('gone');
		return chat;
	}

	private getBefore({messages}: Chat, cursor?: string): StoredMessage[] {
		if (cursor === undefined) return messages;
		const [time, name] = splitName(cursor);
		const index = messages.findIndex(message => toName(message) === name);
		// It can have been deleted, or be from before the process started again:
		// better one that is already shown than one that is skipped
		return index === -1
			? messages.filter(message => message.time <= Number(time))
			: messages.slice(0, index);
	}

	private getOldest(chat: Chat): Anchor | undefined {
		const [first] = chat.messages;
		const known = first ? toAnchor(first.raw) : chat.last;
		const {reached} = chat;
		return reached && known && reached.time <= known.time ? reached : known;
	}

	/** @returns what went wrong */
	private async loadOlder(
		chat: Chat,
		timeout: number,
	): Promise<ProblemCode | undefined> {
		const before = this.getOldest(chat);
		if (!before) {
			// Nothing was ever written there
			this.store.setWhole(chat);
			return undefined;
		}

		if (!this.phone.isConnected()) return 'not-connected';
		// It gives what comes before a message, not that message
		const isUnknown = this.store.isMissing(chat);
		try {
			if (isUnknown) await this.askLast([chat]);
			const id = await inTime(
				this.phone.askOlder(
					this.toKey(chat, before),
					before.time,
					MESSAGES_PER_REQUEST,
				),
				ASK_TIMEOUT_MS,
				'not-told',
			);
			remember(this.questions, id, chat.id, 100);
			const hasCome = await this.waitFor(
				() =>
					this.answers.has(id) ||
					toName(this.getOldest(chat) ?? {}) !== toName(before),
				timeout,
			);
			if (!hasCome) {
				this.silentUntil = Date.now() + SILENCE_MS;
				this.late.add(chat.id);
				return 'phone-silent';
			}

			this.noteEnd(chat, before, this.answers.get(id));
			this.answers.delete(id);
			// They were asked together, but the last one may be no longer there
			const hasLast =
				!isUnknown ||
				(await this.waitFor(
					() => !this.store.isMissing(chat),
					LAST_TIMEOUT_MS,
				));
			if (!hasLast) this.late.add(chat.id);
			return undefined;
		} catch {
			// It can still leave, and be answered later
			this.late.add(chat.id);
			return this.phone.isConnected() ? 'not-told' : 'not-connected';
		}
	}

	private noteEnd(chat: Chat, before: Anchor, answer?: Answer): void {
		if (!answer) return;
		const {oldest, isEnd} = answer;
		const isFurther =
			oldest && toName(oldest) !== toName(before) && oldest.time <= before.time;
		if (isFurther) chat.reached = oldest;
		if (!isFurther || isEnd) this.store.setWhole(chat);
	}

	/** @returns whether the question left */
	private async askLast(chats: readonly Chat[]): Promise<boolean> {
		for (const {id, last} of chats) {
			this.asked.set(id, {name: toName(last!), hasCome: false});
		}

		try {
			const keys = chats.map(chat => this.toKey(chat, chat.last!));
			await inTime(this.phone.askAgain(keys), ASK_TIMEOUT_MS, 'not-told');
			return true;
		} catch {
			// The next time the list is looked at
			for (const {id} of chats) this.asked.delete(id);
			return false;
		}
	}

	private toKey(chat: Chat, {id, fromMe, participant}: Anchor): WAMessageKey {
		return {remoteJid: this.store.getAddress(chat), id, fromMe, participant};
	}

	private add(messages: readonly WAMessage[], chat?: Chat): void {
		const changed = this.store.addMessages(messages, 'history', chat);
		for (const id of changed) {
			const asked = this.asked.get(id);
			if (asked) asked.hasCome = true;
		}

		for (const check of this.checks) check();
		this.store.tell(changed);
		for (const id of changed) {
			if (this.late.delete(id)) this.tellIncomplete(id);
		}
	}

	private getTimeout(): number {
		return Date.now() < this.silentUntil ? SILENT_TIMEOUT_MS : PAGE_TIMEOUT_MS;
	}

	/** @returns whether it happened in time */
	private async waitFor(
		hasHappened: () => boolean,
		timeout: number,
	): Promise<boolean> {
		if (hasHappened()) return true;
		return new Promise(resolve => {
			const finish = (isDone: boolean) => {
				clearTimeout(timer);
				this.checks.delete(check);
				resolve(isDone);
			};

			const check = () => {
				if (hasHappened()) finish(true);
			};

			const timer = setTimeout(finish, timeout, false);
			this.checks.add(check);
		});
	}
}
