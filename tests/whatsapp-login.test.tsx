/* eslint-disable @typescript-eslint/no-unsafe-call */

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import React from 'react';
import test, {type ExecutionContext} from 'ava';
import {render} from 'ink-testing-library';
import {dataDir} from './_temporary-home.js';
import {ENTER, delay} from './_fake-chat.js';
import {makeStarter, until} from './_whatsapp-process.js';

const {logIn, logOut} = await import('../source/connectors/whatsapp/login.js');
const {AccountStore, hasSavedAccount} =
	await import('../source/connectors/whatsapp/account-store.js');
const {WindowLock} =
	await import('../source/connectors/whatsapp/window-lock.js');
const {default: QrLogin} = await import('../source/ui/components/qr-login.js');

const {serial} = test;
const windowFile = path.join(dataDir, 'whatsapp/window');

test.after.always(() => {
	process.exitCode = undefined;
});

test.beforeEach(async () => {
	await fs.rm(path.join(dataDir, 'whatsapp'), {recursive: true, force: true});
	process.exitCode = undefined;
});

function open(t: ExecutionContext) {
	const starter = makeStarter();
	const {lastFrame, stdin, unmount} = render(
		<QrLogin
			title="Log in to WhatsApp"
			steps={['Frame this code']}
			logIn={async screen => logIn(screen, starter.options)}
		/>,
	);
	t.teardown(unmount);
	const getFrame = () => String(lastFrame());
	return {
		...starter,
		getFrame,
		async answer(text: string) {
			await until(() => getFrame().includes('Go on:'));
			// What has just appeared starts listening to the keys right after
			await delay(100);
			stdin.write(text);
			await until(() => getFrame().includes(`Go on: ${text}`));
			stdin.write(ENTER);
		},
	};
}

serial('without a yes nothing starts', async t => {
	for (const text of ['no', 'y', 'yes please']) {
		const {answer, getFrame, processes} = open(t);
		// eslint-disable-next-line no-await-in-loop -- one after the other
		await answer(text);
		// eslint-disable-next-line no-await-in-loop -- as above
		await until(() => getFrame().includes('Not logged in'));
		t.is(processes.length, 0);
	}

	t.is(process.exitCode, 1);
	t.false(await hasSavedAccount());
});

serial(
	'it says the risk, shows the codes, and keeps the keys after the yes of the phone',
	async t => {
		const {answer, getFrame, processes, getLast} = open(t);
		await until(() => getFrame().includes('Go on:'));
		t.regex(getFrame(), /it can block the number/);
		await answer('yes');
		await until(() => processes.length === 1);
		const child = getLast();
		await until(() => child.received.length > 0);
		t.deepEqual(child.received[0], {type: 'start', account: undefined});

		child.say({type: 'code', text: 'https://wa.me/first'});
		await until(() => getFrame().includes('█'));
		const first = getFrame();
		child.say({type: 'code', text: 'https://wa.me/second'});
		await until(() => getFrame() !== first);
		t.true(getFrame().includes('█'));

		child.say({type: 'save', id: 1, change: {credentials: 'mine'}});
		await until(() => child.received.some(({type}) => type === 'saved'));
		t.false(await hasSavedAccount());
		child.say({type: 'linked'});
		await until(() => getFrame().includes('getting your chats'));
		// It drops and opens again: it is how it goes on
		child.say({type: 'status', status: 'disconnected', reason: 'interrupted'});
		child.say({type: 'save', id: 2, change: {chats: '["x"]'}});
		await until(
			() => child.received.filter(({type}) => type === 'saved').length === 2,
		);
		t.true(await hasSavedAccount());
		child.say({type: 'settled'});
		await until(() => getFrame().includes('is linked to this computer'));
		t.true(child.isKilled);
		const saved = await new AccountStore().load();
		t.like(saved, {credentials: 'mine', chats: '["x"]'});
		t.is(process.exitCode, undefined);
	},
);

serial('without a network it says so, and leaves nothing', async t => {
	const {answer, getFrame, processes, getLast} = open(t);
	await answer('yes');
	await until(() => processes.length === 1);
	for (let count = 0; count < 3; count++) {
		getLast().say({type: 'status', status: 'connecting'});
		getLast().say({
			type: 'status',
			status: 'disconnected',
			reason: 'offline',
		});
	}

	await until(() => getFrame().includes('Not logged in'));
	t.regex(getFrame(), /No connection with WhatsApp/);
	t.false(await hasSavedAccount());
	t.true(getLast().isKilled);
});

serial(
	'if the keys cannot be kept the phone is told, and nothing is left',
	async t => {
		const {answer, getFrame, processes, getLast} = open(t);
		await answer('yes');
		await until(() => processes.length === 1);
		const child = getLast();
		child.answers['logOut'] = undefined;
		child.say({type: 'linked'});
		child.say({type: 'over', reason: 'not-saved'});
		await until(() => getFrame().includes('Not logged in'));
		t.is(child.getCall('logOut')?.method, 'logOut');
		t.false(await hasSavedAccount());
	},
);

/** Nothing more fits on the disk, but what is there can be deleted */
function fillDisk(t: ExecutionContext) {
	const {rename} = fs;
	Object.assign(fs, {
		async rename(from: string, to: string) {
			if (!to.endsWith('account')) return rename(from, to);
			throw Object.assign(new Error('Made up'), {code: 'ENOSPC'});
		},
	});
	t.teardown(() => {
		Object.assign(fs, {rename});
	});
}

for (const [when, change] of [
	['before it is over', {credentials: 'the last ones'}],
	['before it is over, also the chats', {chats: '["x"]'}],
	['while it closes', {keys: [['key', 'the last one']]}],
] as const) {
	serial(`a login is good only if the last save is: ${when}`, async t => {
		const {answer, getFrame, processes, getLast} = open(t);
		await answer('yes');
		await until(() => processes.length === 1);
		const child = getLast();
		child.answers['logOut'] = undefined;
		child.say({type: 'save', id: 1, change: {credentials: 'mine'}});
		child.say({type: 'linked'});
		await until(() => getFrame().includes('getting your chats'));
		// Until then it is only in memory
		// eslint-disable-next-line no-await-in-loop -- until it is on the disk
		while (!(await hasSavedAccount())) await delay(10);

		if (when === 'while it closes') {
			delete child.answers['finish'];
			child.say({type: 'settled'});
			await until(() => child.getCall('finish') !== undefined);
			fillDisk(t);
			child.say({type: 'save', id: 2, change});
			const {id} = child.getCall('finish')!;
			child.say({type: 'answer', id, value: undefined});
		} else {
			fillDisk(t);
			child.say({type: 'save', id: 2, change});
			child.say({type: 'settled'});
		}

		await until(() => getFrame().includes('Not logged in'));
		t.regex(getFrame().replaceAll(/\s+/g, ' '), /could not be saved/);
		t.false(await hasSavedAccount());
		t.true(child.isKilled);
		if (when === 'while it closes') {
			// Too late to do it from here
			t.regex(getFrame().replaceAll(/\s+/g, ' '), /on your phone/i);
		} else {
			t.is(child.getCall('logOut')?.method, 'logOut');
		}
	});
}

serial('a computer already linked does not link again', async t => {
	await new AccountStore().save({credentials: 'made up'});
	const {getFrame, processes} = open(t);
	await until(() => getFrame().includes('Not logged in'));
	t.regex(getFrame(), /already linked/);
	t.is(processes.length, 0);
	t.true(await hasSavedAccount());
});

serial(
	'an account linked by another window while this one asked is left there',
	async t => {
		const {answer, getFrame, processes} = open(t);
		await until(() => getFrame().includes('Go on:'));
		// The other one got there first, and it is over
		await new AccountStore().save({credentials: 'of the other'});
		await answer('yes');
		await until(() => getFrame().includes('Not logged in'));
		t.regex(getFrame(), /already linked/);
		t.is(processes.length, 0);
		const saved = await new AccountStore().load();
		t.is(saved?.credentials, 'of the other');
	},
);

serial('nor is one that another window is using now', async t => {
	const {answer, getFrame, processes} = open(t);
	await until(() => getFrame().includes('Go on:'));
	const other = new WindowLock(windowFile);
	await other.take();
	await new AccountStore().save({credentials: 'of the other'});
	await answer('yes');
	await until(() => getFrame().includes('Not logged in'));
	t.regex(getFrame(), /open in another window/);
	t.is(processes.length, 0);
	t.true(await hasSavedAccount());
	await other.leave();
});

for (const reason of ['outdated', 'logged-out']) {
	serial(
		`a login that fails deletes only what it has written: ${reason}`,
		async t => {
			const {answer, getFrame, processes, getLast} = open(t);
			await answer('yes');
			await until(() => processes.length === 1);
			getLast().say({type: 'code', text: 'https://wa.me/first'});
			await until(() => getFrame().includes('█'));
			// Written by something that does not look at the windows
			await new AccountStore().save({credentials: 'of the other'});
			getLast().say({type: 'over', reason});
			await until(() => getFrame().includes('Not logged in'));
			const saved = await new AccountStore().load();
			t.is(saved?.credentials, 'of the other');
		},
	);
}

serial('leaving tells the phone, and forgets the keys', async t => {
	await t.throwsAsync(logOut(), {message: 'Nobody is logged in to WhatsApp'});

	await new AccountStore().save({credentials: 'made up'});
	const {options, processes, getLast} = makeStarter();
	const leaving = logOut(options);
	await until(() => processes.length === 1);
	getLast().answers['logOut'] = undefined;
	getLast().say({type: 'status', status: 'connected'});
	t.deepEqual(await leaving, {isUnlinked: true});
	t.is(getLast().getCall('logOut')?.method, 'logOut');
	t.false(await hasSavedAccount());
	t.true(getLast().isKilled);
});

serial(
	'leaving forgets the keys also when the phone cannot be told',
	async t => {
		await new AccountStore().save({credentials: 'made up'});
		const {options, processes, getLast} = makeStarter();
		const leaving = logOut(options);
		await until(() => processes.length === 1);
		getLast().exit();
		t.deepEqual(await leaving, {isUnlinked: false});
		t.false(await hasSavedAccount());

		// Who was unlinked from the phone is already out
		await new AccountStore().save({credentials: 'made up'});
		const again = logOut(options);
		await until(() => processes.length === 2);
		getLast().say({type: 'over', reason: 'logged-out'});
		t.deepEqual(await again, {isUnlinked: true});
		t.false(await hasSavedAccount());
	},
);

serial('leaving does not touch what another window is using', async t => {
	await new AccountStore().save({credentials: 'made up'});
	const other = new WindowLock(windowFile);
	await other.take();
	const {options, processes} = makeStarter();
	await t.throwsAsync(logOut(options), {name: 'OtherWindowError'});
	t.is(processes.length, 0);
	t.true(await hasSavedAccount());
	await other.leave();
});

for (const reason of ['crash', 'logged-out']) {
	serial(
		`the login fails if the process stops while finishing: ${reason}`,
		async t => {
			const {answer, getFrame, processes, getLast} = open(t);
			await answer('yes');
			await until(() => processes.length === 1);
			const child = getLast();
			delete child.answers['finish'];
			child.say({type: 'save', id: 1, change: {credentials: 'mine'}});
			child.say({type: 'linked'});
			child.say({type: 'settled'});
			await until(() => child.getCall('finish') !== undefined);
			if (reason === 'crash') child.exit();
			else {
				child.say({type: 'over', reason: 'logged-out'});
				child.say({
					type: 'answer',
					id: child.getCall('finish')!.id,
					value: undefined,
				});
			}

			await until(() =>
				/Not logged in|is linked to this computer/.test(getFrame()),
			);
			t.regex(getFrame(), /Not logged in/);
			t.false(await hasSavedAccount());
			if (reason === 'crash')
				t.regex(getFrame().replaceAll(/\s+/g, ' '), /on your phone/i);
		},
	);
}

serial('a login is good also if the process is slow to end', async t => {
	t.timeout(30_000);
	const {answer, getFrame, processes, getLast} = open(t);
	await answer('yes');
	await until(() => processes.length === 1);
	const child = getLast();
	delete child.answers['finish'];
	child.say({type: 'save', id: 1, change: {credentials: 'mine'}});
	child.say({type: 'linked'});
	child.say({type: 'settled'});
	await until(() => child.getCall('finish') !== undefined);
	await delay(5500);
	await until(() =>
		/Not logged in|is linked to this computer/.test(getFrame()),
	);
	t.regex(getFrame(), /is linked to this computer/);
	t.true(await hasSavedAccount());
});
