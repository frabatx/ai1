import {Buffer} from 'node:buffer';
import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	randomUUID,
} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {getSecretKey} from './secret-key.js';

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
	return Buffer.concat([
		decipher.update(file.subarray(tagEnd)),
		decipher.final(),
	]).toString('utf8');
}

/**
 * A file with a secret, such as what keeps someone logged in. Without the key,
 * which is not next to it, a copy of the file is of no use.
 */
export class SecretFile {
	private readonly filePath: string;
	private readonly name: string;
	private readonly getKey: () => Promise<Uint8Array>;
	private key: Promise<Uint8Array> | undefined;
	private written: string | undefined;
	private pending: Promise<void> = Promise.resolve();

	constructor(filePath: string, name: string, getKey = getSecretKey) {
		this.filePath = filePath;
		this.name = name;
		this.getKey = async () => getKey();
	}

	/** What is inside, or nothing if there is no file. */
	public async read(): Promise<string | undefined> {
		let data;
		try {
			data = await fs.readFile(this.filePath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw error;
		}

		this.written = unlock(await this.loadKey(), this.name, data);
		return this.written;
	}

	public async write(text: string): Promise<void> {
		// One at a time, and the last one stays
		const writing = this.pending.then(async () => this.replace(text));
		this.pending = writing.catch(() => undefined);
		return writing;
	}

	public async remove(): Promise<void> {
		await this.pending;
		this.written = undefined;
		await fs.rm(this.filePath, {force: true});
	}

	private async loadKey(): Promise<Uint8Array> {
		this.key ??= this.getKey();
		try {
			return await this.key;
		} catch (error) {
			// The Keychain can be unlocked the next time
			this.key = undefined;
			throw error;
		}
	}

	private async replace(text: string): Promise<void> {
		if (text === this.written) return;

		const data = lock(await this.loadKey(), this.name, text);
		await fs.mkdir(path.dirname(this.filePath), {recursive: true, mode: 0o700});
		// Whole or not at all, whenever the app closes
		const temporary = `${this.filePath}.${randomUUID()}`;
		try {
			await fs.writeFile(temporary, data, {mode: 0o600});
			await fs.rename(temporary, this.filePath);
		} catch (error) {
			await fs.rm(temporary, {force: true});
			throw error;
		}

		this.written = text;
	}
}
