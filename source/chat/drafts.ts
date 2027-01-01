import {
	describeMedia,
	type MediaToSend,
	type MediaView,
} from '../media/to-send.js';
import {startsWithEmoticon} from '../utils/emoticons.js';
import {startsWithEmojiName} from '../utils/emoji.js';
import type {Message} from './types.js';
import {editMentions, type Mention} from './mentions.js';

/** Photos and videos that wait next to a text */
export type Attachments = {
	/** In the order they will arrive */
	readonly media: readonly MediaToSend[];
	/** For how long the other person can see them, the same for all */
	readonly view: MediaView;
	/** Whether they were already sent, and refused */
	readonly isTried?: boolean;
	/**
	 * Whether some were sent without a clear answer: until there is one, they can
	 * only be sent again as they are, or taken away
	 */
	readonly isUncertain?: boolean;
};

/** All that leaves with one Enter */
export type Draft = {
	readonly mentions?: readonly Mention[];
	/** As it was typed */
	readonly text: string;
	/** The message that the text answers */
	readonly replyTo?: Message;
	readonly attachments?: Attachments;
	/**
	 * Whether the text is only words, even if it looks like the path of a photo:
	 * it was already sent once, or it is what is left of one with photos
	 */
	readonly isPlain?: boolean;
	/** The service may already have the text, even if a later try failed */
	readonly isTextUncertain?: boolean;
	/** Set on a text that comes back: sent again, it is still the same one */
	readonly sendingId?: string;
};

const empty: Draft = {text: ''};

const isEmpty = ({text, replyTo, attachments}: Draft): boolean =>
	text === '' && !replyTo && !attachments;

/** Commands are not worth keeping, unless they carry a text for someone. */
const isWorthKeeping = (text: string): boolean =>
	text.trim() !== '' &&
	(!/^:(?!:|reply\s)/.test(text) ||
		startsWithEmoticon(text) ||
		startsWithEmojiName(text));

/**
 * What is being written in each chat, and what could not be sent. The second
 * never mixes with the first: each message that comes back is still the same
 * one, with its own photos and answer, and waits until there is nothing else.
 */
export class Drafts {
	private readonly written = new Map<string, Draft>();
	/** Oldest first */
	private readonly returned = new Map<string, readonly Draft[]>();
	private readonly versions = new Map<string, number>();

	public get(threadId: string): Draft {
		return this.written.get(threadId) ?? empty;
	}

	/** Goes up when the text changes, but not because the user typed. */
	public getVersion(threadId: string): number {
		return this.versions.get(threadId) ?? 0;
	}

	/** How many messages could not be sent, besides the one being written. */
	public countReturned(threadId: string): number {
		return this.returned.get(threadId)?.length ?? 0;
	}

	/** What to show of a chat in the list, if something is left there. */
	public getPreview(threadId: string): string | undefined {
		const drafts = [this.get(threadId), ...(this.returned.get(threadId) ?? [])];
		for (const {text, attachments} of drafts) {
			if (text) return text;
			if (attachments) return describeMedia(attachments.media);
		}

		return undefined;
	}

	/** The user changed the text: from now on it is another one. */
	public write(
		threadId: string,
		text: string,
		cursor = text.length,
		added?: Mention,
	): void {
		const draft = this.get(threadId);
		const {replyTo, attachments} = draft;
		const mentions = editMentions(draft, text, cursor, added);
		this.set(threadId, {
			text,
			replyTo,
			attachments,
			...(mentions && {mentions}),
		});
	}

	/** Changes what the text answers: it is another message then. */
	public answer(threadId: string, replyTo: Message | undefined): void {
		const draft = this.get(threadId);
		if (draft.replyTo?.id === replyTo?.id) return;
		this.set(threadId, {
			...draft,
			replyTo,
			sendingId: undefined,
			isTextUncertain: false,
		});
	}

	public attach(threadId: string, attachments: Attachments | undefined): void {
		this.set(threadId, {...this.get(threadId), attachments});
	}

	/** Takes all that is written, to send it. */
	public take(threadId: string): Draft {
		const draft = this.get(threadId);
		this.written.delete(threadId);
		return draft;
	}

	/** Takes only the text, such as a command: the rest is not about it. */
	public takeText(threadId: string): void {
		this.write(threadId, '');
	}

	/** Puts back a text that was not used, next to what is already there. */
	public giveBackText(
		threadId: string,
		text: string,
		mentions?: readonly Mention[],
	): void {
		const draft = this.get(threadId);
		const words = {text, ...(mentions?.length && {mentions})};
		if (draft.text) {
			this.addReturned(threadId, words);
		} else {
			this.set(threadId, {...draft, ...words});
			this.renew(threadId);
		}
	}

	/**
	 * Takes back what could not be sent.
	 *
	 * @param isBusy whether something else is about to appear in the chat
	 */
	public giveBack(threadId: string, draft: Draft, isBusy = false): void {
		this.addReturned(threadId, draft);
		if (!isBusy) this.bringBack(threadId);
	}

	/**
	 * Puts the first message that was not sent where it was written, if there is
	 * nothing else, and says whether it did.
	 */
	public bringBack(threadId: string): boolean {
		const [first, ...others] = this.returned.get(threadId) ?? [];
		if (!first || !isEmpty(this.get(threadId))) return false;

		if (others.length > 0) this.returned.set(threadId, others);
		else this.returned.delete(threadId);
		this.set(threadId, first);
		this.renew(threadId);
		return true;
	}

	/** Shows the text again after it was taken away from the screen. */
	public renew(threadId: string): void {
		this.versions.set(threadId, this.getVersion(threadId) + 1);
	}

	/** A chat found by searching has another id once it is known. */
	public move(fromId: string, toId: string): void {
		const draft = this.take(fromId);
		if (isEmpty(draft)) return;
		// Keep typing in the same draft. The one already there waits its turn.
		this.addReturned(toId, this.take(toId));
		this.set(toId, draft);
	}

	/** The chat was left: only what is for someone stays. */
	public leave(threadId: string): void {
		const draft = this.get(threadId);
		if (isWorthKeeping(draft.text)) return;
		// An answer without a text yet was only an idea
		this.set(threadId, {text: '', attachments: draft.attachments});
	}

	private addReturned(threadId: string, draft: Draft): void {
		if (isEmpty(draft)) return;
		const returned = this.returned.get(threadId) ?? [];
		this.returned.set(threadId, [...returned, draft]);
	}

	private set(threadId: string, draft: Draft): void {
		if (isEmpty(draft)) this.written.delete(threadId);
		else this.written.set(threadId, draft);
	}
}
