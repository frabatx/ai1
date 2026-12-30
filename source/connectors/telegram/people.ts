import type {tl} from '@mtcute/core';
import {getMarkedPeerId, parseMarkedPeerId} from '@mtcute/core/utils.js';
import {sanitizeText} from '../../utils/safe-content.js';

/** Someone, a group or a channel, as the chats need to know it */
export type Contact = {
	/** Below zero for groups and channels */
	readonly id: string;
	readonly kind: 'person' | 'bot' | 'self' | 'group' | 'channel';
	/** What people call it */
	readonly name: string;
	/** What it is found with, if it has one */
	readonly username?: string;
	readonly isReadOnly: boolean;
	/** Whether the user has them among their contacts */
	readonly isContact: boolean;
	/** A group that went on as another one: only that one counts */
	readonly isReplaced: boolean;
	/** Whether the user is no longer in it */
	readonly isLeft: boolean;
};

export const toId = (peer: tl.TypePeer | tl.TypeInputPeer): string =>
	String(getMarkedPeerId(peer));

export const toChannelId = (id: number): string =>
	String(getMarkedPeerId(id, 'channel'));

/** The opposite of `toId` */
export function toPeer(id: string): tl.TypePeer {
	const [kind, number] = parseMarkedPeerId(Number(id));
	switch (kind) {
		case 'user': {
			return {_: 'peerUser', userId: number};
		}

		case 'chat': {
			return {_: 'peerChat', chatId: number};
		}

		case 'channel': {
			return {_: 'peerChannel', channelId: number};
		}
	}
}

/** Of those that belong to a channel: their messages have numbers of their own */
export const isChannelId = (id: string): boolean =>
	parseMarkedPeerId(Number(id))[0] === 'channel';

const getUserKind = ({self, bot}: tl.RawUser): Contact['kind'] =>
	self ? 'self' : bot ? 'bot' : 'person';

function getUserName(user: tl.RawUser): string {
	if (user.deleted) return 'Deleted account';
	const name = [user.firstName, user.lastName].filter(Boolean).join(' ');
	return name === '' ? (user.username ?? 'Someone') : name;
}

const getUsername = ({username, usernames = []}: tl.RawUser | tl.RawChannel) =>
	username ?? usernames.find(({active}) => active)?.username;

function toPerson(user: tl.TypeUser): Contact | undefined {
	if (user._ === 'userEmpty') return undefined;
	return {
		id: String(user.id),
		kind: getUserKind(user),
		name: sanitizeText(getUserName(user)),
		username: getUsername(user) && sanitizeText(getUsername(user)!),
		isReadOnly: user.deleted === true,
		isContact: user.contact === true,
		isReplaced: false,
		isLeft: false,
	};
}

/** Whether nobody but who runs a group can write in it */
const isSilenced = ({
	creator,
	adminRights,
	bannedRights,
	defaultBannedRights,
}: Pick<
	tl.RawChannel,
	'creator' | 'adminRights' | 'bannedRights' | 'defaultBannedRights'
>) =>
	!creator &&
	!adminRights &&
	[bannedRights, defaultBannedRights].some(
		rights => rights?.sendMessages === true || rights?.sendPlain === true,
	);

function toChat(chat: tl.TypeChat): Contact | undefined {
	const common = {
		isContact: false,
		isReplaced: false,
		isReadOnly: true,
		isLeft: true,
	};
	switch (chat._) {
		case 'chat': {
			return {
				...common,
				id: String(getMarkedPeerId(chat.id, 'chat')),
				kind: 'group',
				name: sanitizeText(chat.title),
				isReadOnly:
					chat.left === true || chat.deactivated === true || isSilenced(chat),
				isReplaced: chat.migratedTo !== undefined,
				isLeft: chat.left === true,
			};
		}

		case 'channel': {
			const isChannel = chat.broadcast === true;
			return {
				...common,
				id: String(getMarkedPeerId(chat.id, 'channel')),
				kind: isChannel ? 'channel' : 'group',
				name: sanitizeText(chat.title),
				username: getUsername(chat) && sanitizeText(getUsername(chat)!),
				isReadOnly: isChannel
					? chat.creator !== true && chat.adminRights?.postMessages !== true
					: (chat.left === true && chat.joinToSend === true) ||
						isSilenced(chat),
				isLeft: chat.left === true,
			};
		}

		case 'chatForbidden': {
			return {
				...common,
				id: String(getMarkedPeerId(chat.id, 'chat')),
				kind: 'group',
				name: sanitizeText(chat.title),
			};
		}

		case 'channelForbidden': {
			return {
				...common,
				id: String(getMarkedPeerId(chat.id, 'channel')),
				kind: chat.broadcast ? 'channel' : 'group',
				name: sanitizeText(chat.title),
			};
		}

		default: {
			return undefined;
		}
	}
}

/** Whether it comes without some things, as in the messages of big groups */
const isPartial = (one: tl.TypeUser | tl.TypeChat): boolean =>
	'min' in one && one.min === true;

const isDifferent = (one: Contact, other: Contact): boolean =>
	one.name !== other.name ||
	one.isReadOnly !== other.isReadOnly ||
	one.isLeft !== other.isLeft;

/** Who is who: only in memory, and learned again each time the app opens. */
export class People {
	private readonly contacts = new Map<string, Contact>();
	/** When what is known of each was asked for, or came on its own */
	private readonly askedAt = new Map<string, number>();
	private selfId: string | undefined;

	/**
	 * Takes note of who comes with an answer, or with something that happens.
	 *
	 * @param askedAt - From `performance.now()`: of two answers the one asked
	 * last counts, whichever comes first
	 * @returns those that are not as they were, among the ones already known
	 */
	public learn(
		{
			users = [],
			chats = [],
		}: {
			readonly users?: Iterable<tl.TypeUser>;
			readonly chats?: Iterable<tl.TypeChat>;
		},
		askedAt: number,
	): string[] {
		const changed: string[] = [];
		for (const one of [...users, ...chats]) {
			const contact =
				one._ === 'user' || one._ === 'userEmpty'
					? toPerson(one)
					: toChat(one as tl.TypeChat);
			if (!contact) continue;

			const known = this.contacts.get(contact.id);
			const isOld = (this.askedAt.get(contact.id) ?? 0) > askedAt;
			if (known && (isOld || isPartial(one))) continue;
			this.contacts.set(contact.id, contact);
			this.askedAt.set(contact.id, askedAt);
			if (contact.kind === 'self') this.selfId = contact.id;
			if (known && isDifferent(known, contact)) changed.push(contact.id);
		}

		return changed;
	}

	/** Takes note of a new name, which comes without all the rest. */
	public rename({
		userId,
		firstName,
		lastName,
		usernames,
	}: tl.RawUpdateUserName): void {
		const known = this.contacts.get(String(userId));
		if (!known) return;
		const username = usernames.find(({active}) => active)?.username;
		const name = [firstName, lastName].filter(Boolean).join(' ');
		this.contacts.set(known.id, {
			...known,
			name: sanitizeText(name === '' ? (username ?? known.name) : name),
			username: username && sanitizeText(username),
		});
		this.askedAt.set(known.id, performance.now());
	}

	public get(id: string): Contact | undefined {
		return this.contacts.get(id);
	}

	/** What to call who writes. */
	public getName(id: string): string {
		return this.contacts.get(id)?.name ?? 'Someone';
	}

	/** Takes note of who has logged in, which the key already says. */
	public noteSelf(id: string): void {
		this.selfId = id;
	}

	/** Who has logged in. */
	public getSelfId(): string | undefined {
		return this.selfId;
	}
}
