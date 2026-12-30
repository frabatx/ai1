import {useEffect, useRef, useState} from 'react';
import type {Connector} from '../../chat/connector.js';
import type {Message, Thread} from '../../chat/types.js';
import type {ClipboardContent} from '../../media/clipboard.js';
import {getRefusal} from '../../chat/chat-commands.js';
import {getErrorText, notLoadedMessage} from '../../utils/error-text.js';
import {describeSendProblem, isUncertain} from '../../chat/send-problem.js';
import {preparePhoto, type Photo} from '../../media/photo.js';
import {mediaViewLabels, type MediaView} from '../../media/to-send.js';

export type PhotoDraft = {
	readonly photo: Photo;
	readonly view: MediaView;
	readonly isSending: boolean;
	/** Whether it was sent already without a clear answer */
	readonly isUncertain?: boolean;
};

type PhotoDraftOptions = {
	readonly connector: Pick<Connector, 'getMediaViews' | 'getService'>;
	readonly thread: Thread | undefined;
	readonly messages: Message[];
	/** Whether the chat is loaded, and something can be sent */
	readonly isReady: boolean;
	readonly readClipboard: () => Promise<ClipboardContent>;
	/** @returns the id of the message */
	readonly send: (
		threadId: string,
		photo: Photo,
		view: MediaView,
	) => Promise<string | undefined>;
	readonly onMessage: (text: string) => void;
	readonly onError: (text: string) => void;
};

export type PhotoDraftActions = {
	/** The photo of the open chat, also while it is on its way */
	readonly draft: PhotoDraft | undefined;
	/** The same, also before the screen shows it */
	readonly getDraft: () => PhotoDraft | undefined;
	/** Whether it can still be changed */
	readonly isAttached: boolean;
	/** Whether something is about to appear */
	readonly isPasting: () => boolean;
	/** Attaches the photo in the clipboard, or returns the text that is there */
	readonly paste: () => Promise<string | undefined>;
	readonly changeView: () => void;
	/** Takes away the photo, also one still being prepared */
	readonly remove: () => void;
	/**
	 * Sends the photo, unless it is no longer the one it was asked for.
	 *
	 * @returns whether it was sent; if not, it stays attached
	 */
	readonly sendDraft: (draft: PhotoDraft) => Promise<boolean>;
};

/** Whether a photo is shown in another way than the one chosen. */
export const isSentOtherwise = (message: Message, view: MediaView): boolean =>
	view !== 'keep' &&
	(message.itemType === 'media' ||
		(message.itemType === 'view_once' && message.viewMode !== view));

/** A photo from the clipboard, waiting in a chat to be sent. */
export function usePhotoDraft({
	connector,
	thread,
	messages,
	isReady,
	readClipboard,
	send,
	onMessage,
	onError,
}: PhotoDraftOptions): PhotoDraftActions {
	// By chat: one can leave while its photo is on the way
	const [drafts, setDrafts] = useState<ReadonlyMap<string, PhotoDraft>>(
		new Map(),
	);
	const draftsRef = useRef(drafts);
	// Who asked for a photo to disappear wants the same for the next one, until
	// it is sent or taken away
	const viewsRef = useRef(new Map<string, MediaView>());
	// The paste under way: when it is no longer the same, its photo is not wanted
	const pasteRef = useRef<symbol | undefined>(undefined);
	const [sentViews, setSentViews] = useState<ReadonlyMap<string, MediaView>>(
		new Map(),
	);

	const change = (threadId: string, draft: PhotoDraft | undefined) => {
		const updated = new Map(draftsRef.current);
		if (draft) updated.set(threadId, draft);
		else updated.delete(threadId);
		// Several keys can come before the next render
		draftsRef.current = updated;
		setDrafts(updated);
	};

	const getDraft = () => thread && draftsRef.current.get(thread.id);

	const cancelPaste = () => {
		if (!pasteRef.current) return;
		pasteRef.current = undefined;
		onMessage('');
	};

	// A photo must not appear in a chat after it was left
	const cancelPasteRef = useRef(cancelPaste);
	cancelPasteRef.current = cancelPaste;
	useEffect(
		() => () => {
			cancelPasteRef.current();
		},
		[thread?.id],
	);

	// One that should have disappeared but stays must not go unnoticed. What says
	// otherwise can come later: the first news of it may be only a part
	useEffect(() => {
		const wrong = messages.filter(message => {
			const view = message.delivery ? undefined : sentViews.get(message.id);
			return view !== undefined && isSentOtherwise(message, view);
		});
		if (wrong.length === 0) return;

		const {name} = connector.getService(wrong[0]!.threadId);
		onError(
			`Careful: ${name} did not make that photo disappear. To take it back: Tab, choose it, : and unsend`,
		);
		setSentViews(previous => {
			const others = new Map(previous);
			for (const {id} of wrong) others.delete(id);
			return others;
		});
	}, [messages, sentViews, onError, connector]);

	const getProblem = (target: Thread) => {
		const {id, personId} = target;
		const refusal = getRefusal(target);
		if (refusal) return refusal;
		// The id of a new chat changes once it is loaded
		if (personId !== undefined) return notLoadedMessage;
		return draftsRef.current.get(id)?.isSending
			? 'Wait: the photo is still on its way'
			: undefined;
	};

	const attach = async (
		target: Thread,
		picture: Uint8Array,
		isWanted: () => boolean,
	) => {
		const threadId = target.id;
		if (getProblem(target)) throw new Error(getProblem(target));

		// The old one must not leave in place of the new one
		change(threadId, undefined);
		onMessage('Preparing the photo...');
		const photo = await preparePhoto(picture);
		if (!isWanted()) return;
		if (getProblem(target)) throw new Error(getProblem(target));
		const view = viewsRef.current.get(threadId) ?? 'keep';
		change(threadId, {photo, view, isSending: false});
		// The keys come back, in place of the message
		onMessage('');
	};

	const current = thread && drafts.get(thread.id);
	return {
		draft: current,
		getDraft,
		isAttached: current !== undefined && !current.isSending,
		isPasting: () => pasteRef.current !== undefined,
		async paste() {
			if (!thread || pasteRef.current) return undefined;

			const paste = Symbol('paste');
			const isWanted = () => pasteRef.current === paste;
			pasteRef.current = paste;
			try {
				const {picture, text} = await readClipboard();
				if (!isWanted()) return undefined;
				if (picture) await attach(thread, picture, isWanted);
				else if (!text) onMessage('Nothing to paste');
				return picture ? undefined : text;
			} catch (error) {
				if (!isWanted()) return undefined;
				// The old one must not leave in place of the one that is missing
				if (!getDraft()?.isSending) change(thread.id, undefined);
				onError(`Not pasted: ${getErrorText(error)}`);
				return undefined;
			} finally {
				if (isWanted()) pasteRef.current = undefined;
			}
		},
		changeView() {
			const draft = getDraft();
			if (!thread || !draft || draft.isSending) return;
			const views = connector.getMediaViews(thread.id, 'photo');
			const view = views[(views.indexOf(draft.view) + 1) % views.length]!;
			viewsRef.current.set(thread.id, view);
			change(thread.id, {...draft, view});
		},
		remove() {
			cancelPaste();
			// One already on its way cannot be taken back
			if (!thread || getDraft()?.isSending) return;
			viewsRef.current.delete(thread.id);
			change(thread.id, undefined);
		},
		async sendDraft(draft) {
			if (!thread) return false;
			const reason =
				getProblem(thread) ??
				(isReady ? undefined : notLoadedMessage) ??
				(getDraft() === draft ? undefined : 'Not sent: the photo has changed');
			if (reason) {
				onError(reason);
				return false;
			}

			const {photo, view} = draft;
			change(thread.id, {...draft, isSending: true});
			try {
				const id = await send(thread.id, photo, view);
				if (id) setSentViews(previous => new Map(previous).set(id, view));
				viewsRef.current.delete(thread.id);
				change(thread.id, undefined);
				onMessage(`Photo sent: ${mediaViewLabels[view].toLowerCase()}`);
				return true;
			} catch (error) {
				change(thread.id, {
					...draft,
					// A later refusal says nothing about the first time
					isUncertain: draft.isUncertain === true || isUncertain(error),
				});
				onError(
					describeSendProblem(`Photo not sent to ${thread.title}`, error),
				);
				return false;
			}
		},
	};
}
