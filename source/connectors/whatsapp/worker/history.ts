import {proto, toNumber, type WAMessage, type WAMessageKey} from 'baileys';
import {remember} from '../../../utils/remember.js';
import type {MessagePageOptions} from '../../../chat/connector.js';
import type {ProblemCode} from '../protocol.js';
import {
	isShortId,
	startCheck,
	type Chat,
	type ChatStore,
	type StoredMessage,
} from './chat-store.js';
import {historyAddress} from './jid.js';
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
	readonly askAgain: (keys: WAMessageKey[]) => Promise<string>;
};

type OlderMessages = {
	readonly id?: Maybe<string>;
	readonly chats: readonly proto.IConversation[];
	readonly messages: readonly WAMessage[];
};

/** What is left to know of an answer, once its messages are in the chat */
type Answer = {
	readonly anchors: ReadonlyArray<Anchor & {jid: Maybe<string>}>;
	readonly chats: ReadonlyArray<
		Pick<proto.IConversation, 'id' | 'endOfHistoryTransferType'>
	>;
};

type Question = {
	readonly chatId: string;
	readonly check?: Chat['recheck'];
	readonly range?: TimeRange;
	readonly limit: number;
};
type TimeRange = {readonly start: number; readonly end: number};
type Requested = {
	chatId: string;
	readonly name: string;
	readonly range?: TimeRange;
};
type Lookup = Pick<Anchor, 'id' | 'fromMe' | 'participant'> & {
	readonly range?: TimeRange;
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

/** Where the older messages start: also when, for when it is no longer here */
const makeCursor = (stored: StoredMessage): string =>
	`${stored.time}${toName(stored)}`;

const toAnchor = ({key, messageTimestamp}: WAMessage): Anchor => ({
	id: key.id ?? '',
	fromMe: key.fromMe === true,
	participant: key.participant ?? undefined,
	time: toNumber(messageTimestamp) * 1000,
});

// An original from years ago must not move the cursor past pages we
// haven't loaded. Only a regular history request can extend that boundary.
const recentRange = (chat: Chat, end: number): TimeRange => ({
	start: chat.isWhole ? 0 : (chat.messages[0]?.time ?? 0),
	end,
});

function inRange(message: WAMessage, {start, end}: TimeRange): boolean {
	const {time} = toAnchor(message);
	return Number.isSafeInteger(time) && time > 0 && time >= start && time <= end;
}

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
	private readonly questions = new Map<string, Question>();
	/** A preview that did not come is tried again after a pause. */
	private readonly asked = new Map<string, {name: string; at: number}>();
	/** Our requests by id, distinct from automatic retries by the library. */
	private readonly resends = new Map<string, Requested[]>();
	private readonly pending = new Set<Requested[]>();
	private readonly checkedReplies = new WeakSet<StoredMessage>();
	private readonly lateReplies = new WeakMap<Chat, Set<string>>();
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
	 * The last message of each chat, for the list. An earlier message coming
	 * back first does not mean the phone has answered this question.
	 *
	 * @returns the chats that the phone does not have, as far as it says
	 */
	public async loadLast(chats: readonly Chat[]): Promise<Chat[]> {
		const missing = chats.filter(chat => {
			const asked = this.asked.get(chat.id);
			return (
				this.store.isMissing(chat) &&
				(asked?.name !== toName(chat.last!) ||
					Date.now() - asked.at >= SILENCE_MS)
			);
		});
		if (missing.length === 0 || !this.phone.isConnected()) return [];

		const isSilent = Date.now() < this.silentUntil;
		if (!(await this.askLast(missing))) return [];
		await this.waitFor(
			() => missing.every(chat => !this.store.isMissing(chat)),
			isSilent ? 0 : LIST_TIMEOUT_MS,
		);
		const without = missing.filter(chat => this.store.isMissing(chat));
		if (without.length < missing.length) {
			return without.filter(chat => chat.messages.length === 0);
		}

		this.silentUntil = Date.now() + SILENCE_MS;
		return [];
	}

	/** @throws if there is nothing to show because the phone does not answer */
	public async getPage(
		chatId: string,
		{limit, cursor, recheck}: MessagePageOptions,
	): Promise<{
		messages: StoredMessage[];
		cursor: string | undefined;
		isIncomplete?: boolean;
		wasChecked?: boolean;
	}> {
		let problem: ProblemCode | undefined;
		const end = Date.now() + WHOLE_PAGE_TIMEOUT_MS;
		// The phone gives what came BEFORE the anchor, never the anchor itself.
		// Ask separately even if all the older pages are already here.
		const firstChat = this.getChat(chatId);
		const hasMissingReply =
			!cursor &&
			!firstChat.recheck &&
			this.getMissingReplies(firstChat, limit).length > 0;
		if (
			!cursor &&
			(recheck === true || hasMissingReply) &&
			firstChat.last &&
			!firstChat.last.isGone
		) {
			// A user can spot a hole even when no event hinted at one. Walk back
			// from the latest known message, not from the oldest cached one.
			const first = firstChat.messages.at(-limit) ?? firstChat.messages[0];
			startCheck(
				firstChat,
				firstChat.last,
				first ? toAnchor(first.raw) : firstChat.recheck?.through,
			);
		}

		const checking = !cursor && firstChat.recheck !== undefined;
		const askLast =
			!cursor && this.store.isMissing(firstChat) && this.phone.isConnected();
		const lastName = askLast ? toName(firstChat.last!) : undefined;
		if (askLast) await this.askLast([firstChat]);

		for (let request = 0; request < MAX_REQUESTS_PER_PAGE; request++) {
			// Again each time: it can become another one while it waits
			const chat = this.getChat(chatId);
			const isEnough = this.getBefore(chat, cursor).length >= limit;
			const check = cursor === undefined ? chat.recheck : undefined;
			if ((!check && (isEnough || chat.isWhole)) || problem !== undefined)
				break;
			const timeout = Math.min(
				check ? LIST_TIMEOUT_MS : this.getTimeout(),
				end - Date.now(),
			);
			// What there is can be shown, and the rest with the next page
			if (timeout <= 0) break;
			// eslint-disable-next-line no-await-in-loop -- each starts where the last one got to
			problem = await this.loadOlder(chat, timeout, limit, check);
			// Don't ask the same question in a loop if the phone made no progress.
			if (check && chat.recheck === check) break;
		}

		if (!cursor && this.phone.isConnected() && Date.now() < end) {
			await this.recoverRecent(chatId, {limit, recheck}, end, lastName);
		}

		const chat = this.getChat(chatId);
		const isIncomplete =
			!cursor &&
			(chat.recheck !== undefined || this.getMissing(chat, limit).length > 0);
		if (isIncomplete) this.late.add(chat.id);
		const pending = cursor ? [] : this.getMissingReplies(chat, limit, true);
		if (pending.length > 0) {
			this.lateReplies.set(chat, new Set(pending.map(({id}) => id)));
		}

		const older = this.getBefore(chat, cursor);
		if (older.length === 0 && problem) throw new Problem(problem);

		const messages = older.slice(-limit);
		const hasMore = older.length > messages.length || !chat.isWhole;
		const [first] = messages;
		// Not even there yet, if a lot was let go: it goes on the next time
		const next = first ? makeCursor(first) : cursor;
		return {
			messages,
			wasChecked:
				(checking &&
					!isIncomplete &&
					pending.length === 0 &&
					messages.length > 0) ||
				undefined,
			cursor: hasMore ? next : undefined,
			isIncomplete: isIncomplete || undefined,
		};
	}

	/** Some older messages came: those asked for, or too late for that. */
	public receiveOlder({id, chats, messages}: OlderMessages): void {
		this.silentUntil = 0;
		const question = this.questions.get(id ?? '');
		const chat = question && this.store.lookUp(question.chatId);
		if (id) {
			// The reply can beat the request id. Keep only the keys and end
			// markers until we know which chat to compare them with.
			const anchors = messages
				.filter(({key}) => isShortId(key.id ?? ''))
				.map(message => ({
					...toAnchor(message),
					jid: historyAddress(message.key),
				}))
				.filter(({time}) => Number.isSafeInteger(time) && time > 0)
				.sort((a, b) => b.time - a.time);
			const answer = {
				anchors,
				chats: chats.map(({id, endOfHistoryTransferType}) => ({
					id,
					endOfHistoryTransferType,
				})),
			};
			remember(this.answers, id, answer, 100);
		}

		// Emptied or deleted in the meantime: these were there before
		const isLost = question !== undefined && !chat;
		const range = question?.range;
		if (chat && range) {
			const recent = messages.filter(
				message =>
					this.store.canBeOf(chat, historyAddress(message.key)) &&
					inRange(message, range),
			);
			this.add(recent, chat);
		} else {
			this.add(isLost ? [] : messages, chat);
		}

		// Also when the wait ended before the phone answered. The rows need
		// to be in the store before we can put them in the phone's order.
		const answer = id && this.answers.get(id);
		if (chat && question?.check && answer && chat.recheck === question.check) {
			this.advance(chat, question.check, answer, question.limit);
			// A late end marker can close the gap without adding any rows.
			// In that case add() never notified the screen.
			if (!chat.recheck && this.late.delete(chat.id))
				this.tellIncomplete(chat.id);
		}
	}

	/** What was asked for a chat does not go there anymore. */
	public cancel(chat: Chat): void {
		for (const [id, {chatId}] of this.questions) {
			if (this.store.lookUp(chatId) === chat)
				this.questions.set(id, {chatId: NOBODY, limit: 0});
		}

		for (const batch of [...this.pending, ...this.resends.values()]) {
			for (const item of batch) {
				if (this.store.lookUp(item.chatId) === chat) item.chatId = NOBODY;
			}
		}

		this.late.delete(chat.id);
		this.lateReplies.delete(chat);
		this.asked.delete(chat.id);
	}

	/** What the library asked for on its own may be a new delivery. */
	public receiveAgain(
		requestId: string,
		messages: readonly WAMessage[],
	): WAMessage[] {
		this.silentUntil = 0;
		const requested = this.resends.get(requestId);
		// A reply can beat the return of its request id.
		const candidates = requested ?? [...this.pending].flat();
		const recovered: WAMessage[] = [];
		for (const message of messages) {
			const {key} = message;
			const name = toName(key);
			const item = candidates.find(one => {
				if (one.name !== name) return false;
				const chat = this.store.lookUp(one.chatId);
				return chat && this.store.canBeOf(chat, historyAddress(key));
			});
			if (!item) {
				if (!requested) recovered.push(message);
				continue;
			}

			if (item.range && !inRange(message, item.range)) continue;
			this.add([message], this.store.lookUp(item.chatId));
		}

		return recovered;
	}

	/** Fill gaps in the recent page without paging through the whole chat. */
	private async recoverRecent(
		chatId: string,
		{limit, recheck}: MessagePageOptions,
		end: number,
		lastName?: string,
	): Promise<void> {
		const chat = this.getChat(chatId);
		const alias = this.store.getHistoryAlias(chat);
		// A page with just one side of the conversation can already be full.
		// Check the linked address once, before falling back to individual ids.
		if (
			alias &&
			chat.last &&
			!chat.last.isGone &&
			this.getMissingReplies(chat, limit, recheck).length > 0
		) {
			await this.loadOlder(
				chat,
				Math.min(LIST_TIMEOUT_MS, end - Date.now()),
				limit,
				undefined,
				{before: chat.last, address: alias},
			);
		}

		const current = this.getChat(chatId);
		const replies = this.getMissingReplies(current, limit, recheck);
		const keys = new Map<string, Lookup>();
		for (const {id, stored} of replies) {
			this.checkedReplies.add(stored);
			const key = {
				id,
				fromMe: true,
				range: recentRange(current, stored.time),
			};
			keys.set(toName(key), key);
		}

		for (const key of this.getMissing(current, limit))
			keys.set(toName(key), key);
		if (lastName) keys.delete(lastName);
		if (keys.size > 0 && Date.now() < end) {
			await this.askById([...keys.values()].map(key => ({chat: current, key})));
		}

		// A quote can be old, deleted or wrong. A timeout on that hint alone
		// cannot establish a gap or hold read receipts indefinitely.
		await this.waitFor(
			() => {
				// A chat can merge or disappear while another chat wakes the waiters.
				const latest = this.store.lookUp(chatId);
				if (!latest) return true;
				return (
					this.getMissing(latest, limit).length === 0 &&
					replies.every(
						({id}) =>
							this.store.findMessage(latest, {id, fromMe: true}) !== undefined,
					)
				);
			},
			Math.min(LAST_TIMEOUT_MS, Math.max(0, end - Date.now())),
		);
	}

	/** Only ask about recent replies in this chat. The quote is never inserted. */
	private getMissingReplies(chat: Chat, limit: number, retry = false) {
		const replies = [];
		for (const stored of chat.messages
			.slice(-Math.min(limit, MESSAGES_PER_REQUEST))
			.reverse()) {
			if (!retry && this.checkedReplies.has(stored)) continue;
			const id = this.store.missingOwnReply(chat, stored);
			if (id) replies.push({id, stored});
		}

		return replies;
	}

	/** Known holes in the latest page, including a preview still on its way. */
	private getMissing(chat: Chat, limit: number): Anchor[] {
		const first = chat.messages.at(-limit) ?? chat.messages[0];
		const missing: Anchor[] = [];
		if (this.store.isMissing(chat)) missing.push(chat.last!);
		const sent = chat.restoredSent;
		if (
			sent &&
			(!sent.expiresAt || sent.expiresAt > Date.now()) &&
			(!first || chat.messages.length < limit || sent.time >= first.time) &&
			!this.store.findMessage(chat, sent) &&
			!missing.some(key => toName(key) === toName(sent))
		) {
			missing.push(sent);
		}

		if (!first) return missing;
		// If the phone stopped early, known unread messages just before the
		// first one still fit on this page. Ask for the most recent ones.
		let room = limit - chat.messages.length;
		const unread = [...chat.missed.values()].sort((a, b) => b.order - a.order);
		for (const missed of unread) {
			if (missing[0]?.id === missed.id && !missing[0].fromMe) continue;
			if (missed.order < first.order) {
				if (room <= 0) break;
				room--;
			}

			missing.push({...missed, fromMe: false});
		}

		return missing;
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
		limit: number,
		check?: Chat['recheck'],
		probe?: {before: Anchor; address: string},
	): Promise<ProblemCode | undefined> {
		const before = probe?.before ?? check?.before ?? this.getOldest(chat);
		if (!before) {
			// Nothing was ever written there
			this.store.setWhole(chat);
			return undefined;
		}

		if (!this.phone.isConnected()) return 'not-connected';
		try {
			const range = probe && recentRange(chat, before.time);
			const key = this.toKey(chat, before);
			if (probe) key.remoteJid = probe.address;
			const id = await inTime(
				this.phone.askOlder(key, before.time, MESSAGES_PER_REQUEST),
				ASK_TIMEOUT_MS,
				'not-told',
			);
			remember(this.questions, id, {chatId: chat.id, check, limit, range}, 100);
			const hasCome = await this.waitFor(
				() =>
					this.answers.has(id) ||
					(!check &&
						!probe &&
						toName(this.getOldest(chat) ?? {}) !== toName(before)),
				timeout,
			);
			if (!hasCome) {
				this.silentUntil = Date.now() + SILENCE_MS;
				this.late.add(chat.id);
				return 'phone-silent';
			}

			const answer = this.answers.get(id);
			this.answers.delete(id);
			// An alternate page can fill holes but cannot end the main history.
			if (probe) return undefined;
			if (!check) this.noteEnd(chat, before, answer);
			// A very quick answer can arrive before the question id.
			else if (answer) this.advance(chat, check, answer, limit);

			return undefined;
		} catch {
			// It can still leave, and be answered later
			this.late.add(chat.id);
			return this.phone.isConnected() ? 'not-told' : 'not-connected';
		}
	}

	/** Only a reply for this chat can move its cursor or confirm its end. */
	private readAnswer(chat: Chat, before: Anchor, answer: Answer) {
		const anchors = answer.anchors.filter(
			anchor =>
				anchor.time <= before.time &&
				toName(anchor) !== toName(before) &&
				this.store.canBeOf(chat, anchor.jid),
		);
		const end = answer.chats.find(({id}) =>
			this.store.canBeOf(chat, id),
		)?.endOfHistoryTransferType;
		return {
			anchors,
			// Newest first, so take the last of those in the same second.
			oldest: anchors.at(-1),
			isEnd: end === End.COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY,
			isLimited:
				end ===
				End.COMPLETE_ON_DEMAND_SYNC_WITH_MORE_MSG_ON_PRIMARY_BUT_NO_ACCESS,
		};
	}

	/** Stop at the old page, not at the start of the conversation. */
	private advance(
		chat: Chat,
		check: NonNullable<Chat['recheck']>,
		answer: Answer,
		limit: number,
	): void {
		// A later batch or a second interruption may have opened a new gap.
		if (chat.recheck !== check) return;
		const {before, through} = check;
		const {anchors, oldest, isEnd, isLimited} = this.readAnswer(
			chat,
			before,
			answer,
		);
		let later = before;
		for (const earlier of anchors) {
			if (earlier.time === later.time)
				this.store.placeBefore(chat, earlier, later);
			later = earlier;
		}

		// Different messages can share a second. Only the actual boundary
		// or a strictly earlier message shows the page reached that far.
		const reached =
			through !== undefined &&
			anchors.some(
				anchor =>
					anchor.time < through.time ||
					(anchor.time === through.time && toName(anchor) === toName(through)),
			);
		// After a worker restart there may be no earlier boundary in memory.
		// In that case check just the requested page, not the entire chat.
		const filled =
			!through && oldest !== undefined && chat.messages.length >= limit;
		if (isEnd || reached || filled) {
			chat.recheck = undefined;
		} else if (oldest && !isLimited) {
			chat.recheck = {before: oldest, through};
		}
	}

	private noteEnd(chat: Chat, before: Anchor, answer?: Answer): void {
		if (!answer) return;
		const {oldest, isEnd, isLimited} = this.readAnswer(chat, before, answer);
		if (oldest) chat.reached = oldest;
		if (isEnd) {
			this.store.setWhole(chat);
		} else if (!oldest || isLimited) {
			// Stop paging, but keep the unread ids. The phone did not say
			// those messages were gone.
			chat.isWhole = true;
		}
	}

	/** @returns whether the question left */
	private async askLast(chats: readonly Chat[]): Promise<boolean> {
		const at = Date.now();
		for (const {id, last} of chats) {
			this.asked.set(id, {name: toName(last!), at});
		}

		const sent = await this.askById(
			chats.map(chat => ({chat, key: chat.last!})),
		);
		if (!sent) {
			for (const {id} of chats) this.asked.delete(id);
		}

		return sent;
	}

	private async askById(
		items: ReadonlyArray<{chat: Chat; key: Lookup}>,
	): Promise<boolean> {
		const keys = items.map(({chat, key}) => this.toKey(chat, key));
		const requested = items.map(({chat, key}) => ({
			chatId: chat.id,
			name: toName(key),
			range: key.range,
		}));
		this.pending.add(requested);
		try {
			const id = await inTime(
				this.phone.askAgain(keys),
				ASK_TIMEOUT_MS,
				'not-told',
			);
			remember(this.resends, id, requested, 100);
			return true;
		} catch {
			return false;
		} finally {
			this.pending.delete(requested);
		}
	}

	private toKey(chat: Chat, {id, fromMe, participant}: Lookup): WAMessageKey {
		return {remoteJid: this.store.getAddress(chat), id, fromMe, participant};
	}

	private add(messages: readonly WAMessage[], chat?: Chat): void {
		const changed = this.store.addMessages(messages, 'history', chat);
		for (const id of changed) {
			const chat = this.store.lookUp(id);
			if (!chat) continue;
			if (!this.store.isMissing(chat)) this.asked.delete(id);
			// The phone can return one original at a time, even minutes apart.
			const pending = this.lateReplies.get(chat);
			if (!pending) continue;
			for (const original of pending) {
				if (this.store.findMessage(chat, {id: original, fromMe: true})) {
					pending.delete(original);
					this.late.add(id);
				}
			}

			if (pending.size === 0) this.lateReplies.delete(chat);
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
