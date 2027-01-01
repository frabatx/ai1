import type {Key} from 'ink';

/** A key and what it does now */
export type KeyHint = readonly [key: string, action: string];

type KeyHintsState = {
	readonly screen: 'threads' | 'chat' | 'search';
	/** Esc goes from the text to the messages, and from there to the list */
	readonly hasVimKeys: boolean;
	readonly isSettingsQuery: boolean;
	/** How many numbers open something, when they are for the services */
	readonly serviceTabs?: number;
	/** Whether Tab stays in the same service */
	readonly hasFolders: boolean;
	readonly isSelectedUnread: boolean;
	readonly isRequest: boolean;
	readonly isReplying: boolean;
	readonly menu?: 'mention' | 'emoji';
	/** What will leave with the text, such as `3 photos` */
	readonly attached?: string;
	/** Whether it can disappear after a while */
	readonly canChangeView: boolean;
	readonly isReacting: boolean;
	readonly isOpeningViewOnce: boolean;
	readonly isSelecting: boolean;
	readonly selectedLines?: number;
	readonly canOpenSelected: boolean;
	readonly canCopySelected: boolean;
	/** What Enter does to the selected voice message */
	readonly voiceAction?: 'play' | 'pause';
	readonly canDownloadSelected: boolean;
};

type KeyHints = {
	/** From the most to the least useful */
	readonly hints: readonly KeyHint[];
	/** How to go back */
	readonly back: KeyHint;
};

/** The keys that work in each part of the chat. */
export function getKeyHints(state: KeyHintsState): KeyHints {
	const {isRequest, isReplying, hasVimKeys} = state;
	if (state.screen === 'search') {
		return {
			hints: [
				['Enter', state.isSettingsQuery ? 'settings' : 'open'],
				['↑↓', 'choose'],
			],
			back: ['Esc', 'cancel'],
		};
	}

	if (state.screen === 'threads') {
		return {
			hints: [
				['Enter', 'open'],
				['h', 'help'],
				...(state.serviceTabs
					? [[`1-${state.serviceTabs}`, 'service'] as const]
					: []),
				...(state.hasFolders ? [['Tab', 'folder'] as const] : []),
				['/', 'chats'],
				['@', 'people'],
				['u', state.isSelectedUnread ? 'mark read' : 'mark unread'],
				['s', 'settings'],
				['r', 'refresh'],
			],
			back: ['q', 'quit'],
		};
	}

	if (state.isOpeningViewOnce) {
		// The question says how to answer
		return {hints: [], back: ['Esc', 'cancel']};
	}

	if (state.isReacting) {
		return {
			hints: [
				['Enter', 'send'],
				['←→', 'choose'],
			],
			back: ['Esc', 'cancel'],
		};
	}

	if (state.selectedLines) {
		return {
			hints: [
				['VISUAL', String(state.selectedLines)],
				['y', 'copy'],
				['j/k', 'extend'],
				['o', 'swap ends'],
				['g/G', 'first/last'],
			],
			back: ['Esc', 'cancel'],
		};
	}

	if (state.isSelecting) {
		const hints: KeyHint[] = [
			['j/k', 'move'],
			...(state.canCopySelected ? [['v', 'select'] as const] : []),
			[
				'Enter',
				state.voiceAction ?? (state.canOpenSelected ? 'open' : 'choose'),
			],
		];
		if (hasVimKeys) hints.push(['i', 'write']);
		if (!isRequest) {
			hints.push(['r', 'reply'], ['a', 'react'], [':', 'commands']);
		}

		hints.push(['h', 'help']);
		if (state.canDownloadSelected) hints.push(['d', 'download']);
		if (state.canCopySelected) hints.push(['y', 'copy']);
		return {hints, back: ['Esc', hasVimKeys ? 'inbox' : 'write']};
	}

	if (state.menu) {
		return {
			hints: [
				['↑↓', 'choose'],
				['Tab/Enter', state.menu],
			],
			back: ['Esc', 'cancel'],
		};
	}

	const toMessages: KeyHint = [hasVimKeys ? 'Esc' : 'Tab', 'messages'];
	if (isRequest) {
		return hasVimKeys
			? {hints: [[':accept', 'to reply']], back: toMessages}
			: {
					hints: [[':accept', 'to reply'], toMessages],
					back: ['Esc', 'back, unseen'],
				};
	}

	if (state.attached) {
		return {
			hints: [
				['Enter', `send ${state.attached}`],
				...(state.canChangeView ? [['Tab', 'how long it stays'] as const] : []),
				['^V', 'add'],
				['⌫', 'remove last'],
			],
			back: ['Esc', 'remove'],
		};
	}

	return {
		hints: [
			['Enter', isReplying ? 'send reply' : 'send'],
			...(hasVimKeys && !isReplying ? [] : [['Tab', 'messages'] as const]),
			[':', 'commands'],
			['^V', 'photo'],
			[':help', 'keys'],
			['@', 'mention'],
			[':sm', 'emoji'],
		],
		back: isReplying
			? ['Esc', 'no reply']
			: hasVimKeys
				? toMessages
				: ['Esc', 'inbox'],
	};
}

/** How far a key moves the selection in a list of `count` items, if it does. */
export function getSelectionStep(
	input: string,
	key: Partial<Pick<Key, 'upArrow' | 'downArrow' | 'home' | 'end'>>,
	count: number,
): number | undefined {
	if (key.upArrow) return -1;
	if (key.downArrow) return 1;
	if (key.home) return -count;
	if (key.end) return count;
	return new Map([
		['k', -1],
		['j', 1],
		['g', -count],
		['G', count],
	]).get(input);
}
