import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import process from 'node:process';
import {withLock} from '../../storage/with-lock.js';
import {readIfThere, writeWhole} from '../../storage/write-whole.js';

const BEAT_MS = 15_000;
/** Whoever has not said to be there for this long has crashed */
const ABANDONED_MS = 2 * 60_000;

export class OtherWindowError extends Error {
	override name = 'OtherWindowError';

	constructor() {
		super('WhatsApp is already open in another window: close it there first');
	}
}

const isRunning = (pid: number): boolean => {
	try {
		// Nothing is sent: it only tells whether there is one
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
};

/**
 * Lets one window at a time use WhatsApp. The keys change with every message: in
 * two places at once each would spoil those of the other, and the messages would
 * not open anymore.
 */
export class WindowLock {
	private readonly filePath: string;
	private readonly mine = `${process.pid} ${randomUUID()}`;
	private readonly onLost: () => void;
	private timer: NodeJS.Timeout | undefined;

	/** @param onLost - when another window took its place, after a long pause */
	constructor(filePath: string, onLost: () => void = () => {}) {
		this.filePath = filePath;
		this.onLost = onLost;
	}

	/** @throws OtherWindowError if another window is using it */
	public async take(): Promise<void> {
		await withLock(this.filePath, async () => {
			if (await this.isTaken()) throw new OtherWindowError();
			await writeWhole(this.filePath, this.mine);
		});
		clearInterval(this.timer);
		this.timer = setInterval(() => {
			void this.beat();
		}, BEAT_MS);
		// It must not keep the app open
		this.timer.unref();
	}

	public async leave(): Promise<void> {
		clearInterval(this.timer);
		await withLock(this.filePath, async () => {
			if (await this.isMine()) await fs.rm(this.filePath, {force: true});
		});
	}

	/** Says that this window is still there. */
	public async beat(): Promise<void> {
		try {
			if (await this.isMine()) {
				const now = new Date();
				await fs.utimes(this.filePath, now, now);
				return;
			}
		} catch {
			// The disk may be back at the next one
			return;
		}

		clearInterval(this.timer);
		this.onLost();
	}

	private async isMine(): Promise<boolean> {
		return (await this.read()) === this.mine;
	}

	private async read(): Promise<string | undefined> {
		const data = await readIfThere(this.filePath);
		return data && new TextDecoder().decode(data);
	}

	private async isTaken(): Promise<boolean> {
		const text = await this.read();
		if (text === undefined || text === this.mine) return false;

		const pid = Number.parseInt(text, 10);
		const {mtimeMs} = await fs.stat(this.filePath);
		return pid > 0 && isRunning(pid) && Date.now() - mtimeMs < ABANDONED_MS;
	}
}
