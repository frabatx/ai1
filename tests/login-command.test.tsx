/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import React from 'react';
import test, {type ExecutionContext} from 'ava';
import {render} from 'ink-testing-library';
import type {LoginResult} from '../source/connectors/instagram/account.js';
import {ENTER, delay} from './_fake-chat.js';
import {dataDir} from './_temporary-home.js';

const {InstagramAccount} =
	await import('../source/connectors/instagram/account.js');
const {default: LoginView} =
	await import('../source/connectors/instagram/login-view.js');
const {getSavedUsername, saveUsername} =
	await import('../source/connectors/instagram/settings.js');
const {SessionStore} =
	await import('../source/connectors/instagram/session.js');
const {default: LogoutInstagram} =
	await import('../source/commands/logout/instagram.js');
const {openInstagram} = await import('../source/connectors/instagram/open.js');
const {createContextualLogger} = await import('../source/utils/logger.js');

type Fakes = Partial<
	Pick<
		InstanceType<typeof InstagramAccount>,
		'login' | 'submitLoginCode' | 'imitateOpening' | 'startChallenge'
	>
>;

/** Nothing is asked to Instagram: what it would answer is made up */
const open = async (
	t: ExecutionContext,
	fakes: Fakes,
	options: Partial<Parameters<typeof LoginView>[0]> = {},
) => {
	const {prototype} = InstagramAccount;
	const originals = Object.fromEntries(
		Object.keys(fakes).map(name => [name, prototype[name as keyof Fakes]]),
	);
	Object.assign(prototype, fakes);
	const {lastFrame, stdin, unmount} = render(
		<LoginView isNew isBySms={false} isVerbose={false} {...options} />,
	);
	t.teardown(() => {
		unmount();
		Object.assign(prototype, originals);
	});
	await delay(100);
	return {
		getFrame: () => String(lastFrame()),
		async press(...keys: string[]) {
			for (const key of keys) {
				stdin.write(key);
				// eslint-disable-next-line no-await-in-loop -- one key at a time
				await delay(60);
			}
		},
	};
};

const loggedIn: LoginResult = {success: true, username: 'alice'};

/** As if there had been a login here */
const keepSession = async () => {
	const {ig} = new InstagramAccount('alice');
	ig.state.generateDevice('alice');
	await saveUsername('alice');
	await new SessionStore('alice').saveSession(
		(await ig.state.serialize()) as Record<string, unknown>,
	);
};

test.serial(
	'a login with a code asks for it, and hides the password',
	async t => {
		const asked: unknown[] = [];
		const {getFrame, press} = await open(
			t,
			{
				async login(...values) {
					asked.push(values);
					return {
						success: false,
						verificationMessage: 'Enter the code of your app',
						verificationMethod: 'totp',
					};
				},
				async submitLoginCode(code) {
					asked.push(code);
					return code === '123456'
						? loggedIn
						: {success: false, error: 'Wrong code'};
				},
			},
			{isBySms: true},
		);
		t.true(getFrame().includes('Log in to Instagram'));
		await press('alice', ENTER, 'hidden');
		t.false(getFrame().includes('hidden'));
		t.true(getFrame().includes('******'));
		// Twice: only one login must start
		await press(`${ENTER}`, ENTER);
		t.true(getFrame().includes('Enter the code of your app'));
		await press('123456', ENTER);
		t.true(getFrame().includes('Logged in as @alice'));
		t.deepEqual(asked, [['alice', 'hidden', {otpMethod: 'sms'}], '123456']);
	},
);

test.serial('what goes wrong is said', async t => {
	const {getFrame, press} = await open(t, {
		async login() {
			return {success: false, error: 'Wrong password'};
		},
	});
	await press('alice', ENTER, 'hidden', ENTER);
	t.true(getFrame().includes('Not logged in: Wrong password'));
});

test.serial('a session that works is not replaced', async t => {
	await keepSession();
	let isWorking = true;
	const fakes = {imitateOpening: async () => isWorking};
	const first = await open(t, fakes, {isNew: false});
	t.regex(first.getFrame(), /You are already logged in as @alice/);

	isWorking = false;
	const second = await open(t, fakes, {isNew: false});
	t.true(second.getFrame().includes('Log in to Instagram'));
});

test.serial('the logs are on the screen only when asked for', async t => {
	const logger = createContextualLogger('Test');
	const quiet = await open(t, {});
	const verbose = await open(t, {}, {isVerbose: true});
	logger.info('something happened');
	await delay(60);
	t.false(quiet.getFrame().includes('something happened'));
	t.true(verbose.getFrame().includes('info something happened'));
});

test.serial('logging out leaves nothing of the session', async t => {
	await keepSession();
	const logOut = async () => {
		const {lastFrame, unmount} = render(<LogoutInstagram />);
		await delay(100);
		const frame = String(lastFrame());
		unmount();
		return frame;
	};

	t.regex(await logOut(), /no longer on this computer/);
	t.is(process.exitCode, undefined);
	t.is(getSavedUsername(), undefined);
	t.deepEqual(await fs.readdir(path.join(dataDir, 'instagram/alice')), []);
	t.regex(await logOut(), /Nobody is logged in/);
	t.is(process.exitCode, 1);
	process.exitCode = undefined;
	await t.throwsAsync(openInstagram(), {
		message: 'You are not logged in. Log in with: ai1 login instagram',
	});
});
