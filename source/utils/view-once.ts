import {Buffer} from 'node:buffer';
import {Jimp} from 'jimp';
import type {InstagramClient} from '../client.js';
import type {ViewOnceMessage} from '../types/instagram.js';
import {getErrorText} from './error-text.js';
import {createContextualLogger} from './logger.js';
import {downloadMedia, type MediaDownload} from './media-download.js';
import {MAX_OPEN_COUNTS} from './rich-media-parser.js';
import {describeError} from './shape.js';
import {
	getPlaybackProblem,
	isPlayerInstalled,
	missingPlayerMessage,
} from './video-player.js';
import {toViewerItem, type OpenResult, type ViewerItem} from './viewable.js';

const logger = createContextualLogger('ViewOnce');

export const alreadyOpenedMessage = 'Already opened.';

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
	/** For the logs, without what Instagram or the sender wrote */
	readonly description: string;
	/** Whether asking Instagram for it again would not help */
	readonly isFinal: boolean;

	constructor(message: string, {description = message, isFinal = false} = {}) {
		super(message);
		this.description = description;
		this.isFinal = isFinal;
	}
}

async function readAll(download: MediaDownload): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	for await (const chunk of download.read()) chunks.push(chunk);
	return Buffer.concat(chunks);
}

/**
 * Downloads the whole photo or video and checks that it can be shown, without
 * showing it: nothing can go wrong after the sender was told.
 */
export async function prepareMedia(
	item: ViewerItem,
	signal: AbortSignal,
): Promise<ViewerItem> {
	const download = downloadMedia(item.url);
	signal.addEventListener('abort', download.stop, {once: true});
	try {
		const data = await readAll(download);
		if (item.kind === 'image') {
			await Jimp.read(Buffer.from(data));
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
	readonly canPlay?: () => Promise<boolean>;
	readonly prepare?: typeof prepareMedia;
};

/**
 * Opens view-once media. The sender is told first, but only once what they sent
 * is here and can be shown: if telling fails, nothing is shown.
 */
export async function openViewOnce(
	message: ViewOnceMessage,
	client: Pick<InstagramClient, 'getMessage' | 'markViewOnceAsOpened'>,
	{
		signal,
		canShowVideos,
		canPlay = isPlayerInstalled,
		prepare = prepareMedia,
	}: ViewOnceOptions,
): Promise<OpenResult> {
	const {mediaKind, viewMode, username, threadId, id} = message;
	const getItem = async (current: ViewOnceMessage) => {
		if (!current.media) {
			throw new ViewOnceProblem('Instagram did not send it here');
		}

		const item = toViewerItem(current.media, `View-once from ${username}`);
		if (!item) {
			throw new ViewOnceProblem('its address is not one of Instagram');
		}

		if (mediaKind === 'video' && item.kind !== 'video') {
			throw new ViewOnceProblem('Instagram sent only a still of it');
		}

		if (item.kind === 'video' && !canShowVideos) {
			throw new ViewOnceProblem('this terminal cannot show videos', {
				isFinal: true,
			});
		}

		if (item.kind === 'video' && !(await canPlay())) {
			throw new ViewOnceProblem(missingPlayerMessage, {isFinal: true});
		}

		return prepare({...item, isEphemeral: true}, signal);
	};

	const askAgain = async (): Promise<OpenResult | ViewOnceMessage> => {
		const latest = await client.getMessage(threadId, id);
		if (latest?.itemType !== 'view_once') {
			throw new ViewOnceProblem('Instagram no longer has it in this chat');
		}

		// Instagram can take a while to know that it was opened here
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
			// Addresses last a few hours, and what comes live may not have one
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
	await client.markViewOnceAsOpened(threadId, id, current.openCount > 0);
	return {item, updated: withOpenCount(current, current.openCount + 1)};
}

const describe = (error: unknown): string =>
	error instanceof ViewOnceProblem ? error.description : describeError(error);
