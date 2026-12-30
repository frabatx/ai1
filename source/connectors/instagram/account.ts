import {IgApiClientExt} from 'instagram_mqtt';
import {ChangedFileError} from '../../storage/secret-file.js';
import {getErrorText} from '../../utils/error-text.js';
import {createContextualLogger} from '../../utils/logger.js';
import {
	applyCurrentDevice,
	CaaLogin,
	type CaaLoginOutcome,
} from './caa-login.js';
import {isLoginRequiredError, RequestGuard} from './request-guard.js';
import {
	explainUntrustedServer,
	secureRequestOptions,
} from './secure-connections.js';
import {SessionStore} from './session.js';
import {
	getBackgroundLimit,
	getSavedUsername,
	saveUsername,
} from './settings.js';

const PRE_LOGIN_TIMEOUT_MS = 15_000;

const logger = createContextualLogger('InstagramAccount');

export type LoginResult = {
	success: boolean;
	error?: string;
	username?: string;
	/** Set when Instagram asks for a verification code; pass it to `submitLoginCode` */
	verificationMessage?: string;
};

/** Runs a step of the login: what goes wrong is an answer, not an error */
async function toResult(
	what: string,
	step: () => Promise<LoginResult>,
): Promise<LoginResult> {
	try {
		return await step();
	} catch (error) {
		logger.error(`Failed: ${what}`, error);
		return {success: false, error: getErrorText(error)};
	}
}

/**
 * Who is using the app on Instagram: logs in, keeps the session and sends every
 * request, checking who answers and how many there are.
 */
export class InstagramAccount {
	public readonly ig = new IgApiClientExt();
	public readonly guard: RequestGuard;
	/** Called when nothing works anymore until the user logs in again */
	public onLoginRequired?: () => void;
	private username: string | undefined;
	private store: SessionStore | undefined;
	// In-progress credential login, kept between the password and code steps
	private caaLogin: CaaLogin | undefined;
	private isKeepingSession = false;

	constructor(username?: string) {
		this.setUsername(username);
		this.guard = new RequestGuard({
			getBackgroundLimit,
			onPause: pause => {
				void this.store?.saveRequestPause(pause);
			},
			onLoginRequired: () => {
				this.onLoginRequired?.();
			},
		});

		const {request} = this.ig;
		const send = request.send.bind(request);
		request.send = (async (
			options: Parameters<typeof send>[0],
			onlyCheckHttpStatus?: boolean,
		) =>
			this.guard.run(async () =>
				explainUntrustedServer(async () =>
					send({...options, ...secureRequestOptions}, onlyCheckHttpStatus),
				),
			)) as typeof request.send;
	}

	public getUsername(): string | undefined {
		return this.username;
	}

	/** Goes on with the session kept on this computer, without asking anything. */
	public async resume(): Promise<LoginResult> {
		return toResult('going on with the session', async () => {
			const {username, store} = this;
			const session = await store?.loadSession();
			if (!username || !session) {
				return {success: false, error: 'You are not logged in'};
			}

			this.ig.state.generateDevice(username);
			await this.ig.state.deserialize(session);
			const pause = await store?.loadRequestPause();
			if (pause) this.guard.restore(pause);
			this.keepSession();
			return {success: true, username};
		});
	}

	/**
	 * Logs in with a password. Instagram may ask for more: the result says what.
	 */
	public async login(
		username: string,
		password: string,
		options: {isBySms?: boolean} = {},
	): Promise<LoginResult> {
		return toResult('logging in', async () => {
			this.setUsername(username);
			this.ig.state.generateDevice(username);
			applyCurrentDevice(this.ig, username);
			await this.prepareLogin();

			// The legacy accounts/login endpoint now always answers needs_upgrade,
			// so log in through the app's current Bloks (CAA) flow instead.
			this.caaLogin = new CaaLogin(this.ig);
			return this.toLoginResult(
				await this.caaLogin.login(username, password, options),
			);
		});
	}

	/**
	 * Completes a login that returned `verificationMessage` (two-factor or
	 * security code challenge) by submitting the code the user received.
	 */
	public async submitLoginCode(code: string): Promise<LoginResult> {
		const {caaLogin} = this;
		if (!caaLogin) return {success: false, error: 'No login in progress'};

		return toResult('checking the code', async () =>
			this.toLoginResult(await caaLogin.submitCode(code)),
		);
	}

	/**
	 * Asks for what the official app asks for when it opens.
	 *
	 * @returns whether the session still works, as far as one can tell
	 */
	public async imitateOpening(): Promise<boolean> {
		try {
			await this.ig.feed.reelsTray('cold_start').request();
			await this.ig.feed.timeline('cold_start_fetch').request();
		} catch (error) {
			logger.error('Post login flow failed', error);
			return !isLoginRequiredError(error);
		}

		return true;
	}

	private setUsername(username: string | undefined): void {
		this.username = username;
		this.store = username ? new SessionStore(username) : undefined;
	}

	/**
	 * Instagram changes the session as it answers: the latest is the good one.
	 * Only once logged in, or a wrong password would take the place of a session
	 * that works.
	 */
	private keepSession(): void {
		if (this.isKeepingSession) return;
		this.isKeepingSession = true;
		const saving = this.ig.request.end$.subscribe(async () => {
			try {
				await this.saveSession();
			} catch (error) {
				logger.error('The session was not saved', error);
				// Logged out, or in again, from another window: that one counts
				if (error instanceof ChangedFileError) saving.unsubscribe();
			}
		});
	}

	private async saveSession(): Promise<void> {
		await this.store?.saveSession(
			(await this.ig.state.serialize()) as Record<string, unknown>,
		);
	}

	/** What the official app does before showing where to write the password. */
	private async prepareLogin(): Promise<void> {
		let timer: NodeJS.Timeout | undefined;
		try {
			await Promise.race([
				this.ig.launcher.preLoginSync(),
				new Promise((_, reject) => {
					timer = setTimeout(() => {
						reject(new Error('launcher preLoginSync timed out'));
					}, PRE_LOGIN_TIMEOUT_MS);
				}),
			]);
		} catch (error) {
			// The login can work all the same
			logger.error('Pre login flow failed', error);
		} finally {
			clearTimeout(timer);
		}
	}

	private async toLoginResult(outcome: CaaLoginOutcome): Promise<LoginResult> {
		switch (outcome.status) {
			case 'success': {
				return this.finishLogin();
			}

			case 'code_required': {
				return {
					success: false,
					verificationMessage: outcome.message,
				};
			}

			case 'error': {
				return {success: false, error: outcome.error};
			}
		}
	}

	private async finishLogin(): Promise<LoginResult> {
		const {username} = this;
		this.caaLogin = undefined;
		// Before it takes the place of one that may still work
		if (!(await this.imitateOpening())) {
			return {success: false, error: 'Instagram ended the session at once'};
		}

		try {
			await this.saveSession();
			await this.becomeSavedUser();
		} catch (error) {
			logger.error('The new session was not saved', error);
			return {
				success: false,
				error: `Instagram let you in, but this computer could not keep it: ${getErrorText(error)}`,
			};
		}

		this.keepSession();
		return {success: true, username};
	}

	/** A session of anyone but the saved user could be neither used nor removed. */
	private async becomeSavedUser(): Promise<void> {
		const {username, store} = this;
		const previous = getSavedUsername();
		// Some disks take two names for the same if only the capitals change
		const isSame = previous?.toLowerCase() === username?.toLowerCase();
		try {
			await saveUsername(username);
		} catch (error) {
			if (!isSame) await store?.deleteSession();
			throw error;
		}

		if (previous && !isSame) await new SessionStore(previous).deleteSession();
	}
}
