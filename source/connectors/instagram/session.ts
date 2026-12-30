import fs from 'node:fs/promises';
import path from 'node:path';
import {ConfigManager} from '../../config.js';
import {SecretFile} from '../../storage/secret-file.js';
import type {getSecretKey} from '../../storage/secret-key.js';
import {createContextualLogger} from '../../utils/logger.js';
import type {RequestPause} from './request-guard.js';

export type SerializedState = Record<string, unknown>;

const logger = createContextualLogger('SessionStore');

/** What is kept on this computer of an account, for the next time. */
export class SessionStore {
	private readonly directory: string;
	private readonly file: SecretFile;

	constructor(username: string, getKey?: typeof getSecretKey) {
		// The same with capitals or without, as for Instagram and for some disks
		const user = username.toLowerCase();
		// It can also be an email or a number, but never a way to another folder
		const name = encodeURIComponent(user);
		if (/^\.+$/.test(name)) throw new Error('This is not a username');

		this.directory = path.join(
			ConfigManager.getInstance().getDataDir(),
			'instagram',
			name,
		);
		this.file = new SecretFile(
			path.join(this.directory, 'session'),
			`instagram/${user}`,
			getKey,
		);
	}

	public async saveSession(state: SerializedState): Promise<void> {
		// The constants are those of the app, always the latest
		const {constants, ...session} = state;
		await this.file.write(JSON.stringify(session));
	}

	/** The session, if there is one that can be read. */
	public async loadSession(): Promise<SerializedState | undefined> {
		const text = await this.file.read();
		return text === undefined
			? undefined
			: (JSON.parse(text) as SerializedState);
	}

	public async deleteSession(): Promise<void> {
		await this.file.remove();
	}

	/** Remembers a pause asked by Instagram, so that it outlives the app. */
	public async saveRequestPause(pause: RequestPause): Promise<void> {
		try {
			await fs.mkdir(this.directory, {recursive: true, mode: 0o700});
			await fs.writeFile(this.getPausePath(), JSON.stringify(pause), {
				mode: 0o600,
			});
		} catch (error) {
			logger.error('The pause of the requests was not saved', error);
		}
	}

	public async loadRequestPause(): Promise<RequestPause | undefined> {
		try {
			const {pausedUntil, strikes} = JSON.parse(
				await fs.readFile(this.getPausePath(), 'utf8'),
			) as RequestPause;
			return Number.isFinite(pausedUntil) && Number.isFinite(strikes)
				? {pausedUntil, strikes}
				: undefined;
		} catch {
			// Almost always missing: Instagram never asked to slow down
			return undefined;
		}
	}

	private getPausePath(): string {
		return path.join(this.directory, 'request-pause.json');
	}
}
