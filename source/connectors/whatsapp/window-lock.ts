import fs from 'node:fs/promises';
import path from 'node:path';
import {takePlace, type Leave} from '../../storage/with-lock.js';

export class OtherWindowError extends Error {
	override name = 'OtherWindowError';

	constructor() {
		super('WhatsApp is already open in another window: close it there first');
	}
}

/**
 * Lets one window at a time use WhatsApp. The keys change with every message: in
 * two places at once each would spoil those of the other, and the messages would
 * not open anymore. A window that is only suspended keeps its place.
 */
export class WindowLock {
	private readonly place: string;
	/** Also while it is being taken: a second time is the same one */
	private held: Promise<Leave> | undefined;
	private leaving: Promise<void> = Promise.resolve();

	constructor(place: string) {
		this.place = place;
	}

	/** @throws OtherWindowError if another window is using it */
	public async take(): Promise<void> {
		this.held ??= this.start();
		const {held} = this;
		try {
			await held;
		} catch (error) {
			if (this.held === held) this.held = undefined;
			throw error;
		}
	}

	public async leave(): Promise<void> {
		const {held} = this;
		if (held) {
			this.held = undefined;
			this.leaving = this.giveBack(held);
		}

		await this.leaving;
	}

	private async start(): Promise<Leave> {
		// It would find itself there
		await this.leaving.catch(() => undefined);
		await fs.mkdir(path.dirname(this.place), {recursive: true, mode: 0o700});
		const leave = await takePlace(this.place);
		if (!leave) throw new OtherWindowError();
		return leave;
	}

	private async giveBack(held: Promise<Leave>): Promise<void> {
		const leave = await held.catch(() => undefined);
		try {
			await leave?.();
		} catch (error) {
			// It is still of this window
			this.held ??= held;
			throw error;
		}
	}
}
