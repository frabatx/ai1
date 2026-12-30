import type {Stats} from 'node:fs';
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
	while (!(await take(lock))) {
		const stats = await look(lock);
		if (stats && Date.now() - stats.mtimeMs > ABANDONED_MS) {
			await remove(lock, stats);
		}

		await wait(RETRY_MS);
	}
	/* eslint-enable no-await-in-loop */

	const mine = await look(lock);
	try {
		return await work();
	} finally {
		// After a pause of the computer it can be of someone else by now
		if (mine) await remove(lock, mine);
	}
}

async function take(lock: string): Promise<boolean> {
	try {
		await fs.mkdir(lock, {mode: 0o700});
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
		throw error;
	}
}

const look = async (lock: string): Promise<Stats | undefined> =>
	fs.stat(lock).catch(() => undefined);

/** Only the one that was seen, not another that took its place. */
async function remove(lock: string, seen: Stats): Promise<void> {
	const stats = await look(lock);
	if (stats?.ino !== seen.ino || stats.birthtimeMs !== seen.birthtimeMs) return;
	await fs.rmdir(lock).catch(() => undefined);
}
