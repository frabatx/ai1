import {useEffect, useRef, useState} from 'react';
import type {ConnectionStatus, TypingEvent} from '../../chat/connector.js';
import type {Hub} from '../../chat/hub.js';
import type {Message, Thread} from '../../chat/types.js';
import {TypingSession} from '../../chat/typing.js';
import type {Connection} from './use-connections.js';

// A stop can go missing, especially when the other device falls asleep.
const TYPING_MS = 6000;
const MAX_TYPING = 100;
type Active = TypingEvent & {readonly until: number};

function without(list: Active[], matches: (event: Active) => boolean) {
	return list.some(event => matches(event))
		? list.filter(event => !matches(event))
		: list;
}

/** These hints never go through the inbox, history, notifications or drafts. */
export function useTyping(hub: Hub) {
	const [active, setActive] = useState<Active[]>([]);
	useEffect(() => {
		const typing = (event: TypingEvent) => {
			const {threadId, userId, isTyping} = event;
			const until = Date.now() + TYPING_MS;
			setActive(previous => {
				const rest = without(
					previous,
					entry => entry.threadId === threadId && entry.userId === userId,
				);
				return isTyping
					? [...rest, {...event, until}].slice(-MAX_TYPING)
					: rest;
			});
		};

		const message = ({threadId, userId, isOutgoing}: Message) => {
			if (!isOutgoing) typing({threadId, userId, isTyping: false});
		};

		const status = (service: string, state: ConnectionStatus) => {
			if (state !== 'connected') {
				setActive(previous =>
					without(
						previous,
						entry => hub.getService(entry.threadId).id === service,
					),
				);
			}
		};

		hub.on('typing', typing);
		hub.on('message', message);
		hub.on('status', status);
		return () => {
			hub.off('typing', typing);
			hub.off('message', message);
			hub.off('status', status);
		};
	}, [hub]);

	useEffect(() => {
		if (active.length === 0) return;
		const next = Math.min(...active.map(entry => entry.until));
		const timer = setTimeout(
			() => {
				const now = Date.now();
				setActive(previous => previous.filter(entry => entry.until > now));
			},
			Math.max(1, next - Date.now()),
		);
		return () => {
			clearTimeout(timer);
		};
	}, [active]);

	return (thread: Thread) => {
		const people = active.filter(entry => entry.threadId === thread.id);
		const [first] = people;
		if (!first) return undefined;
		if (people.length > 1) return `${people.length} people are typing...`;
		if (!thread.isGroup && thread.users.length < 2) return 'typing...';
		const person = thread.users.find(user => user.id === first.userId);
		const name =
			[person?.fullName, person?.username, first.username].find(value =>
				value?.trim(),
			) ?? 'Someone';
		return `${name.replaceAll(/\s+/g, ' ')} is typing...`;
	};
}

/** Listen only in a chat the user opened, including when it came from cache. */
export function useComposerTyping(
	hub: Hub,
	threadId: string | undefined,
	connection: Connection | undefined,
	canWrite: boolean,
) {
	const session = useRef<TypingSession | undefined>(undefined);
	const [sharing, setSharing] = useState(false);
	const connected = connection?.status === 'connected';
	useEffect(() => {
		if (!threadId || !connected) return;
		const update = hub.getTypingHandler(threadId);
		if (!update) return;

		// Subscribing does not announce that the user is typing or online.
		void update('subscribe').catch(() => undefined);
		const service = hub.getService(threadId);
		const current = new TypingSession(
			async action =>
				hub.getStatus(service.id) === 'connected' && update(action),
			setSharing,
		);
		session.current = current;
		return () => {
			session.current = undefined;
			current.stop();
		};
	}, [hub, threadId, connected, connection?.reconnections]);

	useEffect(() => {
		if (!canWrite) session.current?.stop();
	}, [canWrite]);

	return {
		sharing: canWrite && connected && sharing,
		edit(value: string) {
			if (canWrite) session.current?.edit(value);
		},
		stop() {
			session.current?.stop();
		},
	};
}
