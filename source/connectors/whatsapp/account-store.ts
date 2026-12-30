import fs from 'node:fs/promises';
import path from 'node:path';
import zod from 'zod';
import {ConfigManager} from '../../config.js';
import {ChangedFileError, SecretFile} from '../../storage/secret-file.js';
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

type Content = {
	readonly credentials: string;
	readonly chats: string;
	readonly keys: ReadonlyMap<string, string>;
};
const empty: Content = {credentials: '', chats: '', keys: new Map()};

/** @returns a new one: the old one is what counts until it is written */
function apply(content: Content, changes: readonly AccountChange[]): Content {
	let {credentials, chats} = content;
	const keys = new Map(content.keys);
	for (const next of changes) {
		credentials = next.credentials ?? credentials;
		chats = next.chats ?? chats;
		for (const [name, value] of next.keys ?? []) {
			if (value === null) keys.delete(name);
			else keys.set(name, value);
		}
	}

	return {credentials, chats, keys};
}

/** The chats can be saved the next time, but a key is needed at once */
const isVital = ({credentials, keys = []}: AccountChange): boolean =>
	credentials !== undefined || keys.length > 0;

/**
 * What keeps this computer linked to the phone: who it is for WhatsApp, the keys
 * that open the messages and which chats there are. No message is ever in it.
 *
 * Keys change with every message, and one that is lost is a message that does
 * not open anymore: who saves something waits until it is on the disk. If one
 * cannot be written nothing else is, until it starts again from what is there.
 */
export class AccountStore {
	private readonly file: SecretFile;
	/** As on the disk */
	private kept = empty;
	/** What is not there yet */
	private waiting: AccountChange[] = [];
	/** A key that was lost: nothing is written anymore */
	private failure: Error | undefined;
	/** How the last write went wrong, also for what can wait */
	private lastProblem: Error | undefined;
	private isHeld = false;
	/** Whether the file on the disk, if there is one, is of someone else */
	private isNew = false;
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
		this.waiting = [];
		this.failure = undefined;
		this.lastProblem = undefined;
		this.isHeld = false;
		this.kept = empty;
		this.isNew = text === undefined;
		if (text === undefined) return undefined;

		const {credentials, chats, keys} = accountFile.parse(JSON.parse(text));
		this.kept = {credentials, chats, keys: new Map(keys)};
		return {credentials, chats, keys};
	}

	/** Whether a key was lost: what is in memory is no longer what is there. */
	public hasFailed(): boolean {
		return this.failure !== undefined;
	}

	/** For a new account: everything is in memory, until the phone says yes. */
	public hold(): void {
		this.isHeld = true;
		this.isNew = true;
	}

	public async release(): Promise<void> {
		this.isHeld = false;
		await this.save({});
	}

	/** @returns once it is on the disk, with all that came before */
	public async save(change: AccountChange): Promise<void> {
		if (this.failure) throw this.failure;
		this.waiting.push(change);
		if (this.isHeld) return;
		this.next ??= this.writeAfter(this.writing);
		await this.next;
	}

	/** Once nothing is left to write. */
	public async whenWritten(): Promise<void> {
		await this.next?.catch(() => undefined);
		await this.writing;
	}

	/** @throws if something of what was saved is not on the disk */
	public async whenKept(): Promise<void> {
		await this.whenWritten();
		const problem = this.failure ?? this.lastProblem;
		if (problem) throw problem;
	}

	/** Only what is of this account, and once: then it can be of another one. */
	public async remove(): Promise<void> {
		this.isHeld = true;
		await this.writing;
		if (this.isNew) return;
		await this.file.remove();
		this.isNew = true;
	}

	private async writeAfter(previous: Promise<void>): Promise<void> {
		const writing = (async () => {
			await previous;
			this.next = undefined;
			if (this.failure) throw this.failure;
			if (this.isHeld) return;
			const changes = this.waiting;
			this.waiting = [];
			const content = apply(this.kept, changes);
			try {
				await this.file.write(
					JSON.stringify({version: 1, ...content, keys: [...content.keys]}),
				);
			} catch (error) {
				this.lastProblem = error as Error;
				if (error instanceof ChangedFileError) this.isNew = true;
				if (changes.some(change => isVital(change))) {
					this.failure = error as Error;
				}

				throw error;
			}

			this.kept = content;
			this.isNew = false;
			this.lastProblem = undefined;
		})();
		// The one after goes on also if this one fails
		this.writing = writing.catch(() => undefined);
		return writing;
	}
}
