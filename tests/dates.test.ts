/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {formatDay, formatDuration, formatTime} from '../source/utils/dates.js';

const now = new Date(2026, 11, 29, 0, 30);

test('the day of a message is written out', t => {
	const format = (date: Date) => formatDay(date, 'long', now);
	t.is(format(new Date(2026, 11, 29, 0, 5)), 'Today');
	// Half an hour ago, but the day before
	t.is(format(new Date(2026, 11, 28, 23, 59)), 'Yesterday');
	t.is(format(new Date(2026, 11, 22, 12)), 'Tue 22 December');
	t.is(format(new Date(2025, 11, 22, 12)), 'Mon 22 December 2025');
});

test('the short day fits the column of the list', t => {
	const format = (date: Date) => formatDay(date, 'short', now);
	t.is(format(new Date(2026, 11, 28, 23, 59)), 'Mon');
	t.is(format(new Date(2026, 11, 23, 12)), 'Wed');
	// A week ago is the same day of the week: the date tells them apart
	t.is(format(new Date(2026, 11, 22, 12)), '22/12');
	t.is(format(new Date(2025, 0, 2, 12)), '02/01/25');
});

test('times and durations', t => {
	t.is(formatTime(new Date(2026, 0, 1, 9, 5)), '09:05');
	t.is(formatDuration(5200), '0:05');
	t.is(formatDuration(59_800), '1:00');
	t.is(formatDuration(65_000), '1:05');
});
