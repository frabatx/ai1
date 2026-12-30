import {useEffect, useRef} from 'react';
import {
	addReaction,
	receiveMessage,
	replaceMessage,
} from '../../chat/chat-updates.js';
import type {ConnectorEvents} from '../../chat/connector.js';
import type {Hub} from '../../chat/hub.js';
import type {History} from '../../chat/history.js';
import type {Inbox} from '../../chat/inbox.js';
import type {Message} from '../../chat/types.js';

// A chat that is not in the list makes it load again at most this often
const UNLISTED_INTERVAL_MS = 5 * 60_000;

type LiveEventsOptions = {
	readonly hub: Pick<Hub, 'on' | 'off'>;
	readonly inbox: Inbox;
	readonly history: History;
	/** Called after every change of the inbox and of the messages */
	readonly onChange: () => void;
	/** Called with what the user should know */
	readonly onNews: (message: Message) => void;
	/** Called when the list lacks a chat: it is new, or further down */
	readonly onUnlisted: (threadId: string) => void;
};

/** Puts what arrives live where it goes, whichever chat is open. */
export function useLiveEvents(options: LiveEventsOptions): void {
	const {hub, inbox, history} = options;
	const optionsRef = useRef(options);
	optionsRef.current = options;
	const askedAtRef = useRef(new Map<string, number>());

	useEffect(() => {
		type Handlers = {
			[Name in keyof ConnectorEvents]?: (
				...values: ConnectorEvents[Name]
			) => void;
		};
		const change = () => {
			optionsRef.current.onChange();
		};

		const handlers = {
			message(message) {
				const {threadId} = message;
				const isNews = inbox.receive(message);
				history.change(threadId, messages => receiveMessage(messages, message));
				change();

				const askedAt = askedAtRef.current.get(threadId) ?? 0;
				if (
					!inbox.isListed(threadId) &&
					Date.now() - askedAt > UNLISTED_INTERVAL_MS
				) {
					askedAtRef.current.set(threadId, Date.now());
					optionsRef.current.onUnlisted(threadId);
				}

				if (isNews) optionsRef.current.onNews(message);
			},
			// A like: the chat is to read, but nobody wrote
			activity(activity) {
				inbox.receive(activity);
				change();
			},
			seen({threadId, messageId}) {
				const {lastMessage} = inbox.getThread(threadId) ?? {};
				const seen =
					history.getMessage(threadId, messageId) ??
					(lastMessage?.id === messageId ? lastMessage : undefined);
				// Of something never shown here there is nothing to say
				if (!seen) return;
				inbox.setSeenByOthers(threadId, seen.timestamp);
				change();
			},
			reaction(event) {
				history.change(event.threadId, messages =>
					addReaction(messages, event),
				);
				change();
			},
			change(message) {
				inbox.changeMessage(message);
				history.change(message.threadId, messages =>
					replaceMessage(messages, message),
				);
				change();
			},
			removal({threadId, messageIds}) {
				inbox.removeMessages(threadId, messageIds);
				history.change(threadId, messages =>
					messages.filter(({id}) => !messageIds.includes(id)),
				);
				change();
			},
			thread(thread) {
				inbox.changeThread(thread);
				change();
			},
			incomplete(threadId) {
				history.expire(threadId);
			},
		} satisfies Handlers;

		hub.on('message', handlers.message);
		hub.on('activity', handlers.activity);
		hub.on('seen', handlers.seen);
		hub.on('reaction', handlers.reaction);
		hub.on('change', handlers.change);
		hub.on('removal', handlers.removal);
		hub.on('thread', handlers.thread);
		hub.on('incomplete', handlers.incomplete);

		return () => {
			hub.off('message', handlers.message);
			hub.off('activity', handlers.activity);
			hub.off('seen', handlers.seen);
			hub.off('reaction', handlers.reaction);
			hub.off('change', handlers.change);
			hub.off('removal', handlers.removal);
			hub.off('thread', handlers.thread);
			hub.off('incomplete', handlers.incomplete);
		};
	}, [hub, inbox, history]);
}
