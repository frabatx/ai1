import {ChangedFileError} from '../../storage/secret-file.js';
import type {getSecretKey} from '../../storage/secret-key.js';
import {createContextualLogger} from '../../utils/logger.js';
import {AccountStore, getWindowPath, hasSavedAccount} from './account-store.js';
import {endTexts, WhatsAppError} from './problems.js';
import type {AccountChange, EndCode, SavedAccount} from './protocol.js';
import {
	WorkerProcess,
	type WorkerNews,
	type WorkerOptions,
} from './worker-process.js';
import {WindowLock} from './window-lock.js';

const logger = createContextualLogger('WhatsApp');
const FINISH_TIMEOUT_MS = 5000;

export class AlreadyLinkedError extends Error {
	override name = 'AlreadyLinkedError';

	constructor() {
		super(
			'WhatsApp is already linked to this computer. To change number: ai1 logout whatsapp, then log in again',
		);
	}
}

/** What the account does not answer on its own */
export type AccountNews = Exclude<WorkerNews, {type: 'save'}>;

type AccountEvents = {
	readonly onNews: (news: AccountNews) => void;
	/** The process is gone, without being asked to */
	readonly onGone: () => void;
};

export type AccountOptions = Pick<WorkerOptions, 'code' | 'start'> & {
	readonly getKey?: typeof getSecretKey;
};

/**
 * The account of this computer: its keys on the disk, and the process that uses
 * them. Only one window at a time, and only one process.
 */
export class WhatsAppAccount {
	private readonly events: AccountEvents;
	private readonly options: AccountOptions;
	private readonly store: AccountStore;
	private readonly window: WindowLock;
	private process: WorkerProcess | undefined;
	private isOpen = false;

	constructor(events: AccountEvents, options: AccountOptions = {}) {
		this.events = events;
		this.options = options;
		this.store = new AccountStore(options.getKey);
		this.window = new WindowLock(getWindowPath());
	}

	/** @returns whether there is an account */
	public async open(): Promise<boolean> {
		await this.window.take();
		this.isOpen = true;
		try {
			const account = await this.store.load();
			if (account) this.start(account);
			else await this.window.leave();
			return account !== undefined;
		} catch (error) {
			await this.window.leave();
			throw error;
		}
	}

	/**
	 * Starts without keys: nothing is kept until the phone says yes.
	 *
	 * @throws AlreadyLinkedError if there is an account, also from a moment ago
	 */
	public async openNew(): Promise<void> {
		this.store.hold();
		await this.window.take();
		if (await hasSavedAccount()) {
			await this.window.leave();
			throw new AlreadyLinkedError();
		}

		this.isOpen = true;
		this.start();
	}

	/** From now on the keys are the ones of a computer that is linked. */
	public async keep(): Promise<void> {
		await this.store.release();
	}

	/** Starts the process again, after it stopped. */
	public async restart(): Promise<void> {
		this.process?.stop();
		// The file is the only place where its keys surely are
		const account = await this.store.load();
		// Someone may have left in the meantime
		if (!this.isOpen) return;
		if (!account) throw new Error(endTexts['logged-out']);
		this.start(account);
	}

	/** @throws if there is no process to ask to */
	public getProcess(): WorkerProcess {
		if (!this.process) throw new WhatsAppError('not-connected');
		return this.process;
	}

	/** Closes everything, leaving the keys for the next time. */
	public async close(): Promise<void> {
		const {process} = this;
		this.isOpen = false;
		this.process = undefined;
		if (process) {
			const timeout = new Promise(resolve => {
				setTimeout(resolve, FINISH_TIMEOUT_MS).unref();
			});
			await Promise.race([
				process.call('finish').catch(() => undefined),
				timeout,
			]);
			process.stop();
		}

		await this.store.whenWritten();
		await this.window.leave();
	}

	/**
	 * Closes everything and forgets the keys.
	 *
	 * @throws OtherWindowError if another window is using them
	 */
	public async remove(): Promise<void> {
		this.isOpen = false;
		this.process?.stop();
		this.process = undefined;
		await this.window.take();
		await this.store.remove();
		await this.window.leave();
	}

	/** Closes everything, with nothing left of a login that failed. */
	public async discard(): Promise<void> {
		this.isOpen = false;
		this.process?.stop();
		this.process = undefined;
		await this.store.remove();
		await this.window.leave();
	}

	private start(account?: SavedAccount): void {
		const process = new WorkerProcess({
			...this.options,
			account,
			onNews: news => {
				if (news.type === 'save') void this.save(process, news);
				else void this.pass(news);
			},
			onGone: () => {
				logger.error('The process stopped');
				this.process = undefined;
				this.events.onGone();
			},
		});
		this.process = process;
	}

	private async pass(news: AccountNews): Promise<void> {
		if (news.type === 'over' && news.reason === 'logged-out') {
			// Its keys open nothing anymore, and what it knew has to go with them
			try {
				await this.remove();
			} catch (error) {
				logger.error('The keys were not deleted', error);
			}
		}

		this.events.onNews(news);
	}

	private async save(
		process: WorkerProcess,
		{id, change}: {id: number; change: AccountChange},
	): Promise<void> {
		try {
			await this.store.save(change);
			process.confirm(id, true);
		} catch (error) {
			// Many were waiting for the same one
			if (this.process !== process) return;
			logger.error('The keys were not saved', error);
			// Another window has written its own, or has logged out
			if (error instanceof ChangedFileError) this.giveUp('replaced');
			else if (this.store.hasFailed()) this.giveUp('not-saved');
			else process.confirm(id, false);
		}
	}

	/** Stops at once: without its place, or its keys, it would do damage. */
	private giveUp(reason: EndCode): void {
		this.process?.stop();
		this.process = undefined;
		this.events.onNews({type: 'over', reason});
	}
}
