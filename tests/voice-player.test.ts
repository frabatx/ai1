/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import type {Message, VoiceMessage} from '../source/types/instagram.js';
import type {startPlayback} from '../source/utils/video-player.js';
import {
	createVoicePlayer,
	formatVoiceTime,
	getNextVoice,
	getVoiceProgress,
} from '../source/utils/voice-player.js';
import {getWaveBars} from '../source/utils/waveform.js';

const makeVoice = (id: string, durationMs?: number): VoiceMessage => ({
	id,
	threadId: 'alice',
	timestamp: new Date(),
	userId: 'alice',
	username: 'alice',
	isOutgoing: false,
	itemType: 'voice',
	audioUrl: `https://cdn.example/${id}.m4a`,
	durationMs,
});

type Sound = Parameters<typeof startPlayback>[0] & {isStopped: boolean};

const makePlayer = (chat: Message[] = []) => {
	const sounds: Sound[] = [];
	const downloads: string[] = [];
	const problems: string[] = [];
	let savedSpeed = 1;
	const player = createVoicePlayer({
		getSpeed: () => savedSpeed,
		getNext: message => getNextVoice(chat, message),
		onSpeed(speed) {
			savedSpeed = speed;
		},
		onError(problem) {
			problems.push(problem);
		},
		play(options) {
			const sound = {...options, isStopped: false};
			sounds.push(sound);
			return () => {
				sound.isStopped = true;
			};
		},
		download(url) {
			downloads.push(url);
			return {
				async *read() {
					yield new Uint8Array();
				},
				stop() {
					downloads.push(`stop ${url}`);
				},
			};
		},
	});
	return {player, sounds, downloads, problems};
};

const delay = async (ms: number) =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

const voice = makeVoice('one', 8000);

test('a voice message pauses and goes on from the same point', t => {
	const {player, sounds, downloads} = makePlayer();
	let changes = 0;
	const unsubscribe = player.subscribe(() => {
		changes++;
	});
	player.toggle(voice);
	t.like(sounds[0], {startAt: 0, speed: 1, hasSound: true, size: undefined});
	sounds[0]!.onProgress!(2.5);
	t.like(player.getPlayback(), {isPlaying: true, position: 2.5});
	t.is(changes, 2);

	// The same message again, or no message, is the one there is
	player.toggle(voice);
	t.true(sounds[0]!.isStopped);
	t.like(player.getPlayback(), {isPlaying: false, position: 2.5});
	player.toggle();
	t.like(sounds[1], {startAt: 2.5});
	t.is(downloads.length, 1);

	unsubscribe();
	player.pause();
	player.pause();
	t.true(sounds[1]!.isStopped);
	t.is(changes, 4);
});

test('one voice message at a time', t => {
	const {player, sounds, downloads} = makePlayer();
	player.toggle(voice);
	sounds[0]!.onProgress!(5);
	player.toggle(makeVoice('two'));
	t.true(sounds[0]!.isStopped);
	t.like(player.getPlayback(), {isPlaying: true, position: 0});
	t.is(player.getPlayback()!.message.id, 'two');
	t.deepEqual(downloads, [
		'https://cdn.example/one.m4a',
		'stop https://cdn.example/one.m4a',
		'https://cdn.example/two.m4a',
	]);
});

test('at the end it goes away, and hearing it again downloads nothing', t => {
	const {player, sounds, downloads} = makePlayer();
	player.toggle(voice);
	sounds[0]!.onEnd();
	t.is(player.getPlayback(), undefined);
	player.toggle();
	t.is(sounds.length, 1);

	player.toggle(voice);
	t.like(sounds[1], {startAt: 0});
	t.is(downloads.length, 1);
	player.close();
	t.true(sounds[1]!.isStopped);
	t.is(player.getPlayback(), undefined);
	t.is(downloads.at(-1), 'stop https://cdn.example/one.m4a');
});

test('the speed changes from the same point and stays for the next ones', t => {
	const {player, sounds} = makePlayer();
	player.changeSpeed();
	player.toggle(voice);
	sounds[0]!.onProgress!(3);
	player.changeSpeed();
	t.true(sounds[0]!.isStopped);
	t.like(sounds[1], {startAt: 3, speed: 1.5});

	// Paused, it stays paused
	player.pause();
	player.changeSpeed();
	t.is(sounds.length, 2);
	player.toggle(makeVoice('two'));
	t.like(sounds[2], {speed: 2});
	player.changeSpeed();
	t.like(sounds[3], {speed: 1});
});

test('skipping many times starts the sound only once', async t => {
	const {player, sounds, downloads} = makePlayer();
	player.toggle(voice);
	sounds[0]!.onProgress!(6);
	player.skip(-5);
	player.skip(-5);
	t.true(sounds[0]!.isStopped);
	t.like(player.getPlayback(), {isPlaying: true, position: 0});
	player.skip(5);
	t.is(sounds.length, 1);
	await delay(250);
	t.is(sounds.length, 2);
	t.like(sounds[1], {startAt: 5});

	player.moveTo(0.25);
	t.is(player.getPlayback()!.position, 2);
	// Paused before the sound starts again: it must not
	player.pause();
	await delay(250);
	t.is(sounds.length, 2);
	player.skip(1);
	await delay(250);
	t.is(sounds.length, 2);
	t.is(player.getPlayback()!.position, 3);

	player.skip(5);
	t.is(player.getPlayback(), undefined);
	// It may still have been downloading
	t.is(downloads.at(-1), 'stop https://cdn.example/one.m4a');
	player.skip(5);
	player.moveTo(0.5);
	t.is(player.getPlayback(), undefined);
});

test('what cannot be played says why and is downloaded again', t => {
	const {player, sounds, downloads, problems} = makePlayer();
	player.toggle(voice);
	sounds[0]!.onError('Instagram did not give the media (403)');
	t.is(player.getPlayback(), undefined);
	t.deepEqual(problems, ['Instagram did not give the media (403)']);
	player.toggle(voice);
	t.is(downloads.filter(url => !url.startsWith('stop')).length, 2);
});

test('voice messages in a row play one after the other', async t => {
	const chat = [voice, makeVoice('two', 4000), makeVoice('three', 4000)];
	const {player, sounds, downloads} = makePlayer(chat);
	player.toggle(voice);
	player.changeSpeed();
	sounds[1]!.onEnd();
	t.like(player.getPlayback(), {isPlaying: true, position: 0, speed: 1.5});
	t.is(player.getPlayback()!.message.id, 'two');
	await delay(250);
	t.like(sounds[2], {startAt: 0, speed: 1.5});

	// Closed before the next one starts, it stays closed
	sounds[2]!.onEnd();
	t.is(player.getPlayback()!.message.id, 'three');
	player.close();
	await delay(250);
	t.is(sounds.length, 3);
	t.is(player.getPlayback(), undefined);

	// Skipping goes on too, and downloads only where it stops
	downloads.length = 0;
	player.toggle(voice);
	for (let count = 0; count < 3; count++) player.skip(5);
	t.is(player.getPlayback()!.message.id, 'three');
	await delay(250);
	t.deepEqual(
		downloads.filter(url => !url.startsWith('stop')),
		['https://cdn.example/one.m4a', 'https://cdn.example/three.m4a'],
	);
	sounds.at(-1)!.onEnd();
	t.is(player.getPlayback(), undefined);

	// Whoever paused does not want the next one
	player.toggle(voice);
	player.pause();
	player.skip(10);
	t.is(player.getPlayback(), undefined);
});

test('only what the same person sent right after is next', t => {
	const next = makeVoice('two');
	t.is(getNextVoice([voice, next], voice), next);
	t.is(getNextVoice([voice, next], next), undefined);
	t.is(getNextVoice([next], voice), undefined);
	t.is(getNextVoice([voice, {...next, userId: 'bob'}], voice), undefined);
	const text: Message = {...next, id: 'text', itemType: 'text', text: 'hi'};
	t.is(getNextVoice([voice, text, next], voice), undefined);
});

test('the screen changes only when there is something new to show', t => {
	const {player, sounds} = makePlayer();
	let changes = 0;
	player.toggle(makeVoice('long', 120_000));
	player.subscribe(() => {
		changes++;
	});
	for (let step = 1; step <= 10; step++) {
		sounds[0]!.onProgress!(step / 5);
	}

	// One second, and then the other
	t.is(changes, 2);
	sounds[0]!.onProgress!(2.6);
	t.is(changes, 2);
	// It still goes on from the exact point
	player.toggle();
	player.toggle();
	t.like(sounds[1], {startAt: 2.6});
});

test('time and progress, also when Instagram does not say how long it is', t => {
	const playback = {message: voice, isPlaying: true, position: 4.9, speed: 1};
	t.is(formatVoiceTime(voice), '0:08');
	t.is(formatVoiceTime(voice, playback), '0:04 / 0:08');
	t.is(getVoiceProgress({...playback, position: 2}), 0.25);
	t.is(getVoiceProgress({...playback, position: 9}), 1);

	const unknown = makeVoice('two');
	t.is(formatVoiceTime(unknown), '');
	t.is(formatVoiceTime(unknown, {...playback, message: unknown}), '0:04');
	t.is(getVoiceProgress({...playback, message: unknown}), 0);
});

test('the wave has one bar for each character, whatever is sent', t => {
	t.is(getWaveBars([0, 1], 2), '▁█');
	// The loudest part of each bar, compared with the loudest of all
	t.is(getWaveBars([0, 0.1, 0.2, 0, 0, 0.05], 3), '▅█▃');
	t.is(getWaveBars([0.5, 1], 4), '▅▅██');
	t.is(getWaveBars([0, -1, 1], 3), '▁▁█');
	for (const samples of [undefined, [], [0, 0, 0]]) {
		t.is(getWaveBars(samples, 4), '▂▂▂▂');
	}

	t.is(getWaveBars(Array.from({length: 5000}, Math.random), 24).length, 24);
});
