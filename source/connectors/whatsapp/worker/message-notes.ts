import {remember} from '../../../utils/remember.js';

/**
 * What is known of messages that may not be in memory. Each is of its own chat,
 * also once that becomes one with another. It forgets the oldest.
 */
export class MessageNotes<Note> {
	/** Of each message, by its name in the chat: who says it, and what */
	private readonly notes = new Map<
		string,
		ReadonlyMap<string, {readonly chatId: string; readonly note: Note}>
	>();

	private readonly findChatId: (chatId: string) => string;

	/** @param findChatId - the chat that took the place of one */
	constructor(findChatId: (chatId: string) => string) {
		this.findChatId = findChatId;
	}

	/** @param from - who says it: the last thing each one says counts */
	public add(chatId: string, name: string, note: Note, from = ''): void {
		const others = this.notes.get(name) ?? [];
		const mine = new Map([...others, [`${from} ${chatId}`, {chatId, note}]]);
		remember(this.notes, name, mine);
	}

	public get(chatId: string, name: string): Note[] {
		const id = this.findChatId(chatId);
		return [...(this.notes.get(name)?.values() ?? [])]
			.filter(one => this.findChatId(one.chatId) === id)
			.map(({note}) => note);
	}

	public delete(chatId: string, name: string): void {
		const id = this.findChatId(chatId);
		const others = [...(this.notes.get(name) ?? [])].filter(
			([, one]) => this.findChatId(one.chatId) !== id,
		);
		if (others.length > 0) this.notes.set(name, new Map(others));
		else this.notes.delete(name);
	}
}
