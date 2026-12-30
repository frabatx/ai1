/* eslint-disable @typescript-eslint/no-unsafe-call, no-control-regex */

import {Buffer} from 'node:buffer';
import test from 'ava';
import {
	encodeFrame,
	getFfmpegArguments,
	getVideoLayout,
	makeProgressReader,
} from '../source/media/video-player.js';

const area = {
	row: 2,
	column: 1,
	rows: 40,
	columns: 100,
	cellWidth: 10,
	cellHeight: 20,
};

test('videos keep their proportions and stay inside the area', t => {
	const portrait = getVideoLayout({width: 1080, height: 1920}, area);
	t.is(portrait.rows, 40);
	t.is(portrait.columns, 45);
	t.is(portrait.column, 28);
	t.is(portrait.pixelWidth % 2, 0);

	const landscape = getVideoLayout({width: 1920, height: 1080}, area);
	t.is(landscape.columns, 100);
	t.is(landscape.rows, 28);
	t.is(landscape.row, 8);

	// Unknown size: assume a portrait video
	t.deepEqual(
		getVideoLayout({}, area),
		getVideoLayout({width: 9, height: 16}, area),
	);
});

test('frames are split in chunks and replace the previous one', t => {
	const layout = getVideoLayout({width: 1, height: 1}, area);
	const output = encodeFrame(Buffer.alloc(9000), layout, 0);
	const payloads = [...output.matchAll(/_G([^;\u001B]*);([^\u001B]*)/g)];

	t.is(payloads.length, 3);
	t.true(payloads.every(match => match[2]!.length <= 4096));
	t.deepEqual(
		payloads.map(([, control]) => /m=(\d)/.exec(control!)?.[1]),
		['1', '1', '0'],
	);
	t.true(output.includes('i=901,p=1'));
	t.true(output.includes('a=d,d=I,i=902'));
});

test('ffmpeg reads only what the app gives it', t => {
	const size = {width: 2, height: 2};
	const result = getFfmpegArguments({size, hasSound: true, startAt: 5});
	const getOption = (name: string) => result[result.indexOf(name) + 1];
	// Neither the network nor the files of this computer
	t.is(getOption('-protocol_whitelist'), 'cache,pipe');
	t.is(getOption('-i'), 'cache:pipe:0');
	t.is(getOption('-ss'), '5.00');
	// Or it would take the video for keys pressed
	t.true(result.includes('-nostdin'));
	t.true(result.includes('0:a:0'));
	t.false(getFfmpegArguments({size, hasSound: false}).includes('0:a:0'));
});

test('only sound without a picture can be faster and tells where it is', t => {
	const voice = getFfmpegArguments({hasSound: true, speed: 1.5});
	t.is(voice[voice.indexOf('-af') + 1], 'atempo=1.5');
	t.is(voice[voice.indexOf('-progress') + 1], 'pipe:1');
	// It would hold it to the normal speed
	t.false(voice.includes('-re'));
	t.is(voice[voice.indexOf('-protocol_whitelist') + 1], 'cache,pipe');
	t.false(getFfmpegArguments({hasSound: true}).includes('-af'));

	const size = {width: 2, height: 2};
	const video = getFfmpegArguments({size, hasSound: true});
	t.true(video.includes('-re'));
	// The frames go there
	t.false(video.includes('-progress'));
});

test('the position is read whichever way it comes', t => {
	const positions: number[] = [];
	const read = makeProgressReader(seconds => {
		positions.push(seconds);
	});
	const write = (text: string) => {
		read(Buffer.from(text));
	};

	write('out_time_us=N/A\nprogress=continue\n');
	t.deepEqual(positions, []);
	write('bitrate=1\nout_time_us=200000\nprogress=continue\n');
	write('out_time_us=4000');
	t.deepEqual(positions, [0.2]);
	write('00\nprogress=continue\n');
	t.deepEqual(positions, [0.2, 0.4]);
	write('out_time_us=600000\nprogress=continue\nout_time_us=800000\n');
	t.deepEqual(positions, [0.2, 0.4, 0.8]);
});
