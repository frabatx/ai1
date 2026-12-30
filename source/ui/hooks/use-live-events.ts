import {useEffect, useRef} from 'react';
import {
	addReaction,
	receiveMessage,
	replaceMessage,
} from '../../chat/chat-updates.js';
import type {Connector, ConnectorEvents} from '../../chat/connector.js';
import type {History} from '../../chat/history.js';
import type {Inbox} from '../../chat/inbox.js';
import type {Message} from '../../chat/types.js';

// A chat that is not in the list makes it load again at most this often
const UNLISTED_INTERVAL_MS = 5 * 60_000;

type LiveEventsOptions = {
	readonly connector: Pick<Connector, 'on' | 'off'>;
	readonly inbox: Inbox;
	readonly history: History;
	/** Called after every change of the inbox and of the messages */
	readonly onChange: () => void;
	/** Called with what the user should know */
	readonly onNews: (message: Message) => void;
	/** Called when the list lacks a chat: it is new, or further down */
	readonly onUnlisted: () => void;
};

/** Puts what arrives live where it goes, whichever chat is open. */
export function useLiveEvents(options: LiveEventsOptions): void {
	const {connector, inbox, history} = options;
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
					optionsRef.current.onUnlisted();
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

		connector.on('message', handlers.message);
		connector.on('activity', handlers.activity);
		connector.on('seen', handlers.seen);
		connector.on('reaction', handlers.reaction);
		connector.on('change', handlers.change);
		connector.on('removal', handlers.removal);
		connector.on('thread', handlers.thread);
		connector.on('incomplete', handlers.incomplete);

		return () => {
			connector.off('message', handlers.message);
			connector.off('activity', handlers.activity);
			connector.off('seen', handlers.seen);
			connector.off('reaction', handlers.reaction);
			connector.off('change', handlers.change);
			connector.off('removal', handlers.removal);
			connector.off('thread', handlers.thread);
			connector.off('incomplete', handlers.incomplete);
		};
	}, [connector, inbox, history]);
}
