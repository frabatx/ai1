import fs from 'node:fs/promises';
import path from 'node:path';
import zod from 'zod';
import {ConfigManager} from '../../config.js';
import {SecretFile} from '../../storage/secret-file.js';

/** The two codes that Telegram gives to who wants to use an app of their own */
export type AppCodes = {
	readonly apiId: number;
	readonly apiHash: string;
};

/** All that stays on this computer: no names, no chats and no messages */
export type TelegramSession = AppCodes & {
	/** Whoever has it is logged in */
	readonly key: string;
};

const sessionShape = zod.object({
	apiId: zod.number(),
	apiHash: zod.string(),
	key: zod.string(),
});

/** What keeps someone logged in to Telegram, locked in a file */
export class SessionStore {
	private readonly filePath = path.join(
		ConfigManager.getInstance().getDataDir(),
		'telegram',
		'session',
	);

	private readonly file = new SecretFile(this.filePath, 'telegram');

	/** Only looks for the file: it does not open the Keychain. */
	public async exists(): Promise<boolean> {
		try {
			await fs.access(this.filePath);
			return true;
		} catch {
			return false;
		}
	}

	public async read(): Promise<TelegramSession | undefined> {
		const text = await this.file.read();
		if (text === undefined) return undefined;

		try {
			return sessionShape.parse(JSON.parse(text));
		} catch {
			// Why would repeat a part of it
			throw new Error('The Telegram session cannot be read');
		}
	}

	public async write(session: TelegramSession): Promise<void> {
		await this.file.write(JSON.stringify(session));
	}

	public async remove(): Promise<void> {
		await this.file.remove();
	}
}
