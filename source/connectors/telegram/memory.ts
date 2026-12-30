import type {tl} from '@mtcute/core';
import type {Message} from '../../chat/types.js';
import {remember} from '../../utils/remember.js';
import {Chats} from './chats.js';
import type {FileToGet} from './media-parser.js';
import {
	getNumber,
	parseMessage,
	toMessageId,
	toThreadId,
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
	});

	/** By chat, so that a busy one does not make the others be forgotten */
	private readonly messages = new Map<string, Map<string, Message>>();
	private readonly files = new Map<string, FileToGet>();

	/** @returns the messages, oldest first */
	public addMessages({messages, ...others}: Answer): Message[] {
		this.people.learn(others);
		return (
			[...messages]
				// What a reply answers comes before it
				.sort((a, b) => a.id - b.id)
				.map(message => this.addMessage(message))
				.filter(message => message !== undefined)
		);
	}

	public addMessage(raw: tl.TypeMessage): Message | undefined {
		const message = parseMessage(raw, {
			people: this.people,
			getKnown: id => this.getMessage(id),
			keepFile: (ref, file) => {
				remember(this.files, ref, file, MAX_FILES);
			},
		});
		if (message) this.replaceMessage(message);
		return message;
	}

	/** Puts a message as it is now in the place of what it was. */
	public replaceMessage(message: Message): void {
		const {id, threadId} = message;
		const known = this.messages.get(threadId) ?? new Map<string, Message>();
		remember(known, id, message);
		this.messages.set(threadId, known);
	}

	/** @returns the ids of the chats, in the same order */
	public addDialogs({
		dialogs,
		...answer
	}: Answer & {readonly dialogs: readonly tl.TypeDialog[]}): string[] {
		this.addMessages(answer);
		return dialogs
			.filter(dialog => dialog._ === 'dialog')
			.map(dialog => this.chats.learn(dialog))
			.filter(id => !this.people.get(id)?.isReplaced);
	}

	public getMessage(id: string): Message | undefined {
		return this.messages.get(toThreadId(id))?.get(id);
	}

	/** The latest message of a chat, among those not after a number. */
	public getLatest(
		threadId: string,
		maxNumber = Infinity,
	): Message | undefined {
		let latest: Message | undefined;
		for (const message of this.messages.get(threadId)?.values() ?? []) {
			const number = getNumber(message.id);
			if (number > maxNumber) continue;
			if (!latest || number > getNumber(latest.id)) latest = message;
		}

		return latest;
	}

	/** The messages of a chat after a number, oldest first. */
	public getAfter(threadId: string, number: number): Message[] {
		return [...(this.messages.get(threadId)?.values() ?? [])]
			.filter(({id}) => getNumber(id) > number)
			.sort((a, b) => getNumber(a.id) - getNumber(b.id));
	}

	/**
	 * Finds messages only by their numbers. Those of people and small groups are
	 * all in the same count, and Telegram does not say which chat they are in.
	 */
	public findByNumbers(numbers: readonly number[]): Message[] {
		return [...this.messages.keys()]
			.filter(threadId => !isChannelId(threadId))
			.flatMap(threadId =>
				numbers.map(number => this.getMessage(toMessageId(threadId, number))),
			)
			.filter(message => message !== undefined);
	}

	/** Takes out what was taken back. */
	public forgetMessages(threadId: string, ids: readonly string[]): void {
		for (const id of ids) this.messages.get(threadId)?.delete(id);
		const latest = this.getLatest(threadId);
		this.chats.forgetLast(threadId, ids, latest);
	}

	public getFile(ref: string): FileToGet | undefined {
		return this.files.get(ref);
	}
}
