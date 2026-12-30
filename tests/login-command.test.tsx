/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import React from 'react';
import test, {type ExecutionContext} from 'ava';
import {render} from 'ink-testing-library';
import type {LoginResult} from '../source/connectors/instagram/account.js';
import {ENTER, delay} from './_fake-chat.js';
import {configFile, dataDir} from './_temporary-home.js';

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
const {ConfigManager} = await import('../source/config.js');
const {instagramService} =
	await import('../source/connectors/instagram/service.js');
const {createContextualLogger} = await import('../source/utils/logger.js');

type Fakes = Partial<
	Pick<
		InstanceType<typeof InstagramAccount>,
		'login' | 'submitLoginCode' | 'imitateOpening'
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
		// Also one of the codes for when the phone is lost
		await press('123456');
		t.false(getFrame().includes('123456'));
		await press(ENTER);
		t.true(getFrame().includes('Logged in as @alice'));
		t.is(process.exitCode, undefined);
		t.deepEqual(asked, [['alice', 'hidden', {isBySms: true}], '123456']);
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
	t.is(process.exitCode, 1);
	process.exitCode = undefined;
});

test.serial('a login that cannot be kept is not a login', async t => {
	const {prototype} = InstagramAccount;
	const {imitateOpening} = prototype;
	const keyFile = process.env['AI1_KEY_FILE']!;
	t.teardown(() => {
		prototype.imitateOpening = imitateOpening;
		process.env['AI1_KEY_FILE'] = keyFile;
	});
	let isWorking = true;
	prototype.imitateOpening = async () => isWorking;
	const logIn = async () => {
		const account = new InstagramAccount('erin');
		account.ig.state.generateDevice('erin');
		// The code is the right one, whatever it is
		Object.assign(account, {
			caaLogin: {submitCode: async () => ({status: 'success'})},
		});
		return account.submitLoginCode('123456');
	};

	const getFile = (name: string) =>
		path.join(dataDir, 'instagram', name, 'session');
	const file = getFile('erin');
	const isThere = async (name: string) =>
		fs.access(getFile(name)).then(
			() => true,
			() => false,
		);

	// Not a file: the key cannot be there
	process.env['AI1_KEY_FILE'] = dataDir;
	await fs.mkdir(dataDir, {recursive: true});
	const {success, error} = await logIn();
	t.false(success);
	t.regex(error!, /could not keep it: Cannot use the key/);
	t.not(getSavedUsername(), 'erin');

	process.env['AI1_KEY_FILE'] = keyFile;
	t.deepEqual(await logIn(), {success: true, username: 'erin'});
	t.is(getSavedUsername(), 'erin');

	// One that ends at once does not take the place of the one that works
	const good = await fs.readFile(file);
	isWorking = false;
	t.like(await logIn(), {success: false});
	t.deepEqual(await fs.readFile(file), good);
	isWorking = true;

	// Whoever comes after leaves nothing of the one before
	await keepSession();
	await saveUsername('alice');
	t.like(await logIn(), {success: true});
	t.false(await isThere('alice'));

	// Also when that one logged in from another window
	const settings = ConfigManager.getInstance();
	await keepSession();
	await saveUsername('carol');
	const text = await fs.readFile(configFile, 'utf8');
	await fs.writeFile(configFile, text.replace('carol', 'alice'));
	t.is(getSavedUsername(), 'carol');
	t.like(await logIn(), {success: true});
	t.false(await isThere('alice'));

	// Nor does a session that nobody could find again stay there
	await fs.rm(file);
	await saveUsername('alice');
	const {set} = settings;
	settings.set = async () => {
		throw new Error('The disk is full');
	};

	t.like(await logIn(), {success: false});
	settings.set = set;
	t.false(await isThere('erin'));
	await saveUsername('erin');
	t.like(await logIn(), {success: true});

	// Without its key it cannot be opened, and a new one would not help
	await fs.rm(keyFile);
	t.like(await new InstagramAccount('erin').resume(), {
		error: 'The key of this session is gone',
	});
	await t.throwsAsync(fs.access(keyFile), {code: 'ENOENT'});
	await saveUsername(undefined);
});

test.serial('once it is over nothing keeps the app open', async t => {
	const signals: unknown[] = [];
	const {kill} = process;
	t.teardown(() => {
		process.kill = kill;
	});
	process.kill = (_pid, signal) => {
		signals.push(signal);
		return true;
	};

	const {getFrame, press} = await open(t, {login: async () => loggedIn});
	await press('\u0003');
	t.deepEqual(signals, ['SIGINT']);
	await press('alice', ENTER, 'hidden', ENTER);
	t.true(getFrame().includes('Logged in as @alice'));
	// The keys are the ones of the terminal again
	await press('\u0003');
	t.is(signals.length, 1);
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
	await t.throwsAsync(instagramService.open(), {
		message: 'You are not logged in. Log in with: ai1 login instagram',
	});
});
