import type {ServiceInfo} from './connector.js';
import type {ServiceFolder} from './hub.js';
import {getOldestTime} from './thread-utils.js';
import type {Thread} from './types.js';

/** What the list can show at a time */
export type Place = {
	readonly id: string;
	readonly label: string;
	/** More than one only where the services are together */
	readonly folders: readonly ServiceFolder[];
	/** Missing where they are together */
	readonly service?: ServiceInfo;
};

/** What a number opens: a folder, or a service with its folders */
export type Tab = {
	readonly label: string;
	/** For when there is little space */
	readonly shortLabel: string;
	readonly places: readonly Place[];
};

const toPlace = (folder: ServiceFolder): Place => ({
	id: folder.id,
	label: folder.label,
	folders: [folder],
	service: folder.service,
});

/**
 * With one service its folders, one for each number. With more, first all of
 * them together and then each on its own.
 */
export function getTabs(folders: readonly ServiceFolder[]): readonly Tab[] {
	const services = [...new Set(folders.map(({service}) => service))];
	if (services.length <= 1) {
		return folders.map(folder => ({
			label: folder.label,
			shortLabel: folder.label,
			places: [toPlace(folder)],
		}));
	}

	const all: Place = {
		id: 'all',
		label: 'All',
		// Only the first folder of each: the others are for what matters less
		folders: services.map(
			service => folders.find(folder => folder.service === service)!,
		),
	};
	return [
		{label: 'All', shortLabel: 'All', places: [all]},
		...services.map(service => ({
			label: service.name,
			shortLabel: service.shortName,
			places: folders
				.filter(folder => folder.service === service)
				.map(folder => toPlace(folder)),
		})),
	];
}

/** The folder after or before one: of the same service, if it has others. */
export function getNextPlace(
	tabs: readonly Tab[],
	current: Place,
	step: 1 | -1,
): Place {
	const index = tabs.findIndex(({places}) => places.includes(current));
	const {places} = tabs[index]!;
	return places.length > 1
		? places.at((places.indexOf(current) + step) % places.length)!
		: tabs.at((index + step) % tabs.length)!.places[0]!;
}

type LoadedFolder = {
	readonly id: string;
	readonly threads: Thread[];
	readonly hasMore: boolean;
	/** Whether its older chats could not be loaded */
	readonly isStuck: boolean;
};

type JoinedList = {
	readonly threads: Thread[];
	/** The folder to go on from, unless they are all here */
	readonly next: string | undefined;
};

/**
 * The chats of several folders in one list, the latest first. A busy folder
 * gets less far back in time with the same number of chats: what is older than
 * its last one waits, or its next chats would come up in the middle.
 */
export function joinFolders(folders: readonly LoadedFolder[]): JoinedList {
	const rest = folders.filter(({hasMore}) => hasMore);
	const [only] = folders;
	if (folders.length === 1) return {threads: only!.threads, next: rest[0]?.id};

	let next: string | undefined;
	let end = -Infinity;
	for (const {id, threads, isStuck} of rest) {
		const oldest = getOldestTime(threads);
		if (isStuck || !Number.isFinite(oldest) || oldest <= end) continue;
		next = id;
		end = oldest;
	}

	return {
		threads: folders
			.flatMap(({threads}) => threads)
			.filter(({lastActivity}) => lastActivity.getTime() >= end)
			.sort((a, b) => b.lastActivity.getTime() - a.lastActivity.getTime()),
		next: next ?? rest[0]?.id,
	};
}
