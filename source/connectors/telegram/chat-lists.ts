import {isDeepStrictEqual} from 'node:util';
import type {tl} from '@mtcute/core';
import Long from 'long';
import type {Folder, PageOptions} from '../../chat/connector.js';
import type {Thread, ThreadPage} from '../../chat/types.js';
import {ARCHIVE} from './chats.js';
import {
	archive,
	changeFilter,
	everything,
	getPeerId,
	isOfFolder,
	orderFilters,
	parseFolders,
	type FolderRules,
	type FoldersUpdate,
} from './folders.js';
import {Journal} from './journal.js';
import {toId} from './people.js';
import {getPeer, type Access} from './requests.js';

/** The most that Telegram gives at a time */
const MAX_AT_ONCE = 100;
/** The most requests for a page, however few of the chats are in the folder */
const MAX_TURNS = 10;

/** Goes through the chats of Telegram, from the latest to the oldest */
class Walk {
	public isOver = false;
	/** Every chat with something after this has already come */
	public reached = new Date(8.64e15);
	private offset = {date: 0, id: 0, peer: undefined as string | undefined};
	private isFirst = true;
	private readonly access: Access;
	private readonly folderId: number | undefined;

	/** @param folderId - Missing to go through the archived ones too */
	constructor(access: Access, folderId?: number) {
		this.access = access;
		this.folderId = folderId;
	}

	/** Some more chats: those kept above the others come with the first ones. */
	public async next(limit: number): Promise<string[]> {
		const {date, id, peer} = this.offset;
		const askedAt = performance.now();
		const answer = await this.access.library.call({
			_: 'messages.getDialogs',
			excludePinned: !this.isFirst,
			folderId: this.folderId,
			offsetDate: date,
			offsetId: id,
			offsetPeer: peer
				? await getPeer(this.access, peer)
				: {_: 'inputPeerEmpty'},
			limit: Math.min(limit, MAX_AT_ONCE),
			hash: Long.ZERO,
		});
		if (answer._ === 'messages.dialogsNotModified') {
			this.isOver = true;
			return [];
		}

		const ids = this.access.memory.addDialogs(answer, askedAt);
		this.isOver =
			answer._ === 'messages.dialogs' ||
			(this.isFirst
				? answer.dialogs.length >= answer.count
				: answer.dialogs.length === 0);
		this.isFirst = false;
		this.moveOn(answer);
		return ids;
	}

	/** Takes note of where the next ones start. */
	private moveOn({
		dialogs,
		messages,
	}: Pick<tl.messages.RawDialogsSlice, 'dialogs' | 'messages'>): void {
		// Those kept above can be older than all the others
		let last: tl.RawDialog | undefined;
		for (const dialog of dialogs) {
			if (dialog._ === 'dialog' && !dialog.pinned) last = dialog;
		}

		if (!last) return;

		const peer = toId(last.peer);
		const message = messages.find(
			one =>
				one.id === last.topMessage &&
				one._ !== 'messageEmpty' &&
				toId(one.peerId) === peer,
		);
		const date =
			message && message._ !== 'messageEmpty' ? message.date : this.offset.date;
		// Asking from the same place would give the same chats, forever
		if (peer === this.offset.peer) this.isOver = true;
		this.offset = {date, id: last.topMessage, peer};
		this.reached = new Date(date * 1000);
	}
}

/** Gives the chats of a folder, some at a time */
type Pager = {
	readonly hasMore: boolean;
	readonly load: (limit: number) => Promise<string[]>;
};

/** All the chats, or all those in the archive */
class WholePager implements Pager {
	private readonly given = new Set<string>();
	/** Came with the others but did not fit in the page */
	private waiting: string[] = [];
	private readonly walk: Walk;

	constructor(access: Access, folderId: number) {
		this.walk = new Walk(access, folderId);
	}

	public get hasMore(): boolean {
		return this.waiting.length > 0 || !this.walk.isOver;
	}

	public async load(limit: number): Promise<string[]> {
		for (
			let turn = 0;
			turn < MAX_TURNS && this.waiting.length < limit && !this.walk.isOver;
			turn++
		) {
			// eslint-disable-next-line no-await-in-loop -- each says where the next starts
			for (const id of await this.walk.next(limit - this.waiting.length)) {
				// One that moved meanwhile comes twice
				if (this.given.has(id)) continue;
				this.given.add(id);
				this.waiting.push(id);
			}
		}

		const page = this.waiting.slice(0, limit);
		this.waiting = this.waiting.slice(limit);
		return page;
	}
}

/**
 * A folder made by the user. Telegram gives only its rules, and which chats
 * follow them is for the app to find out.
 */
class FolderPager implements Pager {
	/** Those of the folder found so far, and not given yet */
	private readonly found = new Set<string>();
	private readonly given = new Set<string>();
	private pinned: readonly string[] = [];
	private isStarted = false;
	private readonly walk: Walk;
	private readonly access: Access;
	private readonly rules: FolderRules;

	constructor(access: Access, rules: FolderRules) {
		this.access = access;
		this.rules = rules;
		this.walk = new Walk(access);
	}

	public get hasMore(): boolean {
		return this.found.size > 0 || !this.isWalkOver;
	}

	public async load(limit: number): Promise<string[]> {
		if (!this.isStarted) await this.start();
		let ready = this.getReady();
		for (
			let turn = 0;
			turn < MAX_TURNS && ready.length < limit && !this.isWalkOver;
			turn++
		) {
			// eslint-disable-next-line no-await-in-loop -- each says where the next starts
			for (const id of await this.walk.next(MAX_AT_ONCE)) {
				if (
					!this.given.has(id) &&
					isOfFolder(id, this.rules, this.access.memory)
				) {
					this.found.add(id);
				}
			}

			ready = this.getReady();
		}

		const page = ready.slice(0, limit);
		for (const id of page) {
			this.found.delete(id);
			this.given.add(id);
		}

		return page;
	}

	/** If every chat was chosen one by one, there is nothing to go through */
	private get isWalkOver(): boolean {
		return this.rules.kinds === undefined || this.walk.isOver;
	}

	/** Asks for the chats chosen one by one, however old they are */
	private async start(): Promise<void> {
		const {memory, library} = this.access;
		const {pinned, included} = this.rules;
		const peers = [...pinned, ...included];
		for (let start = 0; start < peers.length; start += MAX_AT_ONCE) {
			const askedAt = performance.now();
			const answer =
				// eslint-disable-next-line no-await-in-loop -- one after the other, not to ask too much together
				await library.call({
					_: 'messages.getPeerDialogs',
					peers: peers
						.slice(start, start + MAX_AT_ONCE)
						.map(peer => ({_: 'inputDialogPeer', peer})),
				});
			for (const id of memory.addDialogs(answer, askedAt)) this.found.add(id);
		}

		this.pinned = pinned.map(peer => getPeerId(peer, memory));
		this.isStarted = true;
	}

	/** Those before which nothing else can come, in order */
	private getReady(): string[] {
		const {chats} = this.access.memory;
		const pinned = this.pinned.filter(id => this.found.has(id));
		const others = [...this.found]
			.filter(id => !this.pinned.includes(id))
			.filter(
				id => this.isWalkOver || chats.getLastActivity(id) >= this.walk.reached,
			)
			.sort(
				(a, b) =>
					chats.getLastActivity(b).getTime() -
					chats.getLastActivity(a).getTime(),
			);
		return [...pinned, ...others];
	}
}

/** The lists of chats, each with its folder. */
export class ChatLists {
	public folders: readonly Folder[] = [everything, archive];
	/** Those the user made, as Telegram tells them */
	private filters: readonly tl.TypeDialogFilter[] = [];
	private readonly journal = new Journal<readonly tl.TypeDialogFilter[]>();
	/** When the last answer about them was asked for */
	private filtersAskedAt = 0;
	private rules = new Map<string, FolderRules>();
	private readonly pagers = new Map<string, Pager>();
	/** The one on screen */
	private current = everything.id;
	private readonly access: Access;
	private readonly onFolders: () => void;

	/** @param onFolders - Called when the folders are no longer the same */
	constructor(access: Access, onFolders: () => void) {
		this.access = access;
		this.onFolders = onFolders;
	}

	/** Asks for the folders the user made. */
	public async loadFolders(): Promise<void> {
		const askedAt = performance.now();
		const {filters} = await this.access.library.call({
			_: 'messages.getDialogFilters',
		});
		if (askedAt < this.filtersAskedAt) return;
		this.filtersAskedAt = askedAt;
		this.setFilters(this.journal.replay('', askedAt, filters) ?? filters);
	}

	/** Takes note of what the user changed on another device. */
	public async changeFolders(update: FoldersUpdate): Promise<void> {
		switch (update._) {
			case 'updateDialogFilter': {
				this.editFilters(filters => changeFilter(filters, update));
				break;
			}

			case 'updateDialogFilterOrder': {
				this.editFilters(filters => orderFilters(filters, update));
				break;
			}

			case 'updateDialogFilters': {
				// Something changed, without saying what
				await this.loadFolders();
			}
		}
	}

	public async load(
		folder: string,
		{limit, isNextPage = false}: PageOptions & {readonly isNextPage?: boolean},
	): Promise<ThreadPage> {
		this.current = folder;
		let pager = this.pagers.get(folder);
		if (!isNextPage || !pager) {
			pager = this.makePager(folder);
			this.pagers.set(folder, pager);
		}

		const ids = await pager.load(limit);
		return {
			threads: ids.map(id => this.toThread(id, folder)),
			hasMore: pager.hasMore,
		};
	}

	/** A chat as it has to be shown in the folder on screen. */
	public toThread(id: string, folder = this.current): Thread {
		const thread = this.access.memory.chats.toThread(id);
		const rules = this.rules.get(folder);
		if (!rules) return thread;
		// In each folder the user keeps others above
		const isPinned = rules.pinned.some(
			peer => getPeerId(peer, this.access.memory) === id,
		);
		return {...thread, isPinned};
	}

	private editFilters(
		change: (
			filters: readonly tl.TypeDialogFilter[],
		) => readonly tl.TypeDialogFilter[],
	): void {
		this.journal.note('', change);
		this.setFilters(change(this.filters));
	}

	private setFilters(filters: readonly tl.TypeDialogFilter[]): void {
		this.filters = filters;
		const made = parseFolders(filters);
		this.rules = new Map(made.map(({folder, rules}) => [folder.id, rules]));
		const folders = [everything, ...made.map(({folder}) => folder), archive];
		if (isDeepStrictEqual(folders, this.folders)) return;
		this.folders = folders;
		this.onFolders();
	}

	private makePager(folder: string): Pager {
		if (folder === everything.id) return new WholePager(this.access, 0);
		if (folder === archive.id) return new WholePager(this.access, ARCHIVE);
		const rules = this.rules.get(folder);
		if (rules) return new FolderPager(this.access, rules);
		throw new Error('This folder is no longer there');
	}
}

/** Asks for some chats as they are now. */
export async function loadChats(
	access: Access,
	threadIds: readonly string[],
): Promise<string[]> {
	const peers = await Promise.all(
		threadIds.map(async id => ({
			_: 'inputDialogPeer' as const,
			peer: await getPeer(access, id),
		})),
	);
	const askedAt = performance.now();
	const answer = await access.library.call({
		_: 'messages.getPeerDialogs',
		peers,
	});
	return access.memory.addDialogs(answer, askedAt);
}
