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
	private giveBack: Leave | undefined;

	constructor(place: string) {
		this.place = place;
	}

	/** @throws OtherWindowError if another window is using it */
	public async take(): Promise<void> {
		if (this.giveBack) return;
		await fs.mkdir(path.dirname(this.place), {recursive: true, mode: 0o700});
		this.giveBack = await takePlace(this.place);
		if (!this.giveBack) throw new OtherWindowError();
	}

	public async leave(): Promise<void> {
		const {giveBack} = this;
		this.giveBack = undefined;
		await giveBack?.();
	}
}
