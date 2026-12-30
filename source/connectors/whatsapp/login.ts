import type {LoginScreen} from '../../ui/components/qr-login.js';
import {getErrorText} from '../../utils/error-text.js';
import {createContextualLogger} from '../../utils/logger.js';
import {hasSavedAccount} from './account-store.js';
import {
	AlreadyLinkedError,
	NotSavedError,
	WhatsAppAccount,
	type AccountNews,
	type AccountOptions,
} from './account.js';
import {dropTexts, endTexts, WhatsAppError} from './problems.js';
import type {EndCode} from './protocol.js';
import {OtherWindowError} from './window-lock.js';

/** How many times in a row the connection can fail before giving up */
const MAX_FAILURES = 3;
/** The code is not left on screen, changing over and over, forever */
const CODE_TIMEOUT_MS = 10 * 60_000;
/** Then the rest comes while the app is open */
const CHATS_TIMEOUT_MS = 2 * 60_000;
/** Leaving must not take long when there is no network */
const GOODBYE_TIMEOUT_MS = 20_000;

const risk = [
	'WhatsApp allows only its own apps: it can block the number of who uses another',
	'one, for some time or forever. It is your number and your choice.',
	'If you go on, write yes.',
];

const logger = createContextualLogger('WhatsAppLogin');

/** Waits for the account to say something, or for a reason to stop. */
class Waiter {
	private settle: ((error?: Error) => void) | undefined;
	private outcome: {readonly error?: Error} | undefined;

	public finish(error?: Error): void {
		this.outcome ??= {error};
		this.settle?.(error);
	}

	public async wait(): Promise<void> {
		return new Promise((resolve, reject) => {
			this.settle = error => {
				if (error) reject(error);
				else resolve();
			};

			if (this.outcome) this.settle(this.outcome.error);
		});
	}
}

const loginEndTexts: Readonly<Partial<Record<EndCode, string>>> = {
	// To who is logging in it cannot say to log in
	'logged-out': 'WhatsApp did not accept this computer: try again',
	'not-saved': new NotSavedError().message,
};
const stillOnPhone =
	'Your phone may still have this computer among the linked devices: on your phone, remove it from there';

/**
 * Links this computer to the phone of who frames the code. Only who has written
 * that they accept the risk gets there, and the keys are on the disk only once
 * the phone has said yes.
 */
export async function logIn(
	screen: LoginScreen,
	options?: AccountOptions,
): Promise<string> {
	if (await hasSavedAccount()) throw new AlreadyLinkedError();

	const answer = await screen.ask({label: 'Go on', help: risk});
	if (answer.trim().toLowerCase() !== 'yes') {
		throw new Error('you did not write yes, and nothing was sent to WhatsApp');
	}

	const waiter = new Waiter();
	let timer = setTimeout(() => {
		waiter.finish(new Error('nobody framed the code'));
	}, CODE_TIMEOUT_MS);
	let failures = 0;
	let keeping: Promise<void> | undefined;
	let isOut = false;
	const account = new WhatsAppAccount(
		{
			onNews(news: AccountNews) {
				switch (news.type) {
					case 'code': {
						failures = 0;
						screen.showCode(news.text);
						return;
					}

					case 'linked': {
						screen.showProgress('Your phone said yes: getting your chats...');
						clearTimeout(timer);
						timer = setTimeout(() => {
							waiter.finish();
						}, CHATS_TIMEOUT_MS);
						keeping = account.keep();
						keeping.catch((error: unknown) => {
							waiter.finish(error as Error);
						});
						return;
					}

					case 'settled': {
						waiter.finish();
						return;
					}

					case 'over': {
						const {reason} = news;
						isOut = reason === 'logged-out';
						const text = loginEndTexts[reason] ?? endTexts[reason];
						waiter.finish(new Error(text));
						return;
					}

					case 'status': {
						const {reason} = news;
						if (keeping !== undefined || !reason) return;
						if (reason === 'blocked' || ++failures >= MAX_FAILURES) {
							waiter.finish(new Error(dropTexts[reason]));
						}

						return;
					}

					default:
					// The chats are not for this screen
				}
			},
			onGone() {
				waiter.finish(new WhatsAppError('failed'));
			},
		},
		options,
	);
	const leave = () => {
		waiter.finish(new Error('it was interrupted'));
	};

	screen.signal.addEventListener('abort', leave, {once: true});
	try {
		screen.showProgress('Asking WhatsApp for the code to frame...');
		await account.openNew();
		await waiter.wait();
		await keeping;
		await account.complete();
	} catch (error) {
		// Without the yes of the phone, or half way, the keys are of no use
		const isTold = !keeping || isOut || (await tellPhone(account));
		await account.discard();
		if (isTold) throw error;
		const text = `${getErrorText(error)}. ${stillOnPhone}`;
		throw new Error(text, {cause: error});
	} finally {
		clearTimeout(timer);
		screen.signal.removeEventListener('abort', leave);
	}

	return 'WhatsApp is linked to this computer. Open the chats with: ai1';
}

/** @returns whether this computer is no longer among those of the phone */
async function tellPhone(account: WhatsAppAccount): Promise<boolean> {
	try {
		await account.getProcess().call('logOut');
		return true;
	} catch (error) {
		logger.error('WhatsApp was not told', error);
		return false;
	}
}

export type LogoutResult = {
	/** Whether the phone knows it too */
	readonly isUnlinked: boolean;
};

/** Takes this computer away from the phone, if there is a network, and forgets the keys anyway. */
export async function logOut(options?: AccountOptions): Promise<LogoutResult> {
	if (!(await hasSavedAccount())) {
		throw new Error('Nobody is logged in to WhatsApp');
	}

	const waiter = new Waiter();
	let isAlreadyOut = false;
	const account = new WhatsAppAccount(
		{
			onNews(news) {
				if (news.type === 'over') {
					isAlreadyOut = news.reason === 'logged-out';
					waiter.finish(new Error(endTexts[news.reason]));
				} else if (news.type === 'status' && news.status === 'connected') {
					waiter.finish();
				}
			},
			onGone() {
				waiter.finish(new WhatsAppError('failed'));
			},
		},
		options,
	);
	const timer = setTimeout(() => {
		waiter.finish(new WhatsAppError('not-told'));
	}, GOODBYE_TIMEOUT_MS);
	let isUnlinked = false;
	try {
		// Another window may already have removed it before we took our turn.
		if (!(await account.open())) return {isUnlinked: false};
		await waiter.wait();
		isUnlinked = await tellPhone(account);
	} catch (error) {
		// There it would go on with keys that are no longer here
		if (error instanceof OtherWindowError) throw error;
		logger.error('WhatsApp was not reached', error);
	} finally {
		clearTimeout(timer);
	}

	await account.remove();
	return {isUnlinked: isUnlinked || isAlreadyOut};
}
