import {Buffer} from 'node:buffer';
import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import fs from 'node:fs/promises';
import {getSecretKey} from './secret-key.js';
import {withLock} from './with-lock.js';
import {readIfThere, writeWhole} from './write-whole.js';

const ALGORITHM = 'aes-256-gcm';
// Changes if the format does
const HEADER = Buffer.from('AI1\u0001');
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;

/** Locks some text, tied to a name: it does not open under another one. */
export function lock(key: Uint8Array, name: string, text: string): Uint8Array {
	const nonce = randomBytes(NONCE_LENGTH);
	const cipher = createCipheriv(ALGORITHM, key, nonce);
	cipher.setAAD(Buffer.from(name));
	const content = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
	return Buffer.concat([HEADER, nonce, cipher.getAuthTag(), content]);
}

/** Opens what was locked with the same key and name, or throws. */
export function unlock(
	key: Uint8Array,
	name: string,
	data: Uint8Array,
): string {
	const file = Buffer.from(data);
	const nonceEnd = HEADER.length + NONCE_LENGTH;
	const tagEnd = nonceEnd + TAG_LENGTH;
	if (!file.subarray(0, HEADER.length).equals(HEADER) || file.length < tagEnd) {
		throw new Error('This file was not written by the app');
	}

	const decipher = createDecipheriv(
		ALGORITHM,
		key,
		file.subarray(HEADER.length, nonceEnd),
	);
	decipher.setAAD(Buffer.from(name));
	decipher.setAuthTag(file.subarray(nonceEnd, tagEnd));
	const content = decipher.update(file.subarray(tagEnd));
	try {
		return Buffer.concat([content, decipher.final()]).toString('utf8');
	} catch (error) {
		throw new Error('The key of this computer does not open this file', {
			cause: error,
		});
	}
}

/** Someone else has changed or removed a file since it was last seen here */
export class ChangedFileError extends Error {
	override name = 'ChangedFileError';
}

type Seen = {readonly text: string; readonly data: Uint8Array};

/**
 * A file with a secret, such as what keeps someone logged in. Without the key,
 * which is not next to it, a copy of the file is of no use.
 */
export class SecretFile {
	private readonly filePath: string;
	private readonly name: string;
	private readonly getKey: typeof getSecretKey;
	private key: Uint8Array | undefined;
	/** The file as it was read or written here the last time */
	private seen: Seen | undefined;
	private pending: Promise<void> = Promise.resolve();

	constructor(filePath: string, name: string, getKey = getSecretKey) {
		this.filePath = filePath;
		this.name = name;
		this.getKey = getKey;
	}

	/** What is inside, or nothing if there is no file. */
	public async read(): Promise<string | undefined> {
		const data = await readIfThere(this.filePath);
		if (!data) return undefined;

		this.key ??= await this.getKey({isNew: false});
		const text = unlock(this.key, this.name, data);
		this.seen = {text, data};
		return text;
	}

	/**
	 * The first time it can take the place of another one. Then only of its own:
	 * what someone else has removed must not come back.
	 */
	public async write(text: string): Promise<void> {
		// One at a time, and the last one stays
		const writing = this.pending.then(async () => this.replace(text));
		this.pending = writing.catch(() => undefined);
		return writing;
	}

	public async remove(): Promise<void> {
		await this.pending;
		this.seen = undefined;
		await withLock(this.filePath, async () =>
			fs.rm(this.filePath, {force: true}),
		);
	}

	private async replace(text: string): Promise<void> {
		const {seen} = this;
		if (text === seen?.text) return;

		// The Keychain can ask the user something: not while the others wait
		this.key ??= await this.getKey({isNew: true});
		const data = lock(this.key, this.name, text);
		await withLock(this.filePath, async () => {
			const current = seen && (await readIfThere(this.filePath));
			if (seen && !(current && Buffer.from(seen.data).equals(current))) {
				throw new ChangedFileError('Another window has changed this file');
			}

			await writeWhole(this.filePath, data);
		});
		this.seen = {text, data};
	}
}
