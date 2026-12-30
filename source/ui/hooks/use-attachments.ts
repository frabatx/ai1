import {useEffect, useRef, useState} from 'react';
import type {Hub} from '../../chat/hub.js';
import type {Thread} from '../../chat/types.js';
import type {ClipboardContent} from '../../media/clipboard.js';
import {getRefusal} from '../../chat/chat-commands.js';
import {getErrorText, notLoadedMessage} from '../../utils/error-text.js';
import {findDroppedFiles} from '../../utils/path-utils.js';
import {preparePhotoApart} from '../../media/photo.js';
import {
	describeMedia,
	getShorterView,
	readMedia,
	type MediaToSend,
	type MediaView,
} from '../../media/to-send.js';

/** Photos and videos that wait next to a text */
export type Attachments = {
	/** In the order they will arrive */
	readonly media: readonly MediaToSend[];
	/** For how long the other person can see them, the same for all */
	readonly view: MediaView;
	/** Whether some were already sent without a clear answer */
	readonly isUncertain?: boolean;
};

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

type AttachmentsOptions = {
	readonly hub: Pick<Hub, 'getMediaViews'>;
	readonly thread: Thread | undefined;
	readonly readClipboard: () => Promise<ClipboardContent>;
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
	readonly removeLast: () => void;
	/** Takes them all away, also those still being prepared */
	readonly remove: () => void;
	/** Gives them to who sends them: they are no longer here */
	readonly take: () => Attachments | undefined;
	/**
	 * Puts back what could not be sent, before what was added since or, if they
	 * cannot be seen for as long, once that has gone
	 */
	readonly giveBack: (threadId: string, returned: Attachments) => void;
};

/** The photos and videos waiting to be sent, in each chat. */
export function useAttachments({
	hub,
	thread,
	readClipboard,
	onMessage,
	onError,
}: AttachmentsOptions): AttachmentsActions {
	const [byChat, setByChat] = useState<ReadonlyMap<string, Attachments>>(
		new Map(),
	);
	const byChatRef = useRef(byChat);
	/** What came back, and cannot go with what is there now: it goes after it */
	const othersRef = useRef(new Map<string, Attachments[]>());
	// What is being prepared: when it is no longer the same, it is not wanted
	const preparationRef = useRef<symbol | undefined>(undefined);

	const change = (threadId: string, attachments: Attachments | undefined) => {
		const updated = new Map(byChatRef.current);
		const latest = attachments ?? othersRef.current.get(threadId)?.shift();
		if (latest) updated.set(threadId, latest);
		else updated.delete(threadId);
		if (latest && !attachments) {
			onMessage(`Still to send: ${describeMedia(latest.media)}`);
		}

		// Several keys can come before the next render
		byChatRef.current = updated;
		setByChat(updated);
	};

	const getCurrent = () => thread && byChatRef.current.get(thread.id);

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
	): Promise<T | undefined> => {
		const preparation = Symbol('preparation');
		const isWanted = () => preparationRef.current === preparation;
		preparationRef.current = preparation;
		try {
			const result = await work(isWanted);
			return isWanted() ? result : undefined;
		} catch (error) {
			if (isWanted()) onError(`Not attached: ${getErrorText(error)}`);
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

		for (const [index, read] of sources.entries()) {
			const count =
				sources.length > 1 ? ` ${index + 1} of ${sources.length}` : '';
			onMessage(`Preparing${count}...`);
			// eslint-disable-next-line no-await-in-loop -- each takes a lot of memory
			const item = await read();
			if (!isWanted()) return;

			const {
				media = [],
				view = 'keep',
				...rest
			} = byChatRef.current.get(id) ?? {};
			const all = [...media, item];
			if (!getCommonViews(hub, id, all).includes(view)) {
				throw new Error(cannotDisappearMessage);
			}

			change(id, {...rest, media: all, view});
		}

		// The keys come back, in place of the message
		onMessage('');
	};

	const current = thread && byChat.get(thread.id);
	const views =
		thread && current ? getCommonViews(hub, thread.id, current.media) : [];
	return {
		current,
		views,
		isPreparing: () => preparationRef.current !== undefined,
		async paste() {
			if (!thread || preparationRef.current) return undefined;
			return prepare(async isWanted => {
				const {picture, files = [], text} = await readClipboard();
				if (!isWanted()) return undefined;
				const sources = picture
					? [async () => preparePhotoApart(picture)]
					: files.map(filePath => async () => readMedia(filePath));
				if (sources.length > 0) {
					await attach(thread, sources, isWanted);
					return undefined;
				}

				if (!text) onMessage('Nothing to paste');
				return text;
			});
		},
		async drop(text) {
			const files = await findDroppedFiles(text);
			if (!files) return false;
			if (!thread || preparationRef.current) return true;
			await prepare(async isWanted => {
				await attach(
					thread,
					files.map(filePath => async () => readMedia(filePath)),
					isWanted,
				);
			});
			return true;
		},
		changeView() {
			const latest = getCurrent();
			if (!thread || !latest) return;
			const options = getCommonViews(hub, thread.id, latest.media);
			const next = (options.indexOf(latest.view) + 1) % options.length;
			change(thread.id, {...latest, view: options[next]!});
		},
		removeLast() {
			const latest = getCurrent();
			if (!thread || !latest) return;
			const media = latest.media.slice(0, -1);
			change(thread.id, media.length > 0 ? {...latest, media} : undefined);
		},
		remove() {
			cancel();
			if (thread) change(thread.id, undefined);
		},
		take() {
			const latest = getCurrent();
			if (thread && latest) change(thread.id, undefined);
			return latest;
		},
		giveBack(threadId, returned) {
			const added = byChatRef.current.get(threadId);
			if (!added) {
				change(threadId, returned);
				return;
			}

			const media = [...returned.media, ...added.media];
			const view = getShorterView(returned.view, added.view);
			if (getCommonViews(hub, threadId, media).includes(view)) {
				const isUncertain = returned.isUncertain === true || added.isUncertain;
				change(threadId, {media, view, isUncertain});
				return;
			}

			const others = othersRef.current.get(threadId) ?? [];
			othersRef.current.set(threadId, [...others, returned]);
		},
	};
}
