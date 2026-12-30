import {useCallback, useEffect, useRef, useState} from 'react';
import type {InstagramClient} from '../../client.js';
import type {
	Message,
	Post,
	ViewOnceMessage,
	VoiceMessage,
} from '../../types/instagram.js';
import {acceptFirstMessage} from '../../utils/chat-commands.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {getErrorText} from '../../utils/error-text.js';
import {alreadyOpenedMessage} from '../../utils/view-once.js';
import {
	canStillOpen,
	isViewable,
	resolveViewable,
	type ViewerItem,
} from '../../utils/viewable.js';

type MediaOpenerOptions = {
	readonly client: Pick<
		InstagramClient,
		'getPost' | 'getMessage' | 'markViewOnceAsOpened'
	>;
	/** Opening view-once media would tell who sent the request */
	readonly isRequest: boolean;
	/** Changes when the chat is left */
	readonly getVisit: () => number;
	/** Voice messages play without covering the chat */
	readonly onVoice: (message: VoiceMessage) => void;
	/** Called with a message that is no longer as it was */
	readonly onUpdated: (message: Message) => void;
	readonly onError: (message: string) => void;
};

type Shown = {readonly item: ViewerItem} | {readonly post: Post};

export type MediaOpener = {
	/** What covers the chat now */
	readonly shown: Shown | undefined;
	/** View-once media waiting for a yes */
	readonly viewOnce:
		| {readonly message: ViewOnceMessage; readonly isOpening: boolean}
		| undefined;
	/** Returns why it cannot be opened */
	readonly open: (message: Message) => Promise<string | undefined>;
	readonly openOrExplain: (message: Message) => Promise<void>;
	readonly confirmViewOnce: (canShowVideos: boolean) => Promise<void>;
	readonly cancelViewOnce: () => void;
	readonly close: () => void;
};

/** Opens the photo, video, post or voice message carried by a message. */
export function useMediaOpener({
	client,
	isRequest,
	getVisit,
	onVoice,
	onUpdated,
	onError,
}: MediaOpenerOptions): MediaOpener {
	const [shown, setShown] = useState<Shown | undefined>(undefined);
	const [viewOnce, setViewOnce] = useState<MediaOpener['viewOnce']>(undefined);
	const isBusyRef = useRef(false);
	const preparationRef = useRef<AbortController | undefined>(undefined);
	const stopPreparing = useCallback(() => {
		preparationRef.current?.abort();
	}, []);
	// The sender must not be told when there is nobody to show it to
	useEffect(() => stopPreparing, [stopPreparing]);

	const show = async (
		message: Message,
		canShowVideos = false,
	): Promise<string | undefined> => {
		if (isBusyRef.current) return 'Still opening the previous one...';

		isBusyRef.current = true;
		const visit = getVisit();
		const preparation = new AbortController();
		preparationRef.current = preparation;
		const {signal} = preparation;
		try {
			const result = await resolveViewable(message, client, {
				signal,
				canShowVideos,
			});
			if ('updated' in result && result.updated) onUpdated(result.updated);
			if ('error' in result) return signal.aborted ? undefined : result.error;

			// The sender was told: leaving the chat must not waste the only chance
			const isOnlyChance = message.itemType === 'view_once';
			if (getVisit() !== visit && !isOnlyChance) return undefined;

			setShown('post' in result ? {post: result.post} : {item: result.item});
			return undefined;
		} catch (error) {
			return signal.aborted ? undefined : getErrorText(error);
		} finally {
			isBusyRef.current = false;
		}
	};

	const open = async (message: Message): Promise<string | undefined> => {
		if (message.itemType === 'voice') {
			onVoice(message);
			return undefined;
		}

		if (message.itemType !== 'view_once') return show(message);
		if (isRequest) return acceptFirstMessage;
		if (!isViewable(message, getChatSettings())) {
			return canStillOpen(message)
				? 'Turned off in the settings.'
				: alreadyOpenedMessage;
		}

		setViewOnce({message, isOpening: false});
		return undefined;
	};

	const cancelViewOnce = useCallback(() => {
		stopPreparing();
		setViewOnce(undefined);
	}, [stopPreparing]);
	const close = useCallback(() => {
		setShown(undefined);
	}, []);

	return {
		shown,
		viewOnce,
		open,
		async openOrExplain(message) {
			const problem = await open(message);
			if (problem) onError(problem);
		},
		async confirmViewOnce(canShowVideos) {
			if (!viewOnce) return;
			const opening = {...viewOnce, isOpening: true};
			setViewOnce(opening);
			const problem = await show(viewOnce.message, canShowVideos);
			// Another one may have been asked for since
			setViewOnce(current => (current === opening ? undefined : current));
			if (problem) onError(problem);
		},
		cancelViewOnce,
		close,
	};
}
