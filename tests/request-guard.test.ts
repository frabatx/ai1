/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	isLoginRequiredError,
	isSlowDownError,
	RequestGuard,
	RequestLimitError,
	type RequestPause,
} from '../source/connectors/instagram/request-guard.js';

const MINUTE = 60_000;

function makeGuard(limit = 0) {
	const state = {
		now: 1_000_000_000,
		pauses: [] as RequestPause[],
		loginsRequired: 0,
	};
	const guard = new RequestGuard({
		getBackgroundLimit: () => limit,
		now: () => state.now,
		onPause(pause) {
			state.pauses.push(pause);
		},
		onLoginRequired() {
			state.loginsRequired++;
		},
	});
	return {state, guard};
}

const ok = async () => 'ok';
const fail = (properties: Record<string, unknown>) => async () => {
	throw Object.assign(new Error('GET /x failed'), properties);
};

const tooMany = fail({response: {statusCode: 429}});

test('only the requests the app sends on its own have a limit', async t => {
	const {state, guard} = makeGuard(2);
	const automatic = async () =>
		guard.runInBackground(async () => guard.run(ok));
	t.is(await automatic(), 'ok');
	state.now += 10 * MINUTE;
	await automatic();

	let isSent = false;
	await t.throwsAsync(
		guard.runInBackground(async () =>
			guard.run(async () => {
				isSent = true;
			}),
		),
		{instanceOf: RequestLimitError, message: /Limit of 2 automatic requests/},
	);
	t.false(isSent);

	// What the user does still works, and doesn't use up the limit
	await Promise.all(Array.from({length: 200}, async () => guard.run(ok)));
	t.like(guard.getUsage(), {lastHour: 202, background: 2, total: 202});

	// Only the first request is more than an hour old
	state.now += 51 * MINUTE;
	await automatic();
	await t.throwsAsync(automatic(), {instanceOf: RequestLimitError});
});

test('stops everything when Instagram asks to slow down, longer each time', async t => {
	const {state, guard} = makeGuard();
	await t.throwsAsync(guard.run(tooMany));
	t.is(guard.getUsage().pausedUntil?.getTime(), state.now + 15 * MINUTE);
	await t.throwsAsync(guard.run(ok), {message: /paused until/});

	// A request that works in between is not enough to forget
	state.now += 15 * MINUTE;
	t.is(guard.getUsage().pausedUntil, undefined);
	await guard.run(ok);
	await t.throwsAsync(guard.run(tooMany));
	t.is(guard.getUsage().pausedUntil?.getTime(), state.now + 30 * MINUTE);

	state.now += 7 * 60 * MINUTE;
	await t.throwsAsync(guard.run(tooMany));
	t.is(guard.getUsage().pausedUntil?.getTime(), state.now + 15 * MINUTE);
});

test('waits as long as the server says', async t => {
	const {state, guard} = makeGuard();
	await t.throwsAsync(
		guard.run(
			fail({response: {statusCode: 429, headers: {'retry-after': '3600'}}}),
		),
	);
	t.is(guard.getUsage().pausedUntil?.getTime(), state.now + 60 * MINUTE);
});

test('a pause goes on after closing and opening the app', async t => {
	const {state, guard} = makeGuard();
	await t.throwsAsync(guard.run(tooMany));
	t.is(state.pauses.length, 1);

	const {state: laterState, guard: laterGuard} = makeGuard();
	laterGuard.restore(state.pauses[0]!);
	await t.throwsAsync(laterGuard.run(ok), {message: /paused until/});
	laterState.now += 15 * MINUTE;
	await t.throwsAsync(laterGuard.run(tooMany));
	t.is(
		laterGuard.getUsage().pausedUntil?.getTime(),
		laterState.now + 30 * MINUTE,
	);
});

test('when the login expires, the app stops asking on its own', async t => {
	const {state, guard} = makeGuard();
	const expired = fail({name: 'IgLoginRequiredError'});
	await t.throwsAsync(guard.run(expired));
	await t.throwsAsync(guard.run(expired));
	t.is(state.loginsRequired, 1);
	await t.throwsAsync(
		guard.runInBackground(async () => guard.run(ok)),
		{
			instanceOf: RequestLimitError,
		},
	);
	t.is(await guard.run(ok), 'ok');
	t.true(
		isLoginRequiredError(
			Object.assign(new Error('x'), {name: 'IgCheckpointError'}),
		),
	);
	t.true(
		isLoginRequiredError(
			Object.assign(new Error('Instagram did not take the photo (403)'), {
				response: {statusCode: 403, body: {message: 'login_required'}},
			}),
		),
	);
});

test('ordinary errors do not pause the requests', async t => {
	const {guard} = makeGuard();
	await t.throwsAsync(guard.run(fail({response: {statusCode: 404}})));
	t.is(await guard.run(ok), 'ok');
	t.true(
		isSlowDownError(new Error('Please wait a few minutes before you try')),
	);
	// The server of the photos says it only in its answer
	t.true(
		isSlowDownError(
			Object.assign(new Error('Instagram did not take the photo (400)'), {
				response: {statusCode: 400, body: {message: 'feedback_required'}},
			}),
		),
	);
	// Or gives none
	t.false(
		isSlowDownError(
			Object.assign(new Error('x'), {response: {statusCode: 502, body: null}}),
		),
	);
});

test('what never left the computer does not use up the limit', async t => {
	const {guard} = makeGuard(2);
	const offline = fail({code: 'ENOTFOUND'});
	const interrupted = fail({code: 'ECONNRESET'});
	const automatic = async (send: () => Promise<unknown>) =>
		guard.runInBackground(async () => guard.run(send));
	for (let count = 0; count < 5; count++) {
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await t.throwsAsync(automatic(offline));
	}

	t.like(guard.getUsage(), {lastHour: 0, background: 0, total: 0});
	// Instagram may have seen these
	await t.throwsAsync(automatic(interrupted));
	await automatic(ok);
	await t.throwsAsync(automatic(ok), {instanceOf: RequestLimitError});
});

test('an old answer does not prove that the login is still good', async t => {
	const {state, guard} = makeGuard();
	let answer = () => {};
	const slow = guard.run(
		async () =>
			new Promise<void>(resolve => {
				answer = resolve;
			}),
	);
	await t.throwsAsync(guard.run(fail({name: 'IgLoginRequiredError'})));
	answer();
	await slow;
	const automatic = async () =>
		guard.runInBackground(async () => guard.run(ok));
	await t.throwsAsync(automatic(), {message: /log in again/});
	t.is(state.loginsRequired, 1);

	await guard.run(ok);
	t.is(await automatic(), 'ok');
});
