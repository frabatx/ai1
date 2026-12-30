/* eslint-disable @typescript-eslint/no-unsafe-call */

import {Duplex, PassThrough} from 'node:stream';
import test from 'ava';
import type {IgApiClientExt} from 'instagram_mqtt';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {LiveConnection} =
	await import('../source/connectors/instagram/live-connection.js');

type Transport = {duplex?: Duplex; connect: () => Promise<void>};

const delay = async (ms: number) =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

/** Opens it for real, but for the network: `connect` is what it would do */
const open = (connect: (transport: Transport) => Promise<void>) => {
	const state = {
		appUserAgent: 'someone',
		phoneId: '00000000-0000-0000-0000-000000000000',
		cookieUserId: '1001',
		appVersion: '1',
		capabilitiesHeader: 'some',
		language: 'en_US',
		parsedAuthorization: {sessionid: 'none'},
	};
	const connection = new LiveConnection(
		{state} as unknown as IgApiClientExt,
		() => {},
	);
	const isOpen = connection.open({seq_id: 1, snapshot_at_ms: 1});
	const {transport} = connection.realtime.mqtt as unknown as {
		transport: Transport;
	};
	transport.connect = async () => connect(transport);
	return {connection, isOpen};
};

test('closing it before it connects opens nothing', async t => {
	let attempts = 0;
	const {connection, isOpen} = open(async () => {
		attempts++;
	});
	await connection.close();
	t.false(await isOpen);
	await delay(100);
	t.is(attempts, 0);
	t.false(await connection.open({seq_id: 1, snapshot_at_ms: 1}));
});

test('closing it while it connects leaves nothing open', async t => {
	const socket = new PassThrough();
	let attempts = 0;
	const {connection, isOpen} = open(async transport => {
		attempts++;
		transport.duplex = socket;
		await new Promise((_, reject) => {
			socket.once('close', () => {
				reject(new Error('Closed'));
			});
		});
	});
	await delay(100);
	t.is(attempts, 1);
	t.false(socket.destroyed);
	await connection.close();
	t.false(await isOpen);
	await delay(100);
	t.true(socket.destroyed);
	t.is(attempts, 1);
});

test('closing it leaves nothing open, even if the server never answers', async t => {
	// What is written there goes nowhere, and nobody closes the other side
	const socket = new Duplex({
		allowHalfOpen: true,
		read() {},
		write(_chunk, _encoding, done) {
			done();
		},
	});
	const {connection, isOpen} = open(async transport => {
		transport.duplex = socket;
	});
	await delay(100);
	// As when it is up
	Object.assign(connection, {isUp: true});
	await connection.close();
	t.false(await isOpen);
	await delay(700);
	t.true(socket.destroyed);
});
