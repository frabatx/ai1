import {Buffer} from 'node:buffer';
import {useEffect, useRef, useState} from 'react';
import {
	addOwnMessage,
	getOwnRef,
	makeOwnMessage,
	type OwnContent,
	type OwnMessage,
} from '../../chat/chat-updates.js';
import type {Attachments, Draft} from '../../chat/drafts.js';
import type {Hub} from '../../chat/hub.js';
import type {History} from '../../chat/history.js';
import type {Inbox} from '../../chat/inbox.js';
import {findMedia} from '../../chat/preprocess.js';
import {describeSendProblem, isUncertain} from '../../chat/send-problem.js';
import type {Message, Thread} from '../../chat/types.js';
import {
	describeMedia,
	getPhotoQuality,
	mediaViewLabels,
	readMedia,
	renewMedia,
	type MediaToSend,
	type MediaView,
} from '../../media/to-send.js';
import {makeSendingId} from '../../media/photo.js';
import {expandText} from '../../chat/mentions.js';
import {remember} from '../../utils/remember.js';
import {
	alreadySentMessage,
	cannotDisappearMessage,
	getCommonViews,
} from './use-attachments.js';
import {keepPhoto} from './use-photo-file.js';

/** The latest that should disappear, to check that they do */
const MAX_CHECKED = 200;

/** Something to send: photos and videos first, then the text */
export type Letter = Draft & {
	readonly thread: Thread;
	/**
	 * Gets others, that stay in the chat. If it fails there is nothing to send,
	 * and whoever sends the letter is told
	 */
	readonly readMore?: () => Promise<readonly MediaToSend[]>;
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
	/** From the render when the user sent it, even after leaving the chat */
	readonly onConfirmed: (threadId: string) => void;
	/** Called with what is left of a letter that could not be sent */
	readonly onReturned: (threadId: string, rest: Draft) => void;
	readonly onMessage: (text: string) => void;
	readonly onError: (text: string) => void;
};

/** Whether a photo is shown in another way than the one chosen. */
export const isSentOtherwise = (message: Message, view: MediaView): boolean =>
	view !== 'keep' &&
	(message.itemType === 'media' ||
		(message.itemType === 'view_once' && message.viewMode !== view));

/** As many groups as needed, none with more than `size`. */
const split = (
	items: readonly MediaToSend[],
	size: number,
	view: MediaView,
): MediaToSend[][] => {
	// Photo files and inline media cannot share an album. Preserve order.
	const asFile = (item: MediaToSend) =>
		view === 'keep' && item.kind === 'photo' && item.quality === 'full';
	const groups: MediaToSend[][] = [];
	for (const item of items) {
		const last = groups.at(-1);
		if (!last || last.length >= size || asFile(last[0]!) !== asFile(item))
			groups.push([item]);
		else last.push(item);
	}

	return groups;
};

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
	onConfirmed,
	onReturned,
	onMessage,
	onError,
}: OutboxOptions) {
	const countRef = useRef(0);
	/** What each chat is still sending */
	const queuesRef = useRef(new Map<string, Promise<unknown>>());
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
		if (own.delivery === 'sent') onConfirmed(own.threadId);
	};

	const deliver = async (
		letter: Letter,
		previous: Promise<unknown> | undefined,
	): Promise<void> => {
		const {thread, attachments, sendingId = makeSendingId()} = letter;
		const {id: threadId, title} = thread;
		const view = attachments?.view ?? 'keep';
		let media = [...(attachments?.media ?? [])];
		let {text, mentions, isPlain = false} = letter;
		if (letter.readMore) {
			onMessage('Preparing...');
			media.push(...(await letter.readMore()));
			onMessage('');
		}

		let sentCount = 0;
		let isTried = attachments?.isTried === true;
		/** The ids of what is on screen and still has to leave */
		const waiting: string[] = [];

		const showWaiting = (content: OwnContent) => {
			const id = `sending_${++countRef.current}`;
			waiting.push(id);
			const replyTo = 'text' in content ? letter.replyTo : undefined;
			show({id, threadId, content, replyTo, delivery: 'sending'});
		};

		try {
			const named: MediaToSend[] = [];
			let remaining = text;
			let remainingMentions = mentions;
			if (!isPlain) {
				const {paths, rest, mentions: moved} = await findMedia(text, mentions);
				for (const filePath of paths) {
					onMessage('Preparing...');
					// eslint-disable-next-line no-await-in-loop -- each takes a lot of memory
					named.push(await readMedia(filePath, getPhotoQuality(media)));
				}

				if (named.length > 0) {
					onMessage('');
					remaining = rest;
					remainingMentions = moved;
					if (attachments?.isUncertain) throw new Error(alreadySentMessage);
				}
			}

			// Whatever the screen says: what stays cannot be taken for what does not
			const all = [...media, ...named];
			if (
				all.length > 0 &&
				!getCommonViews(hub, threadId, all).includes(view)
			) {
				throw new Error(cannotDisappearMessage);
			}

			if (named.length > 0) {
				media = [...(isTried ? renewMedia(media) : media), ...named];
				isTried = false;
				text = remaining;
				mentions = remainingMentions;
			}

			// Tried again it is the same, also if a file with that name is there then
			isPlain = true;

			for (const item of media) {
				if (item.kind === 'photo' && view === 'keep') {
					const {data, preview} = item;
					keepPhoto(hub, getOwnRef(item, 'whole'), Buffer.from(data));
					keepPhoto(hub, getOwnRef(item, 'preview'), Buffer.from(preview));
				}

				showWaiting({media: item, view});
			}

			const {text: words, mentions: tags} = expandText(text, mentions);
			if (words) showWaiting({text: words});
			onShown(threadId);

			await previous;
			for (const group of split(
				media,
				hub.getMaxMediaTogether(threadId),
				view,
			)) {
				isTried = true;
				// eslint-disable-next-line no-await-in-loop -- they arrive in this order
				const ids = await hub.sendMedia(threadId, group, view);
				sentCount += group.length;
				isTried = false;
				for (const [index, item] of group.entries()) {
					const id = ids[index]!;
					show(
						{id, threadId, content: {media: item, view}, delivery: 'sent'},
						waiting.shift(),
					);
					if (view === 'keep') continue;
					setSentViews(known => {
						const views = new Map(known);
						remember(views, id, view, MAX_CHECKED);
						return views;
					});
				}
			}

			if (view !== 'keep') {
				const what = describeMedia(media);
				onMessage(
					`${what[0]!.toUpperCase()}${what.slice(1)} sent: ${mediaViewLabels[view].toLowerCase()}`,
				);
			}

			if (!words) return;
			const {replyTo} = letter;
			const id = await hub.sendText(threadId, words, {
				sendingId,
				replyTo,
				mentions: tags,
			});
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
			const returned: Attachments = {
				media: left,
				view,
				isTried,
				// A later refusal says nothing about the first time
				isUncertain:
					isUncertain(error) ||
					(attachments?.isUncertain === true && sentCount === 0),
			};
			const isTextUncertain =
				letter.isTextUncertain === true ||
				(left.length === 0 && isUncertain(error));
			onReturned(threadId, {
				// Written again, it must not be taken for a command
				text: text.startsWith(':') ? `:${text}` : text,
				mentions: text.startsWith(':')
					? mentions?.map(tag => ({...tag, offset: tag.offset + 1}))
					: mentions,
				replyTo: text ? letter.replyTo : undefined,
				isPlain,
				isTextUncertain,
				sendingId,
				attachments: left.length > 0 ? returned : undefined,
			});
			const problem =
				isTextUncertain || returned.isUncertain
					? `Retry failed in ${title}`
					: describeFailure(media, sentCount, title);
			onError(describeSendProblem(problem, error));
		}
	};

	const forgetAfter = async (threadId: string, turn: Promise<unknown>) => {
		await turn;
		const {current: queues} = queuesRef;
		if (queues.get(threadId) === turn) queues.delete(threadId);
	};

	/** Sends a letter after those of the same chat that are still leaving. */
	const send = async (letter: Letter): Promise<void> => {
		const {current: queues} = queuesRef;
		const {id} = letter.thread;
		const previous = queues.get(id);
		const delivery = deliver(letter, previous);
		// One that fails before its turn does not let the next one go first
		const turn = Promise.allSettled([previous, delivery]);
		queues.set(id, turn);
		void forgetAfter(id, turn);
		await delivery;
	};

	return {
		send,
		/** Whether something would be lost by quitting now */
		isSending: () => queuesRef.current.size > 0,
	};
}
