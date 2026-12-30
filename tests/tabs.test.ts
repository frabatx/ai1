/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import type {ServiceInfo} from '../source/chat/connector.js';
import {getNextPlace, getTabs, joinFolders} from '../source/chat/tabs.js';
import type {Thread} from '../source/chat/types.js';

const makeService = (name: string): ServiceInfo => ({
	id: name.toLowerCase(),
	name,
	shortName: name.slice(0, 2).toUpperCase(),
	colors: ['red'],
});

const makeFolders = (service: ServiceInfo, ...labels: string[]) =>
	labels.map(label => ({id: `${service.id}:${label}`, label, service}));

/** Chats written to on each of those days */
const makeThreads = (name: string, ...days: number[]): Thread[] =>
	days.map(day => ({
		id: `${name}${day}`,
		title: name,
		users: [],
		lastActivity: new Date(2026, 0, day),
		unread: false,
		muted: false,
	}));

const getIds = (threads: Thread[]) => threads.map(({id}) => id).join(' ');

test('with one service each number is a folder', t => {
	const tabs = getTabs(makeFolders(makeService('Red'), 'Main', 'Other'));
	t.deepEqual(
		tabs.map(({label, places}) => [label, places.length]),
		[
			['Main', 1],
			['Other', 1],
		],
	);
	const [main, other] = tabs.map(({places}) => places[0]!);
	t.is(getNextPlace(tabs, main!, 1), other!);
	t.is(getNextPlace(tabs, other!, 1), main!);
	t.is(getNextPlace(tabs, main!, -1), other!);
});

test('with more services the first number is for all of them', t => {
	const tabs = getTabs([
		...makeFolders(makeService('Red'), 'Main', 'Other'),
		...makeFolders(makeService('Blue'), 'Chats'),
	]);
	t.deepEqual(
		tabs.map(({label, shortLabel}) => `${label} ${shortLabel}`),
		['All All', 'Red RE', 'Blue BL'],
	);
	const [all] = tabs[0]!.places;
	t.deepEqual(
		all!.folders.map(({id}) => id),
		['red:Main', 'blue:Chats'],
	);

	// Tab stays in the service, unless it has a single folder
	const [main, other] = tabs[1]!.places;
	const [chats] = tabs[2]!.places;
	t.is(getNextPlace(tabs, main!, 1), other!);
	t.is(getNextPlace(tabs, other!, 1), main!);
	t.is(getNextPlace(tabs, chats!, 1), all!);
	t.is(getNextPlace(tabs, all!, 1), main!);
	t.is(getNextPlace(tabs, all!, -1), chats!);
});

test('chats of more folders come by time, and never in the middle', t => {
	const quiet = {
		id: 'quiet',
		threads: makeThreads('q', 20, 9, 2),
		hasMore: true,
		isStuck: false,
	};
	const busy = {
		id: 'busy',
		threads: makeThreads('b', 21, 19, 15),
		hasMore: true,
		isStuck: false,
	};
	// Before the 15th there can be others in the busy one: they come first
	const first = joinFolders([quiet, busy]);
	t.is(getIds(first.threads), 'b21 q20 b19 b15');
	t.is(first.next, 'busy');

	const more = {...busy, threads: makeThreads('b', 21, 19, 15, 8, 1)};
	const second = joinFolders([quiet, more]);
	t.is(getIds(second.threads), 'b21 q20 b19 b15 q9 b8 q2');
	t.is(second.next, 'quiet');

	const last = joinFolders([{...quiet, hasMore: false}, more]);
	t.is(getIds(last.threads), 'b21 q20 b19 b15 q9 b8 q2 b1');
	t.is(last.next, 'busy');
});

test('a folder that does not go on does not stop the others', t => {
	const stuck = {
		id: 'stuck',
		threads: makeThreads('s', 21, 20),
		hasMore: true,
		isStuck: true,
	};
	const other = {
		id: 'other',
		threads: makeThreads('o', 19, 3),
		hasMore: true,
		isStuck: false,
	};
	const joined = joinFolders([stuck, other]);
	t.is(getIds(joined.threads), 's21 s20 o19 o3');
	t.is(joined.next, 'other');
	// At the end it is tried again
	t.is(joinFolders([stuck, {...other, hasMore: false}]).next, 'stuck');
});

test('a folder alone stays as the service gives it', t => {
	const threads = makeThreads('a', 3, 20, 9).map((thread, index) => ({
		...thread,
		isPinned: index === 0,
	}));
	const folder = {id: 'only', threads, hasMore: false, isStuck: false};
	t.deepEqual(joinFolders([folder]), {threads, next: undefined});
	t.deepEqual(joinFolders([]), {threads: [], next: undefined});
});
