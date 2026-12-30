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
import {OtherWindowError, WindowLock} from './window-lock.js';

const logger = createContextualLogger('WhatsApp');
const FINISH_TIMEOUT_MS = 5000;
/** It is told to end by the system: more than this is not a slow computer */
const END_TIMEOUT_MS = 5000;

type Outcome = 'done' | 'failed' | 'late';

/** Waits for something, but not forever. */
const waitFor = async (ms: number, work: Promise<unknown>): Promise<Outcome> =>
	new Promise(resolve => {
		const timer = setTimeout(resolve, ms, 'late');
		const finish = (outcome: Outcome) => {
			clearTimeout(timer);
			resolve(outcome);
		};

		work.then(
			() => {
				finish('done');
			},
			() => {
				finish('failed');
			},
		);
	});

export class AlreadyLinkedError extends Error {
	override name = 'AlreadyLinkedError';

	constructor() {
		super(
			'WhatsApp is already linked to this computer. To change number: ai1 logout whatsapp, then log in again',
		);
	}
}

/** Only in memory they are of no use: the login did not work */
export class NotSavedError extends Error {
	override name = 'NotSavedError';

	constructor(options?: ErrorOptions) {
		super(
			'The keys of WhatsApp could not be saved: check the space on the disk, then try again',
			options,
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
 * them. Only one window at a time, and only one process: another one starts, or
 * another window gets in, only once the last one really is over.
 */
export class WhatsAppAccount {
	private readonly events: AccountEvents;
	private readonly options: AccountOptions;
	private readonly store: AccountStore;
	private readonly window: WindowLock;
	private process: WorkerProcess | undefined;
	/** The last one that started, that can still be there */
	private last: WorkerProcess | undefined;
	private isOpen = false;
	/** Whether it is a login: the phone is still to be told, if it goes wrong */
	private isLinking = false;
	private hasGivenUp = false;
	/** One thing at a time, in the order they were asked for */
	private turn: Promise<unknown> = Promise.resolve();

	constructor(events: AccountEvents, options: AccountOptions = {}) {
		this.events = events;
		this.options = options;
		this.store = new AccountStore(options.getKey);
		this.window = new WindowLock(getWindowPath());
	}

	/** @returns whether there is an account */
	public async open(): Promise<boolean> {
		return this.inTurn(async () => {
			// Someone asked before
			if (this.process) return true;
			await this.window.take();
			try {
				await this.endLast();
				const account = await this.store.load();
				if (account) this.start(account);
				else await this.window.leave();
				return account !== undefined;
			} catch (error) {
				await this.window.leave();
				throw error;
			}
		});
	}

	/**
	 * Starts without keys: nothing is kept until the phone says yes.
	 *
	 * @throws AlreadyLinkedError if there is an account, also from a moment ago
	 */
	public async openNew(): Promise<void> {
		return this.inTurn(async () => {
			this.store.hold();
			await this.window.take();
			if (await hasSavedAccount()) {
				await this.window.leave();
				throw new AlreadyLinkedError();
			}

			this.isLinking = true;
			this.start();
		});
	}

	/** From now on the keys are the ones of a computer that is linked. */
	public async keep(): Promise<void> {
		await this.store.release();
	}

	/**
	 * Closes after a login, that worked only if everything is on the disk.
	 *
	 * @throws NotSavedError if it is not, and there is still what to `discard`
	 */
	public async complete(): Promise<void> {
		return this.inTurn(async () => {
			// Now the phone can still be told
			await this.checkKept();
			const outcome = await this.endProcess();
			await this.checkKept();
			// One that is only slow has nothing more to say: its keys are kept
			if (outcome === 'failed' || this.hasGivenUp) {
				throw new WhatsAppError('failed');
			}

			await this.window.leave();
		});
	}

	/** Starts the process again, after it stopped. */
	public async restart(): Promise<void> {
		return this.inTurn(async () => {
			await this.endLast();
			await this.store.whenWritten();
			// Without a key it does not go on, and who asked is told by `giveUp`
			if (!this.isOpen || this.store.hasFailed()) return;
			// The file is the only place where its keys surely are
			const account = await this.store.load();
			if (!account) throw new Error(endTexts['logged-out']);
			// Someone may have left in the meantime
			if (this.isOpen) this.start(account);
		});
	}

	/** @throws if there is no process to ask to */
	public getProcess(): WorkerProcess {
		if (!this.process) throw new WhatsAppError('not-connected');
		return this.process;
	}

	/** Closes everything, leaving the keys for the next time. */
	public async close(): Promise<void> {
		this.isOpen = false;
		return this.inTurn(async () => {
			await this.endProcess();
			await this.store.whenWritten();
			await this.window.leave();
		});
	}

	/**
	 * Closes everything and forgets the keys.
	 *
	 * @throws OtherWindowError if another window is using them
	 */
	public async remove(): Promise<void> {
		this.isOpen = false;
		return this.inTurn(async () => {
			this.process = undefined;
			void this.last?.stop();
			await this.window.take();
			await this.store.remove();
			await this.endLast();
			await this.window.leave();
		});
	}

	/** Closes everything, with nothing left of a login that failed. */
	public async discard(): Promise<void> {
		try {
			await this.remove();
		} catch (error) {
			// What is there is not of this login
			if (!(error instanceof OtherWindowError)) throw error;
		}
	}

	private async inTurn<T>(work: () => Promise<T>): Promise<T> {
		const turn = this.turn.then(work);
		this.turn = turn.catch(() => undefined);
		return turn;
	}

	/** Lets it say what it has to, then ends it. */
	private async endProcess(): Promise<Outcome> {
		const {process} = this;
		this.isOpen = false;
		this.process = undefined;
		// It ended before, without being asked to
		const outcome = process
			? await waitFor(FINISH_TIMEOUT_MS, process.call('finish'))
			: 'failed';
		await this.endLast();
		return outcome;
	}

	/** @throws if it is still there: another one would use the same keys */
	private async endLast(): Promise<void> {
		const {last} = this;
		if (!last) return;
		if ((await waitFor(END_TIMEOUT_MS, last.stop())) !== 'done') {
			throw new WhatsAppError('failed');
		}

		this.last = undefined;
	}

	private async checkKept(): Promise<void> {
		try {
			await this.store.whenKept();
		} catch (error) {
			logger.error('The keys were not saved', error);
			throw new NotSavedError({cause: error});
		}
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
		this.last = process;
		this.isOpen = true;
		this.hasGivenUp = false;
	}

	private async pass(news: AccountNews): Promise<void> {
		// The login can still be refused while we wait for the last save.
		if (this.isLinking && news.type === 'over') this.hasGivenUp = true;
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
			// Another window has written its own, or has logged out
			const isChanged = error instanceof ChangedFileError;
			if (!isChanged && !this.store.hasFailed()) process.confirm(id, false);
			// Many were waiting for the same one, and who closes finds out there
			else if (this.isOpen && !this.hasGivenUp) {
				logger.error('The keys were not saved', error);
				this.giveUp(isChanged ? 'replaced' : 'not-saved');
			}
		}
	}

	/**
	 * Stops at once: without its place, or its keys, it would do damage. Also if
	 * the process ended on its own, or it would start again with the old ones.
	 */
	private giveUp(reason: EndCode): void {
		this.hasGivenUp = true;
		if (!this.isLinking) {
			void this.process?.stop();
			this.process = undefined;
		}

		this.events.onNews({type: 'over', reason});
	}
}
