import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Writes a file only its owner can read, whole or not at all, whenever the app
 * closes.
 */
export async function writeWhole(
	filePath: string,
	data: string | Uint8Array,
): Promise<void> {
	await fs.mkdir(path.dirname(filePath), {recursive: true, mode: 0o700});
	const temporary = `${filePath}.${randomUUID()}`;
	try {
		await fs.writeFile(temporary, data, {flag: 'wx', mode: 0o600});
		await fs.rename(temporary, filePath);
	} catch (error) {
		await fs.rm(temporary, {force: true});
		throw error;
	}
}

/** What is in a file, or nothing if there is none. */
export async function readIfThere(
	filePath: string,
): Promise<Uint8Array | undefined> {
	try {
		return await fs.readFile(filePath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
		throw error;
	}
}
