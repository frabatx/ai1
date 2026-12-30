import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

const RETRY_MS = 20;
/** The work takes a moment: after this long, who was at it has crashed */
const ABANDONED_MS = 10_000;

/**
 * Lets one window at a time, of all those open, work on a file. What takes long,
 * or waits for someone, has to be done before.
 */
export async function withLock<T>(
	filePath: string,
	work: () => Promise<T>,
): Promise<T> {
	await fs.mkdir(path.dirname(filePath), {recursive: true, mode: 0o700});
	// Only one can make a folder
	const lock = `${filePath}.lock`;
	/* eslint-disable no-await-in-loop -- until it is free */
	while (!(await take(lock))) await wait(RETRY_MS);
	/* eslint-enable no-await-in-loop */

	try {
		return await work();
	} finally {
		await remove(lock);
	}
}

async function take(lock: string): Promise<boolean> {
	try {
		await fs.mkdir(lock, {mode: 0o700});
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
	}

	const stats = await fs.stat(lock).catch(() => undefined);
	if (stats && Date.now() - stats.mtimeMs > ABANDONED_MS) await remove(lock);
	return false;
}

/** Another window can have removed it already. */
const remove = async (lock: string) =>
	fs.rmdir(lock).catch((error: unknown) => {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	});
