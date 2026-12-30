/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import type {TestFn} from 'ava';
import {Jimp} from 'jimp';
import {
	ENTER,
	ESCAPE,
	FOCUS_IN,
	FOCUS_OUT,
	MOUSE_MOVE,
	PASTE,
	TAB,
	UP,
	delay,
	makeClient,
	makeMessage,
	open,
	paste,
	setCompact,
	setVimKeys,
} from './_fake-chat.js';

// The keys that act on what is on screen, in one of the two layouts

const makePicture = async (): Promise<Uint8Array> =>
	new Jimp({width: 40, height: 30, color: 0xff_00_00_ff}).getBuffer(
		'image/png',
	);

export const openChat = async (t: Parameters<typeof open>[0]) => {
	// Some of these take longer than AVA waits
	t.timeout(60_000);
	const client = makeClient();
	client.messages['alice'] = ['one', 'two', 'three'].map(text =>
		makeMessage('alice', text),
	);
	const app = await open(t, client);
	await app.waitFor('hello from alice');
	await app.press(ENTER);
	await app.waitFor('three');
	await client.waitForCall('seen');
	client.calls = [];
	return {client, ...app};
};

export const testKeys = (test: TestFn, isCompact: boolean) => {
	const layout = isCompact ? 'compact' : 'classic';

	test.serial(
		`a key right after Esc is not typed, nor sent (${layout})`,
		async t => {
			await setCompact(isCompact);
			await setVimKeys(true);
			const {client, waitFor, press, getFrame} = await openChat(t);
			await press('not finished', `${ESCAPE}${ENTER}`);
			await waitFor(/i write/);
			await press('i', '!');
			await waitFor('not finished!');

			// They arrive as one: up by one message
			await press(`${ESCAPE}k`, 'r');
			await waitFor('↪ alice: two');
			t.true(getFrame().includes('not finished!'));
			await press(ESCAPE, `${ESCAPE}G`, 'r');
			await waitFor('↪ alice: three');
			await press(ESCAPE);

			// The suggestions are closed first
			await press('\u0015', ':re', `${ESCAPE}k`);
			await waitFor(isCompact ? '> :re' : '❯ :re');
			await press(ENTER);
			await delay(100);
			t.deepEqual(client.names(), []);

			await press(ESCAPE, `${ESCAPE}j`);
			await waitFor('hello from bob');
		},
	);

	// Escape, and then keys that come with it before anything changes on screen
	const kittyEscape = '\u001B[27u';
	const bursts = [
		...['k', ESCAPE, ':', TAB, UP, '\u0001', paste('x')].map(
			key => `${ESCAPE}${key}${ENTER}`,
		),
		`${kittyEscape}${ENTER}`,
		`${kittyEscape}:${ENTER}`,
		// Sequences that mean nothing
		`${ESCAPE}OK${ENTER}`,
		`${ESCAPE}[x${ENTER}`,
		`${ESCAPE}${ESCAPE}[;3D${ENTER}`,
		// What the mouse does, or leaving the window, is not a key with Alt
		...[MOUSE_MOVE, FOCUS_IN, FOCUS_OUT].map(
			report => `${ESCAPE}${report}${ENTER}`,
		),
	];
	for (const vimKeys of [true, false]) {
		test.serial(
			`an Enter that comes together with Esc never sends (${layout}, ${vimKeys ? 'vim' : 'normal'})`,
			async t => {
				await setCompact(isCompact);
				await setVimKeys(vimKeys);
				const leave = async (burst: string, ...before: string[]) => {
					const {client, press} = await openChat(t);
					await press('not finished', ...before);
					await press(burst);
					await delay(150);
					t.deepEqual(client.names(), [], `with ${burst.slice(1)}`);
				};

				await Promise.all(bursts.map(async burst => leave(burst)));
				// The answer to a message is not sent either
				await Promise.all(bursts.map(async burst => leave(burst, TAB, 'r')));
			},
		);
	}

	test.serial(`nor does a photo leave (${layout})`, async t => {
		await setCompact(isCompact);
		const picture = await makePicture();
		const leave = async (key: string) => {
			const {client, press, waitFor} = await openChat(t);
			client.clipboard = {picture};
			await press(PASTE);
			await waitFor('40×30');
			await press(`${ESCAPE}${key}${ENTER}`);
			await delay(150);
			t.deepEqual(client.names(), [], `with ${key.slice(-1)}`);
		};

		for (const vimKeys of [true, false]) {
			// eslint-disable-next-line no-await-in-loop -- one setting at a time
			await setVimKeys(vimKeys);
			// eslint-disable-next-line no-await-in-loop -- one setting at a time
			await Promise.all(
				[TAB, ':', UP, MOUSE_MOVE].map(async key => leave(key)),
			);
		}
	});

	test.serial(`Esc and then any key work together (${layout})`, async t => {
		await setCompact(isCompact);
		await setVimKeys(true);
		const {waitFor, press, getFrame} = await openChat(t);
		await press('text', `${ESCAPE}r`);
		await waitFor('↪ alice: three');
		await press(ESCAPE);
		t.false(getFrame().includes('↪'));
		await press(`${ESCAPE}i`, '!');
		await waitFor('text!');

		// Also the keys that Ink does not tell apart
		await press('\u0015', `${ESCAPE}:`);
		await waitFor(isCompact ? '> :' : '❯ :');
	});

	test.serial(
		`an Enter that is in a pasted text never sends (${layout})`,
		async t => {
			await setCompact(isCompact);
			await setVimKeys(true);
			const start = `${ESCAPE}${ESCAPE}[200~`;
			const leave = async (
				pieces: string[],
				wait: number,
				firstWait = wait,
			) => {
				const {client, press} = await openChat(t);
				await press(TAB, 'r', 'draft');
				for (const [index, piece] of pieces.entries()) {
					// eslint-disable-next-line no-await-in-loop -- one at a time
					await press(piece);
					// eslint-disable-next-line no-await-in-loop -- one at a time
					await delay(index === 0 ? firstWait : wait);
				}

				await delay(150);
				t.deepEqual(client.names(), [], `with ${pieces.length} pieces`);
			};

			const end = `${ESCAPE}[201~`;
			const cuts = [1, 2, 3, 4, 5].map(async cut => {
				const pieces = [end.slice(0, cut), `${end.slice(cut)}${ENTER}`];
				await leave([`${start}text${pieces[0]}`, pieces[1]!], 40);
			});
			// The end comes too late, and only after the Enter
			const lateEnds = [1, 2, 3, 4, 5].map(async cut =>
				leave(
					[`${start}text`, `${ENTER}${end.slice(0, cut)}`, end.slice(cut)],
					0,
					1100,
				),
			);
			await Promise.all([
				...cuts,
				...lateEnds,
				leave([`${ESCAPE}[20`, '0~text', `${ENTER}${ESCAPE}`, '[201~'], 0),
				leave([`${paste('text')}${ESCAPE}[13u`], 40),
				leave([`${start}text`, `${ENTER}${end}`], 1100),
				leave([`${ESCAPE}[20`, '0~text', `${ENTER}${end}`], 40),
			]);
		},
	);

	test.serial(
		`an Enter that was pressed sends, however the terminal says it (${layout})`,
		async t => {
			await setCompact(isCompact);
			await setVimKeys(true);
			const type = async (keys: string, isSent: boolean) => {
				const {client, press} = await openChat(t);
				await press('typed', keys);
				await delay(150);
				t.deepEqual(
					client.names(),
					isSent ? ['send alice typed'] : [],
					`with ${keys.replaceAll(ESCAPE, 'ESC')}`,
				);
			};

			const enters = [ENTER, `${ESCAPE}[13u`, `${ESCAPE}[13;1:1u`];
			// Ctrl and an arrow, Home and End, also as the newer terminals say them
			const moves = ['[1;5D', '[1;1:1C', '[H', 'OF', '[1~', '[8;1:1~'];
			await Promise.all([
				...enters.map(async enter => type(enter, true)),
				...moves.map(async move => type(`${ESCAPE}${move}${ENTER}`, true)),
				// The key that goes up, and a report of the mouse that is not one
				type(`${ESCAPE}[13;1:3u`, false),
				type(`${ESCAPE}[<1;2M${ENTER}`, false),
				type(`${ESCAPE}[x${ESCAPE}[13u`, false),
			]);
		},
	);

	test.serial(
		`an Enter right after something else, or before it, never sends (${layout})`,
		async t => {
			await setCompact(isCompact);
			await setVimKeys(true);
			const send = async (pieces: string[]): Promise<string[] | undefined> => {
				const {client, press, write} = await openChat(t);
				await press('draft');
				const start = performance.now();
				let end = start;
				for (const piece of pieces) {
					// eslint-disable-next-line no-await-in-loop -- one at a time
					if (piece !== pieces[0]) await delay(4);
					end = performance.now();
					write(piece);
				}

				await delay(200);
				// A busy computer can write them too far from each other
				const isTogether = pieces[0] !== ENTER || end - start < 20;
				return isTogether ? client.names() : undefined;
			};

			const sequences = [
				[paste('text'), ENTER],
				[`${paste('text')}${ESCAPE}[1`, '3u'],
				[ENTER, UP, `${ESCAPE}[x`],
				[`${ESCAPE}[x`, UP, ENTER],
			];
			for (const pieces of sequences) {
				let names: string[] | undefined;
				for (let attempt = 0; attempt < 10 && !names; attempt++) {
					// eslint-disable-next-line no-await-in-loop -- one at a time
					names = await send(pieces);
				}

				t.deepEqual(names, [], `with ${JSON.stringify(pieces)}`);
			}
		},
	);

	test.serial(
		`a pasted text cut in pieces does not stop the keys (${layout})`,
		async t => {
			await setCompact(isCompact);
			await setVimKeys(true);
			const send = async (...pieces: string[]) => {
				const {client, press, waitFor} = await openChat(t);
				await press(...pieces);
				// The last one is as if the end never came
				await delay(1100);
				await press('i', 'typed', ENTER);
				await waitFor('typed');
				await client.waitForCall('send');
				t.regex(client.names().join(' '), /^send alice .*typed$/);
			};

			const start = `${ESCAPE}${ESCAPE}[200~pasted`;
			await Promise.all([
				send(`${start}${ESCAPE}[20`, '1~'),
				send(`${start}${ESCAPE}`, '[201~'),
				send(start),
			]);
		},
	);

	test.serial(`without vim keys nothing leaves either (${layout})`, async t => {
		await setCompact(isCompact);
		await setVimKeys(false);
		const {client, waitFor, press, getFrame} = await openChat(t);
		await press('not finished', `${ESCAPE}${ENTER}`);
		await delay(100);
		t.true(getFrame().includes('not finished'));
		await press(TAB, 'k', `${ESCAPE}r`);
		t.false(getFrame().includes('↪'));
		await waitFor('not finished');
		t.deepEqual(client.names(), []);
	});
};
