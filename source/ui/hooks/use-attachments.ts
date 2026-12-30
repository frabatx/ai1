import {useEffect, useRef} from 'react';
import type {Attachments, Drafts} from '../../chat/drafts.js';
import type {Hub} from '../../chat/hub.js';
import type {Thread} from '../../chat/types.js';
import type {ClipboardContent} from '../../media/clipboard.js';
import {getRefusal} from '../../chat/chat-commands.js';
import {getErrorText, notLoadedMessage} from '../../utils/error-text.js';
import {findDroppedFiles} from '../../utils/path-utils.js';
import {changePhotoQuality, preparePhotoApart} from '../../media/photo.js';
import {
	readMedia,
	getPhotoQuality,
	renewMedia,
	type MediaToSend,
	type MediaView,
} from '../../media/to-send.js';

/** For how long all of these can be seen; the first is the usual one. */
export function getCommonViews(
	hub: Pick<Hub, 'getMediaViews'>,
	threadId: string,
	media: readonly MediaToSend[],
): readonly MediaView[] {
	const kinds = [...new Set(media.map(({kind}) => kind))];
	const [first = [], ...others] = kinds.map(kind =>
		hub.getMediaViews(threadId, kind),
	);
	return first.filter(view => others.every(views => views.includes(view)));
}

export const cannotDisappearMessage =
	'Videos cannot disappear here: send them apart from what does';

/** One that may be there already is still the same one only as it was */
export const alreadySentMessage =
	'First send again what may be there already, or take it away with Esc';

type AttachmentsOptions = {
	readonly hub: Pick<Hub, 'getMediaViews'>;
	readonly drafts: Drafts;
	readonly thread: Thread | undefined;
	readonly readClipboard: () => Promise<ClipboardContent>;
	/** Called after every change of the drafts */
	readonly onChange: () => void;
	readonly onMessage: (text: string) => void;
	readonly onError: (text: string) => void;
};

export type AttachmentsActions = {
	/** Those of the open chat */
	readonly current: Attachments | undefined;
	/** For how long they can be seen */
	readonly views: readonly MediaView[];
	/** Whether something is about to appear */
	readonly isPreparing: () => boolean;
	/** Attaches what is in the clipboard, or returns the text that is there */
	readonly paste: () => Promise<string | undefined>;
	/** Attaches the files dropped on the terminal, or says that there are none */
	readonly drop: (text: string) => Promise<boolean>;
	readonly changeView: () => void;
	readonly changeQuality: () => void;
	readonly removeLast: () => void;
	/** Takes them all away, also those still being prepared */
	readonly remove: () => void;
};

/** What was refused is another one as soon as it changes. */
const getMedia = ({media, isTried}: Attachments): readonly MediaToSend[] =>
	isTried ? renewMedia(media) : media;

/** The photos and videos waiting to be sent, in each chat. */
export function useAttachments({
	hub,
	drafts,
	thread,
	readClipboard,
	onChange,
	onMessage,
	onError,
}: AttachmentsOptions): AttachmentsActions {
	// What is being prepared: when it is no longer the same, it is not wanted
	const preparationRef = useRef<symbol | undefined>(undefined);

	const change = (threadId: string, attachments: Attachments | undefined) => {
		drafts.attach(threadId, attachments);
		onChange();
	};

	const getCurrent = () => thread && drafts.get(thread.id).attachments;

	/** Those that can still change: if not, says why */
	const getFree = () => {
		if (preparationRef.current) return undefined;
		const latest = getCurrent();
		if (latest?.isUncertain) onError(alreadySentMessage);
		return latest?.isUncertain ? undefined : latest;
	};

	const cancel = () => {
		if (!preparationRef.current) return;
		preparationRef.current = undefined;
		onMessage('');
	};

	// Nothing must appear in a chat after it was left
	const cancelRef = useRef(cancel);
	cancelRef.current = cancel;
	useEffect(
		() => () => {
			cancelRef.current();
		},
		[thread?.id],
	);

	/** Runs something that ends with attachments, unless it is taken back. */
	const prepare = async <T>(
		work: (isWanted: () => boolean) => Promise<T>,
		failure = 'Not attached',
	): Promise<T | undefined> => {
		const preparation = Symbol('preparation');
		const isWanted = () => preparationRef.current === preparation;
		preparationRef.current = preparation;
		try {
			const result = await work(isWanted);
			return isWanted() ? result : undefined;
		} catch (error) {
			if (isWanted()) onError(`${failure}: ${getErrorText(error)}`);
			return undefined;
		} finally {
			if (isWanted()) preparationRef.current = undefined;
		}
	};

	/** @param sources - how to get each of them, one at a time */
	const attach = async (
		{id, personId, ...target}: Thread,
		sources: ReadonlyArray<() => Promise<MediaToSend>>,
		isWanted: () => boolean,
	) => {
		const refusal = getRefusal({id, ...target});
		if (refusal) throw new Error(refusal);
		// The id of a new chat changes once it is loaded
		if (personId !== undefined) throw new Error(notLoadedMessage);
		if (drafts.get(id).attachments?.isUncertain) {
			throw new Error(alreadySentMessage);
		}

		for (const [index, read] of sources.entries()) {
			const count =
				sources.length > 1 ? ` ${index + 1} of ${sources.length}` : '';
			onMessage(`Preparing${count}...`);
			// eslint-disable-next-line no-await-in-loop -- each takes a lot of memory
			const item = await read();
			if (!isWanted()) return;

			const {attachments} = drafts.get(id);
			const view = attachments?.view ?? 'keep';
			const all = [...(attachments ? getMedia(attachments) : []), item];
			if (!getCommonViews(hub, id, all).includes(view)) {
				throw new Error(cannotDisappearMessage);
			}

			change(id, {media: all, view});
		}

		// The keys come back, in place of the message
		onMessage('');
	};

	const current = getCurrent();
	const getViews = (): readonly MediaView[] => {
		if (!thread || !current) return [];
		return current.isUncertain
			? [current.view]
			: getCommonViews(hub, thread.id, current.media);
	};

	return {
		current,
		views: getViews(),
		isPreparing: () => preparationRef.current !== undefined,
		async paste() {
			if (!thread || preparationRef.current) return undefined;
			return prepare(async isWanted => {
				const {picture, files = [], text} = await readClipboard();
				if (!isWanted()) return undefined;
				const quality = getPhotoQuality(getCurrent()?.media ?? []);
				const sources = picture
					? [async () => preparePhotoApart(picture, quality)]
					: files.map(filePath => async () => readMedia(filePath, quality));
				if (sources.length > 0) {
					await attach(thread, sources, isWanted);
					return undefined;
				}

				if (!text) onMessage('Nothing to paste');
				return text;
			});
		},
		async drop(text) {
			if (!thread || preparationRef.current) {
				return (await findDroppedFiles(text)) !== undefined;
			}

			// A previous message can come back even while we check the paths
			const taken = await prepare(async isWanted => {
				const files = await findDroppedFiles(text);
				if (!files) return false;
				if (!isWanted()) return true;
				const quality = getPhotoQuality(getCurrent()?.media ?? []);
				await attach(
					thread,
					files.map(filePath => async () => readMedia(filePath, quality)),
					isWanted,
				);
				return true;
			});
			return taken ?? true;
		},
		changeQuality() {
			const latest = getFree();
			if (!thread || !latest?.media.some(item => item.kind === 'photo')) return;
			const next =
				getPhotoQuality(latest.media) === 'full' ? 'standard' : 'full';
			void prepare(async isWanted => {
				onMessage('Preparing photos...');
				const media: MediaToSend[] = [];
				for (const item of getMedia(latest)) {
					media.push(
						// eslint-disable-next-line no-await-in-loop -- one large image at a time
						item.kind === 'photo' ? await changePhotoQuality(item, next) : item,
					);
					if (!isWanted()) return;
				}

				change(thread.id, {media, view: latest.view});
				onMessage('');
			}, 'Quality unchanged');
		},
		changeView() {
			const latest = getFree();
			if (!thread || !latest) return;
			const options = getCommonViews(hub, thread.id, latest.media);
			const next = (options.indexOf(latest.view) + 1) % options.length;
			change(thread.id, {media: getMedia(latest), view: options[next]!});
		},
		removeLast() {
			const latest = getFree();
			if (!thread || !latest) return;
			const media = getMedia(latest).slice(0, -1);
			const {view} = latest;
			change(thread.id, media.length > 0 ? {media, view} : undefined);
		},
		remove() {
			cancel();
			if (thread) change(thread.id, undefined);
		},
	};
}
