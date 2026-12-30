/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import fs from 'node:fs';
import path from 'node:path';
import test from 'ava';
import {Long} from '@mtcute/core';
import type {
	LoginQuestion,
	LoginScreen,
} from '../source/ui/components/qr-login.js';
import {FakeServer, noAnswer, refuse, session} from './_telegram.js';
import {dataDir} from './_temporary-home.js';

const {logIn, logOut} = await import('../source/connectors/telegram/login.js');
const {SessionStore} = await import('../source/connectors/telegram/session.js');
const {telegramService} =
	await import('../source/connectors/telegram/service.js');

const file = path.join(dataDir, 'telegram/session');
const HASH = 'abcdef0123456789abcdef0123456789';

/** A screen where someone answers, in order */
const makeScreen = (...answers: string[]) => {
	const seen = {
		codes: [] as string[],
		questions: [] as LoginQuestion[],
		controller: new AbortController(),
	};
	const screen: LoginScreen = {
		showCode(text) {
			seen.codes.push(text);
		},
		showProgress() {
			// Nothing to look at
		},
		async ask(question) {
			seen.questions.push(question);
			const answer = answers.shift();
			if (answer === undefined) throw new Error('Nobody answers');
			return answer;
		},
		signal: seen.controller.signal,
	};
	return {screen, seen};
};

const makeToken = (letter: string, life = 30) => ({
	_: 'auth.loginToken',
	expires: Math.floor(Date.now() / 1000) + life,
	token: new TextEncoder().encode(letter),
});

const success = {_: 'auth.loginTokenSuccess', authorization: {}};

/** Telegram, with a phone that frames the code after a moment */
const makeTelegram = () => {
	const server = new FakeServer();
	server.answer(
		'auth.exportLoginToken',
		() => {
			setTimeout(() => {
				server.library.onServerUpdate.emit({
					_: 'updateShort',
					update: {_: 'updateLoginToken'},
					date: 0,
				});
			}, 10);
			return makeToken('a');
		},
		() => success,
	);
	return server;
};

/** The key that the library makes the first time it connects */
const withKey = (server: FakeServer) => {
	const {make} = server;
	return ((...parts) => {
		const library = make(...parts);
		library.exportSession = async () => session.key;
		return library;
	}) as typeof make;
};

test.beforeEach(() => {
	fs.rmSync(file, {force: true});
});

test.serial(
	'the first time it asks for the codes, and explains them',
	async t => {
		const server = makeTelegram();
		const {screen, seen} = makeScreen('hello', ' 1234567 ', 'short', HASH);
		t.false(await telegramService.isLoggedIn());
		const text = await logIn(screen, false, {make: withKey(server)});
		t.is(text, 'Logged in to Telegram as Me');
		t.true(await telegramService.isLoggedIn());

		const [first, second, third] = seen.questions;
		t.true(first?.help?.some(line => line.includes('https://my.telegram.org')));
		t.is(first?.problem, undefined);
		t.truthy(second?.problem);
		t.true(third?.isSecret);
		t.is(seen.codes.length, 1);
		t.regex(seen.codes[0]!, /^tg:\/\/login\?token=/);

		const saved = await new SessionStore().read();
		t.deepEqual(saved, {apiId: 1_234_567, apiHash: HASH, key: session.key});
		// Only that is on disk, and nobody can read it as it is
		const files = fs
			.readdirSync(dataDir, {recursive: true, withFileTypes: true})
			.filter(entry => entry.isFile())
			.map(entry => entry.name);
		t.deepEqual(files, ['session']);
		const written = fs.readFileSync(file, 'latin1');
		t.false(written.includes(HASH));
		t.false(written.includes('1234567'));
		t.false(written.includes(session.key.slice(0, 20)));
		t.is(fs.statSync(file).mode % 0o1000, 0o600);
	},
);

test.serial('the code changes when it is no longer good', async t => {
	const server = new FakeServer();
	const screen = makeScreen('1234567', HASH);
	server.answer(
		'auth.exportLoginToken',
		() => makeToken('a', 6),
		() => makeToken('b', 6),
		() => success,
	);
	// Six seconds each would be long: the clock goes on by itself
	const realNow = Date.now;
	t.teardown(() => {
		Date.now = realNow;
	});
	const {showCode} = screen.screen;
	const quick: LoginScreen = {
		...screen.screen,
		showCode(text) {
			showCode(text);
			const ahead = 4900 * screen.seen.codes.length;
			Date.now = () => realNow() + ahead;
		},
	};
	await logIn(quick, false, {make: withKey(server)});
	t.is(new Set(screen.seen.codes).size, 2);
});

test.serial('a wrong clock does not ask for codes without an end', async t => {
	const server = new FakeServer();
	server.answer('auth.exportLoginToken', () => makeToken('a', -100));
	const {screen} = makeScreen('1234567', HASH);
	await t.throwsAsync(logIn(screen, false, {make: withKey(server)}), {
		message: /clock of this computer/,
	});
	t.is(server.getAsked('auth.exportLoginToken').length, 1);
	t.false(fs.existsSync(file));
});

test.serial('a wrong password is asked for again', async t => {
	const server = new FakeServer();
	server.answer('auth.exportLoginToken', () =>
		refuse(401, 'SESSION_PASSWORD_NEEDED'),
	);
	server.answer('account.getPassword', () => ({
		_: 'account.password',
		hasPassword: true,
		currentAlgo: {
			_: 'passwordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow',
			salt1: new Uint8Array(8).fill(1),
			salt2: new Uint8Array(8).fill(2),
			g: 3,
			p: new Uint8Array(256).fill(251),
		},
		srpB: new Uint8Array(256).fill(7),
		srpId: Long.ONE,
	}));
	server.answer(
		'auth.checkPassword',
		() => refuse(400, 'PASSWORD_HASH_INVALID'),
		() => ({
			_: 'auth.authorization',
			user: {_: 'user', id: 1001, firstName: 'Me', self: true},
		}),
	);
	const {screen, seen} = makeScreen('1234567', HASH, 'wrong', ' right ');
	await logIn(screen, false, {make: withKey(server)});
	const [first, second] = seen.questions.slice(2);
	t.true(first?.isSecret);
	t.is(first?.problem, undefined);
	t.is(second?.problem, 'This is not the right password');
	t.true(fs.existsSync(file));
});

test.serial('codes that Telegram does not know are not kept', async t => {
	const server = new FakeServer();
	server.answer('auth.exportLoginToken', () => refuse(400, 'API_ID_INVALID'));
	const {screen} = makeScreen('1234567', HASH);
	await t.throwsAsync(logIn(screen, false, {make: withKey(server)}), {
		message: /my\.telegram\.org/,
	});
	t.false(fs.existsSync(file));
});

test.serial(
	'who is logged in stays so, and who is not logs in again',
	async t => {
		await new SessionStore().write(session);
		const inside = new FakeServer();
		const nobody = makeScreen();
		t.regex(
			await logIn(nobody.screen, false, {make: inside.make}),
			/already logged in/,
		);
		t.is(inside.getAsked('auth.exportLoginToken').length, 0);

		// No answer does not mean that the key is over
		const silent = new FakeServer();
		silent.answer('users.getUsers', noAnswer);
		await t.throwsAsync(logIn(nobody.screen, false, {make: silent.make}));
		t.deepEqual(await new SessionStore().read(), session);

		// The codes are those already given
		const over = makeTelegram();
		over.answer(
			'users.getUsers',
			() => refuse(401, 'SESSION_REVOKED'),
			() => [{_: 'user', id: 1001, firstName: 'Me', self: true}],
		);
		const {screen, seen} = makeScreen();
		t.is(
			await logIn(screen, false, {make: withKey(over)}),
			'Logged in to Telegram as Me',
		);
		t.is(seen.questions.length, 0);
	},
);

test.serial('with a new login the old key is ended', async t => {
	await new SessionStore().write({...session, key: session.key});
	const server = makeTelegram();
	const {screen} = makeScreen();
	await logIn(screen, true, {make: withKey(server)});
	t.is(server.getAsked('auth.logOut').length, 1);
	t.true(fs.existsSync(file));
});

test.serial('leaving ends the key on Telegram and here', async t => {
	await new SessionStore().write(session);
	const server = new FakeServer();
	t.deepEqual(await logOut({make: server.make}), {isEnded: true});
	t.is(server.getAsked('auth.logOut').length, 1);
	t.false(fs.existsSync(file));
	await t.throwsAsync(logOut({make: server.make}), {
		message: 'Nobody is logged in to Telegram',
	});
});

test.serial(
	'without a network it is taken away from here, and says so',
	async t => {
		await new SessionStore().write(session);
		const server = new FakeServer();
		server.answer('auth.logOut', noAnswer);
		t.deepEqual(await logOut({make: server.make}), {isEnded: false});
		t.false(fs.existsSync(file));

		// One that was already over has nothing left to end
		await new SessionStore().write(session);
		server.answer('auth.logOut', () => refuse(401, 'AUTH_KEY_UNREGISTERED'));
		t.deepEqual(await logOut({make: server.make}), {isEnded: true});
	},
);

test.serial(
	'a file that cannot be read does not stop who logs in or out',
	async t => {
		fs.mkdirSync(path.dirname(file), {recursive: true});
		fs.writeFileSync(file, 'not a session');
		const server = new FakeServer();
		t.deepEqual(await logOut({make: server.make}), {isEnded: false});
		t.false(fs.existsSync(file));
		await t.throwsAsync(telegramService.open(), {
			message: /ai1 login telegram/,
		});
	},
);
