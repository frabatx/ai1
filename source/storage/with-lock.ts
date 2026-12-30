import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {setTimeout as wait} from 'node:timers/promises';
import {promisify} from 'node:util';
import zod from 'zod';
import {runPowerShell} from '../utils/windows.js';

const RETRY_MS = 20;
/** For a place that is free and taken again, over and over, while it looks */
const MAX_ROUNDS = 10;
/** Counted and not timed, or a pause of the computer would be a long wait */
const MAX_ATTEMPTS = 1500;
/** Before, a place was a folder: it does not say whose it is */
const OLD_FOLDER_MS = 10_000;

const ownerSchema = zod.object({
	pid: zod.number().int().positive(),
	/** Empty if it is not known */
	start: zod.string(),
	id: zod.uuid(),
});
type Owner = zod.infer<typeof ownerSchema>;

/** Gives back a place, if it is still of who took it */
export type Leave = () => Promise<void>;

const run = promisify(execFile);
let ownStart: Promise<string> | undefined;

/**
 * When a program started. Its number alone is not enough: once it is over, or
 * the computer starts again, the same number can be of another one.
 *
 * @returns nothing if it cannot be known
 */
async function getStart(pid: number): Promise<string> {
	try {
		if (process.platform === 'win32') {
			// A numeric pid from the OS or the validated owner record.
			return await runPowerShell(
				`(Get-Process -Id ${pid}).StartTime.ToUniversalTime().Ticks`,
			);
		}

		if (process.platform !== 'linux') {
			const {stdout} = await run('/bin/ps', ['-o', 'lstart=', '-p', `${pid}`], {
				// The same words, whoever asks
				env: {LC_ALL: 'C', TZ: 'UTC'},
			});
			return stdout.trim();
		}

		const [boot, stat] = await Promise.all([
			fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
			fs.readFile(`/proc/${pid}/stat`, 'utf8'),
		]);
		// After the name, that can have anything in it
		const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
		return fields[19] ? `${boot.trim()} ${fields[19]}` : '';
	} catch {
		return '';
	}
}

const isRunning = (pid: number): boolean => {
	try {
		// Nothing is sent: it only tells whether there is one
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== 'ESRCH';
	}
};

/** Only if it is sure: one that is suspended goes on as if nothing happened. */
async function isOver({pid, start}: Owner): Promise<boolean> {
	if (!isRunning(pid)) return true;
	const current = await getStart(pid);
	return start !== '' && current !== '' && start !== current;
}

const getCode = (error: unknown): string | undefined =>
	(error as NodeJS.ErrnoException).code;

/** @throws if the disk does not answer: it is not the same as a free place */
async function read(place: string): Promise<string | undefined> {
	try {
		if (process.platform === 'win32') {
			const stat = await fs.lstat(place);
			if (!stat.isFile() || stat.size > 1024) return undefined;
			return await fs.readFile(place, 'utf8');
		}

		return await fs.readlink(place);
	} catch (error) {
		// There is nothing, or it is not a link
		if (['ENOENT', 'EINVAL'].includes(getCode(error) ?? '')) return undefined;
		throw error;
	}
}

/** Publish the entire record at once. Windows does not need symlink privileges. */
async function claim(place: string, mine: string): Promise<void> {
	if (process.platform !== 'win32') return fs.symlink(mine, place);
	const temporary = path.join(path.dirname(place), randomUUID());
	await fs.writeFile(temporary, mine, {flag: 'wx', mode: 0o600});
	try {
		await fs.link(temporary, place);
	} finally {
		await fs.rm(temporary, {force: true}).catch(() => undefined);
	}
}

/**
 * The places still to be left, also for when the disk is back. Each only once at
 * a time: a second one could leave the place of who came after.
 */
const leftover = new Map<Leave, Promise<void> | undefined>();

async function leaveLater(leave: Leave): Promise<void> {
	const leaving =
		leftover.get(leave) ??
		leave().then(
			() => {
				leftover.delete(leave);
			},
			() => {
				leftover.set(leave, undefined);
			},
		);
	leftover.set(leave, leaving);
	await leaving;
}

/**
 * Takes a place that only one program at a time can have, and that is free again
 * once that program is over, also if it crashed.
 *
 * The owner record is published only if the name is still free.
 *
 * @param alive - the owners already found to be there, not to ask each time
 * @returns how to leave it, or nothing if someone else has it
 */
export async function takePlace(
	place: string,
	alive = new Set<string>(),
): Promise<Leave | undefined> {
	ownStart ??= getStart(process.pid);
	const owner: Owner = {
		pid: process.pid,
		start: await ownStart,
		id: randomUUID(),
	};
	const mine = JSON.stringify(owner);
	/* eslint-disable no-await-in-loop -- until it is known who has it */
	await Promise.all([...leftover.keys()].map(async leave => leaveLater(leave)));
	for (let round = 0; round < MAX_ROUNDS; round++) {
		try {
			await claim(place, mine);
			return async () => {
				if ((await read(place)) === mine) await fs.unlink(place);
			};
		} catch (error) {
			if (getCode(error) !== 'EEXIST') throw error;
		}

		if (!(await clear(place, alive))) return undefined;
	}
	/* eslint-enable no-await-in-loop */

	return undefined;
}

/** @returns whether the place of who is over was freed */
async function clear(place: string, alive: Set<string>): Promise<boolean> {
	const text = await read(place);
	if (text === undefined) return clearOldFolder(place);

	const owner = parseOwner(text);
	if (!owner) return false;
	const isThere = alive.has(text)
		? isRunning(owner.pid)
		: !(await isOver(owner));
	if (isThere) {
		alive.add(text);
		return false;
	}

	// Many can find it together, and one that is late would free the place of who
	// came after: who frees this one needs a place too, and looks again
	const leave = await takePlace(`${place}.${owner.id}`, alive);
	if (!leave) return false;
	try {
		if ((await read(place)) === text) await fs.unlink(place);
	} finally {
		// The place that counts is free anyway
		await leaveLater(leave);
	}

	return true;
}

function parseOwner(text: string): Owner | undefined {
	try {
		return ownerSchema.parse(JSON.parse(text));
	} catch {
		return undefined;
	}
}

async function clearOldFolder(place: string): Promise<boolean> {
	try {
		const stats = await fs.lstat(place);
		if (!stats.isDirectory()) return stats.isSymbolicLink();
		if (Date.now() - stats.mtimeMs < OLD_FOLDER_MS) return false;
		await fs.rmdir(place);
		return true;
	} catch (error) {
		// The folder disappeared or a new owner replaced it with a lock file.
		// Retry the exclusive claim, which will check the current owner.
		if (['ENOENT', 'ENOTDIR'].includes(getCode(error) ?? '')) return true;
		if (['ENOTEMPTY', 'EEXIST'].includes(getCode(error) ?? '')) return false;
		throw error;
	}
}

/**
 * Lets one window at a time, of all those open, work on a file. What takes long,
 * or waits for someone, has to be done before.
 */
export async function withLock<T>(
	filePath: string,
	work: () => Promise<T>,
	{attempts = MAX_ATTEMPTS}: {readonly attempts?: number} = {},
): Promise<T> {
	await fs.mkdir(path.dirname(filePath), {recursive: true, mode: 0o700});
	const alive = new Set<string>();
	/* eslint-disable no-await-in-loop -- until it is free */
	for (let attempt = 0; attempt < attempts; attempt++) {
		const leave = await takePlace(`${filePath}.lock`, alive);
		if (leave) {
			try {
				return await work();
			} finally {
				// What was done is done
				await leaveLater(leave);
			}
		}

		await wait(RETRY_MS);
	}
	/* eslint-enable no-await-in-loop */

	throw new Error(
		`Another window of the app is using ${path.basename(filePath)} and does not finish: close it, then try again`,
	);
}
