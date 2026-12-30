/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {ReconnectStrategy} from '../source/connectors/instagram/reconnect-strategy.js';

test('waits longer after each failure, up to two minutes, without giving up', t => {
	const strategy = new ReconnectStrategy(() => 0);
	const delays = Array.from({length: 100}, () => strategy.getNextDelay());
	t.deepEqual(
		delays.slice(0, 8),
		[2000, 4000, 8000, 16_000, 32_000, 64_000, 120_000, 120_000],
	);
	t.is(delays.at(-1), 120_000);
	t.true(strategy.check(new Error('ENOTFOUND')));
});

test('starts from the shortest wait only after a stable connection', t => {
	let now = 0;
	const strategy = new ReconnectStrategy(() => now);
	strategy.getNextDelay();
	strategy.reset();
	now += 5000;
	t.is(strategy.getNextDelay(), 4000);
	strategy.reset();
	now += 60_000;
	t.is(strategy.getNextDelay(), 2000);
});

test('does not insist when closed on purpose or refused', t => {
	const strategy = new ReconnectStrategy();
	t.false(strategy.check('Soft disconnect'));
	t.false(strategy.check({status: 'NotAuthorized'}));
	t.true(strategy.check({status: 'ServerUnavailable'}));
	strategy.stop();
	t.false(strategy.check());
});
