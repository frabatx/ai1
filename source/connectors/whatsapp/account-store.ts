import fs from 'node:fs/promises';
import path from 'node:path';
import zod from 'zod';
import {ConfigManager} from '../../config.js';
import {SecretFile} from '../../storage/secret-file.js';
import type {getSecretKey} from '../../storage/secret-key.js';
import type {AccountChange, SavedAccount} from './protocol.js';

const accountFile = zod.object({
	version: zod.literal(1),
	credentials: zod.string(),
	chats: zod.string(),
	keys: zod.array(zod.tuple([zod.string(), zod.string()])),
});

const getDirectory = () =>
	path.join(ConfigManager.getInstance().getDataDir(), 'whatsapp');
const getAccountPath = () => path.join(getDirectory(), 'account');
export const getWindowPath = () => path.join(getDirectory(), 'window');

/** Whether this computer was linked to a phone, without opening the file. */
export async function hasSavedAccount(): Promise<boolean> {
	return fs.access(getAccountPath()).then(
		() => true,
		() => false,
	);
}

/**
 * What keeps this computer linked to the phone: who it is for WhatsApp, the keys
 * that open the messages and which chats there are. No message is ever in it.
 *
 * Keys change with every message, and one that is lost is a message that does
 * not open anymore: who saves something waits until it is on the disk.
 */
export class AccountStore {
	private readonly file: SecretFile;
	private readonly keys = new Map<string, string>();
	private credentials = '';
	private chats = '';
	private isHeld = false;
	private writing: Promise<void> = Promise.resolve();
	/** The write that has not started yet: it takes in all that comes */
	private next: Promise<void> | undefined;

	constructor(getKey?: typeof getSecretKey) {
		this.file = new SecretFile(getAccountPath(), 'whatsapp/account', getKey);
	}

	public async load(): Promise<SavedAccount | undefined> {
		// What was saved last is what counts
		await this.whenWritten();
		const text = await this.file.read();
		this.keys.clear();
		if (text === undefined) return undefined;

		const {credentials, chats, keys} = accountFile.parse(JSON.parse(text));
		this.credentials = credentials;
		this.chats = chats;
		for (const [name, value] of keys) this.keys.set(name, value);
		return {credentials, chats, keys};
	}

	/** Keeps everything in memory, until the phone says yes. */
	public hold(): void {
		this.isHeld = true;
	}

	public async release(): Promise<void> {
		this.isHeld = false;
		await this.save({});
	}

	/** @returns once it is on the disk, with all that came before */
	public async save({
		credentials,
		chats,
		keys = [],
	}: AccountChange): Promise<void> {
		this.credentials = credentials ?? this.credentials;
		this.chats = chats ?? this.chats;
		for (const [name, value] of keys) {
			if (value === null) this.keys.delete(name);
			else this.keys.set(name, value);
		}

		if (this.isHeld) return;
		this.next ??= this.writeAfter(this.writing);
		await this.next;
	}

	/** Once nothing is left to write. */
	public async whenWritten(): Promise<void> {
		await this.next?.catch(() => undefined);
		await this.writing;
	}

	public async remove(): Promise<void> {
		this.isHeld = true;
		await this.writing;
		await this.file.remove();
	}

	private async writeAfter(previous: Promise<void>): Promise<void> {
		const writing = (async () => {
			await previous;
			this.next = undefined;
			if (this.isHeld) return;
			const {credentials, chats} = this;
			const keys = [...this.keys];
			await this.file.write(
				JSON.stringify({version: 1, credentials, chats, keys}),
			);
		})();
		// The one after goes on also if this one fails
		this.writing = writing.catch(() => undefined);
		return writing;
	}
}
