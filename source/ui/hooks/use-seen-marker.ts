import {useEffect, useRef, useState} from 'react';
import type {Hub} from '../../chat/hub.js';
import type {Message} from '../../chat/types.js';
import {isConnectionProblem} from '../../utils/error-text.js';
import type {ReadState} from '../../chat/read-state.js';
import {useRetry} from './use-retry.js';

// Passing by a chat, or by the window, is not reading
const READING_DELAY_MS = 500;

type SeenMarkerOptions = {
	readonly hub: Pick<Hub, 'runInBackground'>;
	readonly threadId: string | undefined;
	readonly messages: Message[];
	readonly readState: ReadState;
	/** Whether the latest message of the chat is in front of the user */
	readonly isReading: boolean;
	/** The state of the live connection: a change may mean that it is back */
	readonly connection: string;
	/** Called once the sender was told */
	readonly onSeen: () => void;
};

/** Tells the sender that a chat was read, only once it really is. */
export function useSeenMarker({
	hub,
	threadId,
	messages,
	readState,
	isReading,
	connection,
	onSeen,
}: SeenMarkerOptions): () => void {
	// The live connection is only used for messages that arrived through it
	const markedThreadRef = useRef<string | undefined>(undefined);
	const [failedId, setFailedId] = useState<string | undefined>(undefined);
	const [sentCount, setSentCount] = useState(0);
	const receipt =
		isReading && threadId
			? readState.getReceipt(threadId, messages)
			: undefined;

	const mark = async () => {
		if (!threadId || !receipt) return;
		// Something may have turned out to be missing since the last render
		const latest = readState.getReceipt(threadId, messages);
		if (!latest) return;

		const isLive = markedThreadRef.current === threadId;
		await readState.mark(threadId, latest, isLive);
		markedThreadRef.current = threadId;
		// Something older can have come late: then the same item is marked again
		setSentCount(count => count + 1);
		onSeen();
	};

	const markRef = useRef(mark);
	markRef.current = mark;
	const itemId = receipt?.item.id;

	useEffect(() => {
		markedThreadRef.current = undefined;
	}, [threadId]);

	useEffect(() => {
		if (!threadId || !itemId) return;

		let isCurrent = true;
		const timer = setTimeout(async () => {
			try {
				await markRef.current();
			} catch (error) {
				// Logged by the connector. The chat stays unread: the next message, or
				// coming back to it, tries again
				if (isCurrent && isConnectionProblem(error)) setFailedId(itemId);
			}
		}, READING_DELAY_MS);

		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	}, [threadId, itemId, sentCount]);

	useRetry(
		itemId !== undefined && failedId === itemId,
		async () => hub.runInBackground(async () => markRef.current()),
		{
			startAgain: connection,
			scope: itemId,
			onGiveUp() {
				setFailedId(undefined);
			},
		},
	);

	// The outbox keeps the render from when Enter was pressed. Even if Escape
	// cancelled the timer, a confirmed reply can finish that exact read.
	return () => {
		if (!threadId || !receipt) return;
		const latest = readState.getReceipt(threadId, messages);
		if (
			latest?.item.id !== receipt.item.id ||
			latest.markedAt !== receipt.markedAt
		)
			return;
		void readState.mark(threadId, receipt).then(onSeen, () => {
			// Leave the star in place. The normal timer can still retry.
		});
	};
}
