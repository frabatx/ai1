/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import process from 'node:process';
import React from 'react';
import test, {type ExecutionContext} from 'ava';
import {render} from 'ink-testing-library';
import type {LoginScreen} from '../source/ui/components/qr-login.js';
import {ENTER, delay} from './_fake-chat.js';

const {default: QrLogin} = await import('../source/ui/components/qr-login.js');

const open = async (
	t: ExecutionContext,
	logIn: (screen: LoginScreen) => Promise<string>,
) => {
	const {lastFrame, stdin, unmount} = render(
		<QrLogin
			title="Log in to Example"
			steps={['Open Example on your phone', 'Frame this code']}
			logIn={logIn}
		/>,
	);
	t.teardown(unmount);
	await delay(60);
	return {
		unmount,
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

test.serial('the code can change, then the login ends', async t => {
	let screen!: LoginScreen;
	let finish!: (text: string) => void;
	const {getFrame} = await open(t, async given => {
		screen = given;
		screen.showCode('example://first');
		return new Promise(resolve => {
			finish = resolve;
		});
	});
	const first = getFrame();
	t.true(first.includes('1. Open Example on your phone'));
	t.true(first.includes('█'));

	screen.showCode('example://second');
	await delay(60);
	t.true(getFrame().includes('█'));
	t.not(getFrame(), first);

	t.false(screen.signal.aborted);
	finish('Logged in as Alice');
	await delay(60);
	t.true(getFrame().includes('Logged in as Alice'));
	t.false(getFrame().includes('█'));
	t.true(screen.signal.aborted);
	// What arrives late does not hide how it went
	screen.showCode('example://late');
	await delay(60);
	t.true(getFrame().includes('Logged in as Alice'));
	t.is(process.exitCode, undefined);
});

test.serial('a secret is hidden, and asked again if it is wrong', async t => {
	const answers: string[] = [];
	const {getFrame, press} = await open(t, async ({ask}) => {
		const question = {label: 'Password', isSecret: true};
		answers.push(await ask(question));
		const problem = 'That is not the password';
		answers.push(await ask({...question, problem}));
		return 'Logged in';
	});
	// Nothing, or only spaces, is not an answer
	await press(ENTER, ' ', ENTER);
	t.deepEqual(answers, []);
	await press('hidden', ENTER);
	t.false(getFrame().includes('hidden'));
	t.true(getFrame().includes('That is not the password'));
	await press('right');
	t.false(getFrame().includes('right'));
	// Twice: the second one answers nothing
	await press(ENTER, ENTER);
	t.deepEqual(answers, [' hidden', 'right']);
	t.true(getFrame().includes('Logged in'));
});

test.serial('why nobody is logged in is said', async t => {
	const {getFrame} = await open(t, async () => {
		throw new Error('The code was refused');
	});
	t.true(getFrame().includes('Not logged in: The code was refused'));
	t.is(process.exitCode, 1);
	process.exitCode = undefined;
});

test.serial('closing the screen stops what the service was doing', async t => {
	let signal!: AbortSignal;
	const {unmount} = await open(t, async screen => {
		signal = screen.signal;
		return new Promise(() => {});
	});
	t.false(signal.aborted);
	unmount();
	t.true(signal.aborted);
});
