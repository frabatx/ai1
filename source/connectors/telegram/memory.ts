import type {tl} from '@mtcute/core';
import type {ConnectorEvents} from '../../chat/connector.js';
import type {Message} from '../../chat/types.js';
import {getUpdated} from '../../chat/thread-utils.js';
import {remember} from '../../utils/remember.js';
import {Chats} from './chats.js';
import {Journal} from './journal.js';
import type {FileToGet} from './media-parser.js';
import {
	getNumber,
	parseMessage,
	toMessageId,
	toOpened,
	toThreadId,
	wasOpened,
} from './message-parser.js';
import {isChannelId, People} from './people.js';

/** Each photo is in a few sizes */
const MAX_FILES = 20_000;

/** The part that all the lists of Telegram have in common */
type Answer = {
	readonly messages: readonly tl.TypeMessage[];
	readonly users: tl.TypeUser[];
	readonly chats: tl.TypeChat[];
};

type Known = {
	readonly message: Message;
	/** When the answer it comes from was asked for, or when it came on its own */
	readonly askedAt: number;
};

/**
 * Where the numbers of a chat are counted: each channel on its own, and people
 * and small groups all together. Of these Telegram often says only the number,
 * and not which chat it is in.
 *
 * @returns the channel, or nothing for all the others
 */
export const toChannel = (threadId: string): string | undefined =>
	isChannelId(threadId) ? threadId : undefined;

const toKey = (channel: string | undefined, number: number): string =>
	channel ? toMessageId(channel, number) : String(number);

/**
 * What is known of the chats. It is only here, and it is lost when the app
 * closes: the list of chats brings it back.
 */
export class Memory {
	public readonly people = new People();
	public readonly chats = new Chats({
		people: this.people,
		getMessage: id => this.getMessage(id),
		getLatest: (threadId, maxNumber) => this.getLatest(threadId, maxNumber),
		countReceived: (threadId, after, until) =>
			this.countReceived(threadId, after, until),
	});

	/** By chat, so that a busy one does not make the others be forgotten */
	private readonly messages = new Map<string, Map<string, Known>>();
	private readonly files = new Map<string, FileToGet>();
	private readonly journal = new Journal<Message>();

	/**
	 * Takes note of some messages that were asked for. Of two answers the one
	 * asked last counts, whichever comes first.
	 *
	 * @param askedAt - From `performance.now()`, before asking for them
	 * @returns the messages as they are now, oldest first
	 */
	public addMessages(answer: Answer, askedAt: number): Message[] {
		return this.takeIn(answer, askedAt).here;
	}

	/** Takes note of a message that has just arrived. */
	public addMessage(raw: tl.TypeMessage): Message | undefined {
		const message = this.parse(raw);
		return message && this.store(message, performance.now());
	}

	/**
	 * Takes note that some messages no longer exist: an answer asked before can
	 * still bring them.
	 */
	public noteMissing(
		channel: string | undefined,
		numbers: readonly number[],
	): void {
		for (const number of numbers) {
			this.journal.note(toKey(channel, number), () => undefined);
		}
	}

	/** Takes note of what someone wrote in the place of what there was. */
	public editMessage(raw: tl.TypeMessage): Message | undefined {
		const message = this.addMessage(raw);
		if (message) {
			this.journal.note(
				toKey(toChannel(message.threadId), raw.id),
				() => message,
			);
		}

		return message;
	}

	/**
	 * Changes some messages: those known here, and also those that an answer is
	 * about to bring as they were.
	 *
	 * @returns those known here that are no longer the same
	 */
	public change(
		channel: string | undefined,
		numbers: readonly number[],
		change: (message: Message) => Message,
	): Message[] {
		for (const number of numbers) {
			this.journal.note(toKey(channel, number), change);
		}

		return this.findMessages(channel, numbers).flatMap(message => {
			const changed = change(message);
			// All the rest is still as old as it was
			const {askedAt} = this.getKnown(message.id)!;
			return changed === message ? [] : [this.store(changed, askedAt)];
		});
	}

	/** @returns the ids of the chats, in the same order */
	public addDialogs(
		{dialogs, ...answer}: Answer & {readonly dialogs: readonly tl.TypeDialog[]},
		askedAt: number,
	): string[] {
		const {gone} = this.takeIn(answer, askedAt);
		const ids = dialogs
			.filter(dialog => dialog._ === 'dialog')
			.map(dialog => this.chats.learn(dialog, askedAt));
		// When they were taken back nobody could say which chat they were in
		for (const {id, threadId, isOutgoing} of gone) {
			if (this.chats.isLast(threadId, id)) {
				this.chats.forget(threadId, [id], isOutgoing ? [] : [id]);
			}
		}

		return ids.filter(id => !this.people.get(id)?.isReplaced);
	}

	public getMessage(id: string): Message | undefined {
		return this.getKnown(id)?.message;
	}

	/** The latest message of a chat, among those not after a number. */
	public getLatest(
		threadId: string,
		maxNumber = Infinity,
		authorId?: string,
	): Message | undefined {
		let latest: Message | undefined;
		for (const {message} of this.messages.get(threadId)?.values() ?? []) {
			if (authorId !== undefined && message.userId !== authorId) continue;
			const number = getNumber(message.id);
			if (number > maxNumber) continue;
			if (!latest || number > getNumber(latest.id)) latest = message;
		}

		return latest;
	}

	/** The messages known here, by their numbers. */
	public findMessages(
		channel: string | undefined,
		numbers: readonly number[],
	): Message[] {
		const threadIds = channel
			? [channel]
			: [...this.messages.keys()].filter(id => !isChannelId(id));
		return threadIds
			.flatMap(threadId =>
				numbers.map(number => this.getMessage(toMessageId(threadId, number))),
			)
			.filter(message => message !== undefined);
	}

	/** Takes out what was taken back, and says from which chats. */
	public forget(
		channel: string | undefined,
		numbers: readonly number[],
	): Array<ConnectorEvents['removal'][0]> {
		this.noteMissing(channel, numbers);
		const known = this.findMessages(channel, numbers);
		const received = new Set(
			known.filter(({isOutgoing}) => !isOutgoing).map(({id}) => id),
		);
		const threadIds = channel
			? [channel]
			: [...new Set(known.map(({threadId}) => threadId))];
		return threadIds.map(threadId => {
			const messageIds = channel
				? numbers.map(number => toMessageId(channel, number))
				: known.filter(one => one.threadId === threadId).map(({id}) => id);
			for (const id of messageIds) this.messages.get(threadId)?.delete(id);
			this.chats.forget(
				threadId,
				messageIds,
				messageIds.filter(id => received.has(id)),
			);
			return {threadId, messageIds};
		});
	}

	public getFile(ref: string): FileToGet | undefined {
		return this.files.get(ref);
	}

	/** What an answer brings: what is still there, and what no longer is */
	private takeIn(
		{messages, ...others}: Answer,
		askedAt: number,
	): {here: Message[]; gone: Message[]} {
		this.people.learn(others, askedAt);
		const here: Message[] = [];
		const gone: Message[] = [];
		// What a reply answers comes before it
		for (const raw of [...messages].sort((a, b) => a.id - b.id)) {
			const message = this.parse(raw);
			if (!message) continue;
			const key = toKey(toChannel(message.threadId), raw.id);
			const current = this.journal.replay(key, askedAt, message);
			const known = this.getKnown(message.id);
			if (!current) gone.push(message);
			else if (known && known.askedAt > askedAt) here.push(known.message);
			else here.push(this.store(current, askedAt));
		}

		return {here, gone};
	}

	private getKnown(id: string): Known | undefined {
		return this.messages.get(toThreadId(id))?.get(id);
	}

	private parse(raw: tl.TypeMessage): Message | undefined {
		return parseMessage(raw, {
			people: this.people,
			getKnown: id => this.getMessage(id),
			keepFile: (ref, file) => {
				remember(this.files, ref, file, MAX_FILES);
			},
		});
	}

	/** What was opened stays so, also if Telegram does not know it yet. */
	private store(message: Message, askedAt: number): Message {
		const {id, threadId} = message;
		const known = this.messages.get(threadId) ?? new Map<string, Known>();
		this.messages.set(threadId, known);
		const before = known.get(id)?.message;
		const updated = before ? getUpdated(before, message) : message;
		const current = before && wasOpened(before) ? toOpened(updated) : updated;
		remember(known, id, {message: current, askedAt});
		return current;
	}

	/** How many messages of the others are known, among those between two */
	private countReceived(
		threadId: string,
		after: number,
		until = Infinity,
	): number {
		return [...(this.messages.get(threadId)?.values() ?? [])].filter(
			({message: {id, isOutgoing}}) =>
				!isOutgoing && getNumber(id) > after && getNumber(id) <= until,
		).length;
	}
}
