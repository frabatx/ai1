import {Buffer} from 'node:buffer';
import {Jimp} from 'jimp';
import {describeError, getErrorText} from '../utils/error-text.js';
import {createContextualLogger} from '../utils/logger.js';
import {readAll, type MediaDownload} from '../media/media-download.js';
import {
	getPlaybackProblem,
	isPlayerInstalled,
	missingPlayerMessage,
} from '../media/video-player.js';
import type {Hub} from './hub.js';
import type {Message, ViewOnceMessage} from './types.js';
import {toViewerItem, type OpenResult, type ViewerItem} from './viewable.js';

const logger = createContextualLogger('ViewOnce');

/** How many times view-once media can be opened */
export const MAX_OPEN_COUNTS = {once: 1, replayable: 2} as const;

export const alreadyOpenedMessage = 'Already opened.';
export const takenBackMessage = 'It was taken back.';

/** The same message after it was opened `openCount` times in all. */
export function withOpenCount(
	message: ViewOnceMessage,
	openCount: number,
): ViewOnceMessage {
	const isOver =
		message.isOver === true || openCount >= MAX_OPEN_COUNTS[message.viewMode];
	return {
		...message,
		openCount,
		isOver,
		media: isOver ? undefined : message.media,
	};
}

/** Something that has to be known before the sender is told */
class ViewOnceProblem extends Error {
	/** For the logs, without what the service or the sender wrote */
	readonly description: string;
	/** Whether asking for it again would not help */
	readonly isFinal: boolean;

	constructor(message: string, {description = message, isFinal = false} = {}) {
		super(message);
		this.description = description;
		this.isFinal = isFinal;
	}
}

/**
 * Waits for the whole photo or video and checks that it can be shown, without
 * showing it: nothing can go wrong after the sender was told.
 */
export async function prepareMedia(
	item: ViewerItem,
	download: MediaDownload,
	signal: AbortSignal,
): Promise<ViewerItem> {
	signal.addEventListener('abort', download.stop, {once: true});
	try {
		const data = Buffer.from(await readAll(download));
		if (item.kind === 'photo') {
			await Jimp.read(data);
			return {...item, data};
		}

		const problem = await getPlaybackProblem(download);
		if (problem) throw new Error(problem);
		return {...item, download};
	} catch (error) {
		throw new ViewOnceProblem(getErrorText(error), {
			description: describeError(error),
		});
	} finally {
		signal.removeEventListener('abort', download.stop);
	}
}

export type ViewOnceOptions = {
	/** Stops everything, but only until the sender is told */
	readonly signal: AbortSignal;
	readonly canShowVideos: boolean;
	/** The message as it is now, unless it was taken back meanwhile */
	readonly getCurrent?: () => Message | undefined;
	readonly canPlay?: () => Promise<boolean>;
	readonly prepare?: typeof prepareMedia;
};

/**
 * Opens view-once media. The sender is told first, but only once what they sent
 * is here and can be shown: if telling fails, nothing is shown.
 */
export async function openViewOnce(
	message: ViewOnceMessage,
	hub: Pick<Hub, 'getService' | 'getMessage' | 'markAsOpened' | 'download'>,
	{
		signal,
		canShowVideos,
		getCurrent = () => message,
		canPlay = isPlayerInstalled,
		prepare = prepareMedia,
	}: ViewOnceOptions,
): Promise<OpenResult> {
	const {mediaKind, viewMode, username, threadId, id} = message;
	const {name} = hub.getService(threadId);
	const getItem = async (current: ViewOnceMessage) => {
		if (!current.media) {
			throw new ViewOnceProblem(`${name} did not send it here`);
		}

		const item = toViewerItem(current.media, `View-once from ${username}`);
		if (!item) {
			throw new ViewOnceProblem(`it does not come from ${name}`);
		}

		if (mediaKind === 'video' && item.kind !== 'video') {
			throw new ViewOnceProblem(`${name} sent only a still of it`);
		}

		if (item.kind === 'video' && !canShowVideos) {
			throw new ViewOnceProblem('this terminal cannot show videos', {
				isFinal: true,
			});
		}

		if (item.kind === 'video' && !(await canPlay())) {
			throw new ViewOnceProblem(missingPlayerMessage, {isFinal: true});
		}

		return prepare(
			{...item, isEphemeral: true},
			hub.download(item.file),
			signal,
		);
	};

	const askAgain = async (): Promise<OpenResult | ViewOnceMessage> => {
		const latest = await hub.getMessage(threadId, id);
		if (latest?.itemType !== 'view_once') {
			throw new ViewOnceProblem(`${name} no longer has it in this chat`);
		}

		// It can take a while to be known that it was opened here
		const updated = withOpenCount(
			latest,
			Math.max(latest.openCount, message.openCount),
		);
		if (updated.isOver) return {error: alreadyOpenedMessage, updated};
		if (updated.mediaKind !== mediaKind || updated.viewMode !== viewMode) {
			// Who said yes was asked about something else
			const times = MAX_OPEN_COUNTS[updated.viewMode] === 1 ? 'once' : 'twice';
			return {
				error: `It is a ${updated.mediaKind} to open ${times}: open it again to see it.`,
				updated,
			};
		}

		return updated;
	};

	let current = message;
	let item: ViewerItem;
	try {
		try {
			item = await getItem(current);
		} catch (error) {
			signal.throwIfAborted();
			if (error instanceof ViewOnceProblem && error.isFinal) throw error;
			// Where it is changes in a few hours, and may not come with it
			logger.info(`Asking again for a ${mediaKind}: ${describe(error)}`);
			const latest = await askAgain();
			if (!('itemType' in latest)) return latest;
			current = latest;
			item = await getItem(current);
		}
	} catch (error) {
		signal.throwIfAborted();
		logger.warn(`Not opened, a ${mediaKind}: ${describe(error)}`);
		return {
			error: `This ${mediaKind} cannot be opened: ${getErrorText(error)}. ${username} was not told.`,
		};
	}

	signal.throwIfAborted();
	// It can have been opened on the phone while it was getting ready
	const latest = getCurrent();
	if (latest?.itemType !== 'view_once') return {error: takenBackMessage};
	const openCount = Math.max(latest.openCount, current.openCount);
	if (latest.isOver === true || openCount >= MAX_OPEN_COUNTS[viewMode]) {
		return {error: alreadyOpenedMessage};
	}

	await hub.markAsOpened(threadId, id, openCount > 0);
	return {item, updated: withOpenCount(current, openCount + 1)};
}

const describe = (error: unknown): string =>
	error instanceof ViewOnceProblem ? error.description : describeError(error);
