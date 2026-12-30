import {spawn} from 'node:child_process';
import {randomBytes, randomUUID} from 'node:crypto';
import {constants, type Stats} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {ConfigManager} from '../config.js';

const KEY_LENGTH = 32;
const KEY_PATTERN = /^[\da-f]{64}$/;
const NAME = 'ai1';
// What `security` answers when there is no such password
const NOT_FOUND = 44;

/** Where the key is kept, away from what it opens */
export type KeyStore = {
	/** The key, if there is one */
	readonly read: () => Promise<string | undefined>;
	/** Fails if there is one already, which must not be lost */
	readonly add: (key: string) => Promise<void>;
};

type Answer = {readonly code: number | undefined; readonly output: string};

const runSecurity = async (
	arguments_: string[],
	input?: string,
): Promise<Answer> =>
	new Promise((resolve, reject) => {
		const child = spawn('/usr/bin/security', arguments_, {
			stdio: ['pipe', 'pipe', 'ignore'],
		});
		let output = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			output += chunk;
		});
		child.once('error', reject);
		child.once('close', code => {
			resolve({code: code ?? undefined, output: output.trim()});
		});
		// It can close before reading
		child.stdin.on('error', () => undefined);
		child.stdin.end(input);
	});

/** The passwords of macOS, which it keeps locked while nobody is logged in. */
export const keychain: KeyStore = {
	async read() {
		const {code, output} = await runSecurity([
			'find-generic-password',
			'-s',
			NAME,
			'-a',
			NAME,
			'-w',
		]);
		if (code === NOT_FOUND) return undefined;
		if (code !== 0) throw new Error('The Keychain did not give the key');
		return output;
	},
	async add(key) {
		// Not as an argument: those of a program can be read by the others
		await runSecurity(
			['-i'],
			`add-generic-password -s ${NAME} -a ${NAME} -w ${key}\n`,
		);
		// In this mode it does not say whether it worked
		if ((await this.read()) !== key) {
			throw new Error('The Keychain did not take the key');
		}
	},
};

/** Windows has no such permissions, and no users with a number */
const isPrivate = (stats: Stats): boolean =>
	stats.isFile() &&
	(process.platform === 'win32' ||
		(stats.uid === process.getuid?.() && (stats.mode & 0o077) === 0));

/** A file only its owner can read, where there is no Keychain. */
export const makeKeyFile = (filePath: string): KeyStore => ({
	async read() {
		let file;
		try {
			if (process.platform === 'win32') {
				const entry = await fs.lstat(filePath);
				if (entry.isSymbolicLink()) throw new Error('it is a link');
			}

			file = await fs.open(
				filePath,
				constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
			);
			const stats = await file.stat();
			if (!isPrivate(stats)) {
				throw new Error('it must be a file that only you can read');
			}

			const key = await file.readFile('utf8');
			return key.trim();
		} catch (error) {
			const {code, message} = error as NodeJS.ErrnoException;
			if (code === 'ENOENT') return undefined;
			const reason = code === 'ELOOP' ? 'it is a link' : message;
			throw new Error(`Cannot use the key in ${filePath}: ${reason}`, {
				cause: error,
			});
		} finally {
			await file?.close();
		}
	},
	async add(key) {
		await fs.mkdir(path.dirname(filePath), {recursive: true, mode: 0o700});
		// Whole or not at all, and never in the place of another one
		const temporary = `${filePath}.${randomUUID()}`;
		await fs.writeFile(temporary, key, {flag: 'wx', mode: 0o600});
		try {
			await fs.link(temporary, filePath);
		} finally {
			await fs.rm(temporary);
		}
	},
});

/** `AI1_KEY_FILE` is for who has no Keychain, or cannot unlock it */
function getKeyStore(): KeyStore {
	const chosen = process.env['AI1_KEY_FILE'];
	if (chosen) return makeKeyFile(chosen);
	return process.platform === 'darwin'
		? keychain
		: makeKeyFile(path.join(ConfigManager.getInstance().getDataDir(), 'key'));
}

async function makeKey(store: KeyStore): Promise<string> {
	const key = randomBytes(KEY_LENGTH).toString('hex');
	try {
		await store.add(key);
		return key;
	} catch (error) {
		// Someone else may have made one in the meantime
		const other = await store.read();
		if (other === undefined) throw error;
		return other;
	}
}

/**
 * Reads the key.
 *
 * @param isNew - Makes one if there is none: only to lock, since a new one opens
 * nothing
 */
export async function getSecretKey(
	{isNew}: {isNew: boolean},
	store = getKeyStore(),
): Promise<Uint8Array> {
	const key = (await store.read()) ?? (isNew ? await makeKey(store) : '');
	if (!key) throw new Error('The key of this session is gone');
	if (!KEY_PATTERN.test(key)) throw new Error('The key is not a valid one');
	return Uint8Array.from(key.match(/../g)!, byte => Number.parseInt(byte, 16));
}
