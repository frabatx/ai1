import type {WAMessage, WAMessageKey} from 'baileys';
import type {Chat} from './chat-store.js';
import {normalizeJid} from './jid.js';

/** Who receives it can be without a network for a while, but not forever */
const MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_COUNT = 100;

/** Something that leaves from here, until it is surely there */
export class Sending {
	/** Over once WhatsApp says that it has it, in whichever way it does */
	public readonly confirmed: Promise<void>;
	public readonly startedAt = Date.now();
	public readonly chat: Chat;
	/** A later attempt can use the hidden id instead of the number. */
	public readonly addresses = new Set<string>();
	public message: WAMessage;
	/** Whether who sent it was told that it may not be there */
	public isUncertain = false;
	private confirm!: () => void;

	constructor(chat: Chat, message: WAMessage) {
		this.chat = chat;
		this.message = message;
		this.addresses.add(normalizeJid(message.key.remoteJid));
		this.confirmed = new Promise(resolve => {
			this.confirm = resolve;
		});
	}

	public setConfirmed(): void {
		this.confirm();
	}
}

/**
 * What is leaving, and what left without knowing how it ended: it may turn out
 * to have arrived. Each is of its own chat, because who writes in another one can
 * choose the same id.
 */
export class Outbox {
	private readonly sendings = new Set<Sending>();
	/** The same chat, also if it has become one with another in the meantime */
	private readonly isSame: (first: Chat, second: Chat) => boolean;

	constructor(isSame: (first: Chat, second: Chat) => boolean) {
		this.isSame = isSame;
	}

	/** Before it leaves: an answer can come at any time from then on. */
	public add(chat: Chat, message: WAMessage): Sending {
		const known = this.get(chat, message.key.id ?? '');
		if (known) {
			// It is tried again: the first time can still turn out to be good
			known.addresses.add(normalizeJid(message.key.remoteJid));
			known.message = message;
			return known;
		}

		const sending = new Sending(chat, message);
		this.sendings.add(sending);
		for (const oldest of this.sendings) {
			if (this.sendings.size <= MAX_COUNT) break;
			this.sendings.delete(oldest);
		}

		return sending;
	}

	public get(chat: Chat, id: string): Sending | undefined {
		this.forgetOld();
		return [...this.sendings].find(
			sending =>
				sending.message.key.id === id && this.isSame(sending.chat, chat),
		);
	}

	/** What WhatsApp talks about: it calls the chat as when it was sent there. */
	public getNamed({id, remoteJid, fromMe}: WAMessageKey): Sending | undefined {
		if (!fromMe) return undefined;
		this.forgetOld();
		const address = normalizeJid(remoteJid);
		return [...this.sendings].find(
			({message: {key}, addresses}) => key.id === id && addresses.has(address),
		);
	}

	public delete(sending: Sending): void {
		this.sendings.delete(sending);
	}

	private forgetOld(): void {
		for (const sending of this.sendings) {
			if (Date.now() - sending.startedAt > MAX_AGE_MS) this.delete(sending);
		}
	}
}
