import {signInQr} from '@mtcute/core/methods.js';
import type {LoginQuestion, LoginScreen} from '../../ui/components/qr-login.js';
import {isConnectionProblem} from '../../utils/error-text.js';
import {createContextualLogger} from '../../utils/logger.js';
import {sanitizeText} from '../../utils/safe-content.js';
import {explain, isLoggedOut} from './errors.js';
import {makeLibrary} from './library.js';
import {RequestGuard} from './request-guard.js';
import {SessionStore, type AppCodes, type TelegramSession} from './session.js';

/** Leaving must not take long when there is no network */
const GOODBYE_TIMEOUT_MS = 15_000;
/** A code lasts half a minute: less than this means that the clock is wrong */
const MIN_CODE_LIFE_MS = 5000;

const codesHelp = [
	'Telegram lets everybody use their own app, with two codes that are only yours.',
	'You ask for them once, and they are free:',
	'1. Open https://my.telegram.org and enter your phone number. The code to log in',
	'   arrives inside the app of Telegram, not with a text message.',
	'2. Choose "API development tools". Give a title and a short name, such as',
	'   "My terminal" and "myterminal": all the rest can stay as it is.',
	'3. Copy here "App api_id" and then "App api_hash".',
	'They stay locked on this computer. Do not give them to anybody.',
];

/** What the tests change, not to connect to anything */
export type LoginParts = {
	readonly store?: Pick<SessionStore, 'exists' | 'read' | 'write' | 'remove'>;
	readonly make?: typeof makeLibrary;
};

const logger = createContextualLogger('TelegramLogin');

/** A connection only to log in or out, that receives nothing of the chats */
function openLibrary(codes: AppCodes, make: typeof makeLibrary) {
	let problem: unknown;
	const library = make(codes, {
		guard: new RequestGuard({
			getBackgroundLimit: () => 0,
			onLoginRequired() {
				// Who asked finds out from the answer
			},
		}),
		updates: false,
		onDrop(reason) {
			problem = reason;
		},
	});
	return {
		library,
		/** What went wrong: no answer can mean that there is no network */
		explain(error: unknown): unknown {
			const explained = explain(error);
			return isConnectionProblem(explained) && isConnectionProblem(problem)
				? problem
				: explained;
		},
	};
}

type CodeQuestion = Pick<LoginQuestion, 'label' | 'help' | 'isSecret'> & {
	readonly shape: RegExp;
	/** What to say when it cannot be right */
	readonly hint: string;
};

/** Asks until what is written can be right. */
async function askFor(
	{ask}: LoginScreen,
	{shape, hint, ...question}: CodeQuestion,
): Promise<string> {
	let problem: string | undefined;
	for (;;) {
		// eslint-disable-next-line no-await-in-loop -- one question at a time
		const written = await ask({...question, problem});
		const answer = written.trim();
		if (shape.test(answer)) return answer;
		problem = hint;
	}
}

async function askForCodes(screen: LoginScreen): Promise<AppCodes> {
	const apiId = await askFor(screen, {
		label: 'App api_id',
		help: codesHelp,
		shape: /^\d{1,10}$/,
		hint: 'It is only a number, of about eight digits',
	});
	const apiHash = await askFor(screen, {
		label: 'App api_hash',
		isSecret: true,
		shape: /^[\da-f]{32}$/i,
		hint: 'It is 32 long, with only numbers and letters from a to f',
	});
	return {apiId: Number(apiId), apiHash};
}

/** Whether the saved key still works. */
async function isStillLoggedIn(
	{key, ...codes}: TelegramSession,
	make: typeof makeLibrary,
): Promise<boolean> {
	const {library, explain} = openLibrary(codes, make);
	try {
		await library.importSession(key);
		await library.call({_: 'users.getUsers', id: [{_: 'inputUserSelf'}]});
		return true;
	} catch (error) {
		const problem = explain(error);
		if (isLoggedOut(problem)) return false;
		throw problem;
	} finally {
		await library.destroy();
	}
}

/** Shows the code to frame with the phone, until someone does it. */
async function signIn(
	screen: LoginScreen,
	codes: AppCodes,
	{store, make}: Required<LoginParts>,
): Promise<string> {
	const {library, explain} = openLibrary(codes, make);
	const leave = () => {
		void library.destroy();
	};

	screen.signal.addEventListener('abort', leave, {once: true});
	let problem: string | undefined;
	try {
		const user = await signInQr(library, {
			abortSignal: screen.signal,
			onUrlUpdated(url, expires) {
				if (expires.getTime() - Date.now() < MIN_CODE_LIFE_MS) {
					throw new Error(
						'The clock of this computer is not right: set it and try again',
					);
				}

				screen.showCode(url);
			},
			onQrScanned() {
				screen.showProgress('Seen by your phone: one moment...');
			},
			password: async () =>
				screen.ask({
					label: 'Password',
					help: [
						'Your account has two-step verification: it wants the password that you',
						'chose for it in Telegram, under Settings, Privacy and Security.',
					],
					problem,
					isSecret: true,
				}),
			invalidPasswordCallback() {
				problem = 'This is not the right password';
			},
		});
		const key = await library.exportSession();
		try {
			await store.write({...codes, key});
		} catch (error) {
			// Nobody could use it: better not to leave it open
			await library.call({_: 'auth.logOut'}).catch(() => undefined);
			throw error;
		}

		return sanitizeText(user.displayName);
	} catch (error) {
		throw explain(error);
	} finally {
		screen.signal.removeEventListener('abort', leave);
		await library.destroy();
	}
}

/** Ends a session on Telegram, and says whether it is over. */
async function endSession(
	{key, ...codes}: TelegramSession,
	make: typeof makeLibrary,
): Promise<boolean> {
	const {library, explain} = openLibrary(codes, make);
	try {
		await library.importSession(key);
		await library.call({_: 'auth.logOut'}, {timeout: GOODBYE_TIMEOUT_MS});
		return true;
	} catch (error) {
		const problem = explain(error);
		if (isLoggedOut(problem)) return true;
		logger.error('Failed to end the session on Telegram', problem);
		return false;
	} finally {
		await library.destroy();
	}
}

/** What was saved, if there is something and it can be read */
async function readSaved(
	store: Required<LoginParts>['store'],
): Promise<TelegramSession | undefined> {
	if (!(await store.exists())) return undefined;
	try {
		return await store.read();
	} catch (error) {
		logger.error('Failed to read the saved session', error);
		return undefined;
	}
}

/**
 * Logs in to Telegram and saves what is needed to stay logged in.
 *
 * @param isNew - Also if someone already is
 */
export async function logIn(
	screen: LoginScreen,
	isNew: boolean,
	{store = new SessionStore(), make = makeLibrary}: LoginParts = {},
): Promise<string> {
	const saved = await readSaved(store);
	if (saved && !isNew && (await isStillLoggedIn(saved, make))) {
		return 'You are already logged in to Telegram. To change account: ai1 login telegram --new';
	}

	const codes = saved
		? {apiId: saved.apiId, apiHash: saved.apiHash}
		: await askForCodes(screen);
	screen.showProgress('Asking Telegram for the code to frame...');
	const name = await signIn(screen, codes, {store, make});
	// The other one would stay among the devices, without anybody using it
	if (saved && isNew) await endSession(saved, make);
	return `Logged in to Telegram as ${name}`;
}

export type LogoutResult = {
	/** Whether Telegram was told too */
	readonly isEnded: boolean;
};

/** Ends the session on Telegram, if there is a network, and here anyway. */
export async function logOut({
	store = new SessionStore(),
	make = makeLibrary,
}: LoginParts = {}): Promise<LogoutResult> {
	if (!(await store.exists())) {
		throw new Error('Nobody is logged in to Telegram');
	}

	const saved = await readSaved(store);
	const isEnded = saved ? await endSession(saved, make) : false;
	await store.remove();
	return {isEnded};
}
