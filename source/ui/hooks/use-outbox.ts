import {Buffer} from 'node:buffer';
import {useEffect, useRef, useState} from 'react';
import {
	addOwnMessage,
	getOwnRef,
	makeOwnMessage,
	type OwnContent,
	type OwnMessage,
} from '../../chat/chat-updates.js';
import type {Hub} from '../../chat/hub.js';
import type {History} from '../../chat/history.js';
import type {Inbox} from '../../chat/inbox.js';
import {findMedia} from '../../chat/preprocess.js';
import {describeSendProblem, isUncertain} from '../../chat/send-problem.js';
import type {Message, Thread} from '../../chat/types.js';
import {
	describeMedia,
	mediaViewLabels,
	readMedia,
	type MediaToSend,
	type MediaView,
} from '../../media/to-send.js';
import {makeSendingId} from '../../media/photo.js';
import {expandEmojis} from '../../utils/emoji.js';
import {
	cannotDisappearMessage,
	getCommonViews,
	type Attachments,
} from './use-attachments.js';
import {keepPhoto} from './use-photo-file.js';

/** All that leaves with one Enter: photos and videos first, then the text */
export type Letter = {
	readonly thread: Thread;
	readonly text: string;
	readonly attachments?: Attachments;
	/** The message that the text answers */
	readonly replyTo?: Message;
	/**
	 * Whether the text is only words: what is left of one whose photos were sent
	 * can look like the path of another one
	 */
	readonly isPlain?: boolean;
	/** Set on one that comes back: tried again, the text is still the same one */
	readonly sendingId?: string;
};

type OutboxOptions = {
	readonly hub: Hub;
	readonly inbox: Inbox;
	readonly history: History;
	/** Those on screen */
	readonly messages: readonly Message[];
	/** Called after every change of the messages */
	readonly onChange: () => void;
	/** Called when something new is among the messages of a chat */
	readonly onShown: (threadId: string) => void;
	/** Called with what is left of a letter that could not be sent */
	readonly onReturned: (rest: Letter) => void;
	readonly onMessage: (text: string) => void;
	readonly onError: (text: string) => void;
};

/** Whether a photo is shown in another way than the one chosen. */
export const isSentOtherwise = (message: Message, view: MediaView): boolean =>
	view !== 'keep' &&
	(message.itemType === 'media' ||
		(message.itemType === 'view_once' && message.viewMode !== view));

/** As many groups as needed, none with more than `size`. */
const split = <T>(items: readonly T[], size: number): T[][] =>
	Array.from({length: Math.ceil(items.length / size)}, (_, index) =>
		items.slice(index * size, (index + 1) * size),
	);

/** What to tell of a letter that did not leave, or only in part. */
function describeFailure(
	media: readonly MediaToSend[],
	sentCount: number,
	title: string,
): string {
	if (media.length === 0) return `Not sent to ${title}`;
	const what = describeMedia(media);
	if (sentCount === 0) {
		return `${what[0]!.toUpperCase()}${what.slice(1)} not sent to ${title}`;
	}

	if (sentCount < media.length) {
		return `Only ${sentCount} of ${media.length} were sent to ${title}`;
	}

	return media.length === 1
		? `Only the ${what} was sent to ${title}`
		: `Only ${what} were sent to ${title}`;
}

/**
 * Sends what is written, while the user goes on writing: everything is in the
 * chat at once, and leaves in the same order. What fails goes back.
 */
export function useOutbox({
	hub,
	inbox,
	history,
	messages,
	onChange,
	onShown,
	onReturned,
	onMessage,
	onError,
}: OutboxOptions) {
	const countRef = useRef(0);
	/** What each chat is still sending */
	const queuesRef = useRef(new Map<string, Promise<void>>());
	const [sentViews, setSentViews] = useState<ReadonlyMap<string, MediaView>>(
		new Map(),
	);

	// One that should have disappeared but stays must not go unnoticed. What says
	// otherwise can come later: the first news of it may be only a part
	useEffect(() => {
		const wrong = messages.filter(message => {
			const view = message.delivery ? undefined : sentViews.get(message.id);
			return view !== undefined && isSentOtherwise(message, view);
		});
		if (wrong.length === 0) return;

		const {name} = hub.getService(wrong[0]!.threadId);
		onError(
			`Careful: ${name} did not make that photo disappear. To take it back: Tab, choose it, : and unsend`,
		);
		setSentViews(previous => {
			const others = new Map(previous);
			for (const {id} of wrong) others.delete(id);
			return others;
		});
	}, [messages, sentViews, onError, hub]);

	/** Shows at once what is sent from here, and later what became of it */
	const show = (own: Omit<OwnMessage, 'username'>, replacedId?: string) => {
		history.change(own.threadId, messages => {
			const username = hub.getUsername(own.threadId) ?? 'You';
			const message = makeOwnMessage({...own, username}, messages);
			if (own.delivery === 'sent') inbox.addOwn(message);
			return addOwnMessage(messages, message, replacedId);
		});
		onChange();
	};

	const deliver = async (
		letter: Letter,
		previous: Promise<void> | undefined,
	): Promise<void> => {
		const {thread, attachments, replyTo, sendingId = makeSendingId()} = letter;
		const {id: threadId, title} = thread;
		const view = attachments?.view ?? 'keep';
		const media = [...(attachments?.media ?? [])];
		let {text, isPlain = false} = letter;
		let sentCount = 0;
		/** The ids of what is on screen and still has to leave */
		const waiting: string[] = [];

		const showWaiting = (content: OwnContent) => {
			const id = `sending_${++countRef.current}`;
			waiting.push(id);
			show({id, threadId, content, replyTo, delivery: 'sending'});
		};

		try {
			if (!isPlain) {
				const {paths, rest} = await findMedia(text);
				const named: MediaToSend[] = [];
				for (const filePath of paths) {
					onMessage('Preparing...');
					// eslint-disable-next-line no-await-in-loop -- each takes a lot of memory
					named.push(await readMedia(filePath));
				}

				if (named.length > 0) {
					const all = [...media, ...named];
					if (!getCommonViews(hub, threadId, all).includes(view)) {
						throw new Error(cannotDisappearMessage);
					}

					onMessage('');
					media.push(...named);
					text = rest;
					isPlain = true;
				}
			}

			for (const item of media) {
				if (item.kind === 'photo' && view === 'keep') {
					const {data, preview} = item;
					keepPhoto(hub, getOwnRef(item, 'whole'), Buffer.from(data));
					keepPhoto(hub, getOwnRef(item, 'preview'), Buffer.from(preview));
				}

				showWaiting({media: item, view});
			}

			const words = expandEmojis(text);
			if (words) showWaiting({text: words});
			onShown(threadId);

			await previous;
			for (const group of split(media, hub.getMaxMediaTogether(threadId))) {
				// eslint-disable-next-line no-await-in-loop -- they arrive in this order
				const ids = await hub.sendMedia(threadId, group, view);
				sentCount += group.length;
				for (const [index, item] of group.entries()) {
					const id = ids[index]!;
					show(
						{id, threadId, content: {media: item, view}, delivery: 'sent'},
						waiting.shift(),
					);
					if (view === 'keep') continue;
					setSentViews(known => new Map(known).set(id, view));
				}
			}

			if (view !== 'keep') {
				const what = describeMedia(media);
				onMessage(
					`${what[0]!.toUpperCase()}${what.slice(1)} sent: ${mediaViewLabels[view].toLowerCase()}`,
				);
			}

			if (!words) return;
			const id = await hub.sendText(threadId, words, {sendingId, replyTo});
			show(
				{id, threadId, content: {text: words}, replyTo, delivery: 'sent'},
				waiting.shift(),
			);
		} catch (error) {
			history.change(threadId, messages =>
				messages.filter(({id}) => !waiting.includes(id)),
			);
			onChange();
			const left = media.slice(sentCount);
			onReturned({
				...letter,
				text,
				isPlain,
				sendingId,
				attachments:
					left.length > 0
						? {
								media: left,
								view,
								// A later refusal says nothing about the first time
								isUncertain:
									attachments?.isUncertain === true || isUncertain(error),
							}
						: undefined,
			});
			onError(
				describeSendProblem(describeFailure(media, sentCount, title), error),
			);
		}
	};

	/** Sends a letter after those of the same chat that are still leaving. */
	const send = async (letter: Letter): Promise<void> => {
		const {current: queues} = queuesRef;
		const {id} = letter.thread;
		const delivery = deliver(letter, queues.get(id));
		queues.set(id, delivery);
		await delivery;
		if (queues.get(id) === delivery) queues.delete(id);
	};

	return {
		send,
		/** Whether something would be lost by quitting now */
		isSending: () => queuesRef.current.size > 0,
	};
}
