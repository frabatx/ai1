/* eslint-disable @typescript-eslint/no-unsafe-call */

import {PassThrough} from 'node:stream';
import test from 'ava';
import {ConnectionWatchdog} from '../source/connectors/instagram/connection-watchdog.js';

const SECOND = 1000;

const makeWatchdog = () => {
	const state = {now: 1_000_000, socket: new PassThrough()};
	state.socket.on('error', () => {});
	const watchdog = new ConnectionWatchdog(
		() => state.socket,
		() => state.now,
	);
	const wait = (seconds: number) => {
		for (let passed = 0; passed < seconds; passed += 10) {
			state.now += 10 * SECOND;
			watchdog.check();
		}
	};

	watchdog.check();
	return {state, watchdog, wait};
};

test('leaves a connection that answers alone', t => {
	const {state, watchdog, wait} = makeWatchdog();
	for (let minute = 0; minute < 60; minute++) {
		wait(20);
		watchdog.reportSignOfLife();
	}

	t.false(state.socket.destroyed);
});

test('closes a connection that stopped answering', t => {
	const {state, wait} = makeWatchdog();
	wait(50);
	t.false(state.socket.destroyed);
	wait(10);
	t.true(state.socket.destroyed);

	// The next connection gets its own time
	state.socket = new PassThrough();
	wait(50);
	t.false(state.socket.destroyed);
});

test('closes the connection as soon as the computer wakes up', t => {
	const {state, watchdog} = makeWatchdog();
	watchdog.reportSignOfLife();
	state.now += 600 * SECOND;
	watchdog.check();
	t.true(state.socket.destroyed);
});
