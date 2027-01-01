import {isHiddenJid, isPhoneJid, normalizeJid, toPhoneNumber} from './jid.js';
import type {Maybe} from './maybe.js';

type Person = {
	/** The first way they were called here: it stays the same */
	readonly id: string;
	/** The ids of when it was not known yet that they were the same person */
	readonly formerIds: string[];
	/** Their number, for as long as nobody else has it */
	phone?: string;
	/** What WhatsApp calls them without the number: it never passes to others */
	hidden?: string;
	/** A number that was theirs, to tell them from who has it now */
	formerPhone?: string;
	/** Empty after an explicit removal, so old history cannot restore it. */
	contactName?: string;
	/** A hint from history or a group, until the contact arrives. */
	historyName?: string;
	/** Checked by WhatsApp, for a company */
	businessName?: string;
	/** As they call themselves */
	ownName?: string;
};

export type ContactSource = 'history' | 'upsert' | 'update';

export type ContactInfo = {
	readonly id?: Maybe<string>;
	readonly lid?: Maybe<string>;
	readonly phoneNumber?: Maybe<string>;
	readonly name?: Maybe<string>;
	readonly username?: Maybe<string>;
	readonly notify?: Maybe<string>;
	readonly verifiedName?: Maybe<string>;
};

/** What to keep of someone, to know them again when the app opens */
export type Known = {
	readonly id: string;
	readonly formerIds?: readonly string[];
	/** How to reach them, or none if nobody knows it anymore */
	readonly jids: readonly string[];
	readonly formerPhone?: string;
};

/** Two ways of calling someone turned out to be the same person */
export type Merge = {readonly kept: string; readonly dropped: string};

type PeopleEvents = {
	readonly onMerge?: (merge: Merge) => void;
	readonly onName?: (id: string) => void;
	/** How someone can be reached is no longer as before */
	readonly onChange?: (id: string) => void;
};

/** An id that looks like a number, but is not the one of who has it now */
const makeOtherId = (jid: string, mark: number | string): string =>
	jid.replace('@', `_${mark}@`);

/**
 * Who is who: WhatsApp calls the same person by the phone number in some places
 * and by a number of its own in others, and each has a part of what is known.
 *
 * A phone number can pass to someone else, so there are two questions, and two
 * places with the answer. Who has a number today (`byJid`) is only to find whose
 * chat something new goes in. Who someone is (`byId`) is decided once: the `id`
 * is only of this app, it looks like a number, but is of one person forever.
 */
export class People {
	/** Who is called in each way today */
	private readonly byJid = new Map<string, Person>();
	/** Who has each id that was given, also before two became one */
	private readonly byId = new Map<string, Person>();
	/** The numbers that were of more than one: only who writes says whose it is */
	private readonly passed = new Set<string>();
	private readonly own = new Set<string>();
	private readonly events: PeopleEvents;

	constructor(events: PeopleEvents = {}) {
		this.events = events;
	}

	/** Someone known since before the app was opened. */
	public restore({id, formerIds = [], jids, formerPhone}: Known): void {
		const person: Person = {
			id,
			formerIds: [...formerIds],
			phone: jids.find(jid => isPhoneJid(jid)),
			hidden: jids.find(jid => isHiddenJid(jid)),
			formerPhone,
		};
		for (const known of [id, ...formerIds]) this.byId.set(known, person);
		for (const jid of jids) this.byJid.set(jid, person);
		if (formerPhone) this.passed.add(formerPhone);
	}

	/** What to keep of someone. */
	public getKnown(id: string): Known {
		const {formerIds = [], formerPhone} = this.byId.get(id) ?? {};
		return {
			id,
			formerIds: formerIds.length > 0 ? formerIds : undefined,
			jids: this.getJids(id),
			formerPhone,
		};
	}

	public setOwn(...jids: ReadonlyArray<Maybe<string>>): void {
		const own = jids.map(jid => normalizeJid(jid)).filter(Boolean);
		for (const jid of own) this.own.add(jid);
		this.link(
			own.find(jid => isHiddenJid(jid)),
			own.find(jid => isPhoneJid(jid)),
			true,
		);
	}

	public isMe(idOrJid: Maybe<string>): boolean {
		return this.own.has(normalizeJid(idOrJid));
	}

	public getOwnId(): string {
		return this.getId([...this.own][0]);
	}

	/** Presence alone must never establish the owner of a number. */
	public knownId(jid: string): string | undefined {
		return this.byJid.get(normalizeJid(jid))?.id;
	}

	/** The id of who WhatsApp calls this way today. */
	public getId(jid: Maybe<string>): string {
		const known = normalizeJid(jid);
		const isPerson = isPhoneJid(known) || isHiddenJid(known);
		// From now on it is theirs, also once the other way is known
		return isPerson ? (this.byJid.get(known) ?? this.add(known)).id : known;
	}

	/** The id of who was called this way at some point, as far as it is clear. */
	public getPastId(jid: Maybe<string>): string {
		const phone = normalizeJid(jid);
		if (!this.passed.has(phone)) return this.getId(phone);
		// It can be of any of them: there is no way to write to who that was
		const id = makeOtherId(phone, 'old');
		const known = this.byId.get(id);
		if (!known) this.byId.set(id, {id, formerIds: [], formerPhone: phone});
		return id;
	}

	/** The id they have now, from any that was given for them. */
	public findId(id: string): string | undefined {
		// What hides the number never passes to others
		const other = isHiddenJid(id) ? this.byJid.get(id) : undefined;
		return (this.byId.get(id) ?? other)?.id;
	}

	/** Whether two ids that were given are of the same person. */
	public isSame(firstId: string, secondId: string): boolean {
		return (
			(this.findId(firstId) ?? firstId) === (this.findId(secondId) ?? secondId)
		);
	}

	/**
	 * As `findId`, also for an id given before the app was opened, of someone who
	 * is not known anymore.
	 *
	 * @returns nothing if it could be of someone else than who has the number
	 */
	public recognize(id: string): string | undefined {
		const known = this.findId(id);
		if (known !== undefined || normalizeJid(id) !== id) return known;
		const isTaken = this.byJid.has(id) || this.passed.has(id);
		return isPhoneJid(id) && isTaken ? undefined : this.getId(id);
	}

	/** Whether someone is, or was, called this way. */
	public wasCalled(id: string, jid: Maybe<string>): boolean {
		const known = normalizeJid(jid);
		const person = this.byId.get(id);
		if (!person || !known) return false;
		const {hidden, phone, formerPhone, formerIds} = person;
		return [hidden, phone, formerPhone, person.id, ...formerIds].includes(
			known,
		);
	}

	/**
	 * Every way someone can be reached now, the surest first. None if their number
	 * is of someone else and nothing more was known of them.
	 */
	public getJids(id: string): string[] {
		const {hidden, phone} = this.byId.get(id) ?? {};
		return [hidden, phone].filter(value => value !== undefined);
	}

	/** Older pages can use a different address from live deliveries. Never
	 * try this with a number that has belonged to more than one person. */
	public getHistoryAlias(id: string, address: string): string | undefined {
		const {hidden, phone} = this.byId.get(id) ?? {};
		if (!hidden || !phone || this.passed.has(phone)) return undefined;
		if (address === hidden) return phone;
		return address === phone ? hidden : undefined;
	}

	/**
	 * Says that two ways of calling someone are the same person.
	 *
	 * @param isWriting - whether they have it now for sure, because they wrote from
	 * there. The rest can be old: what the phone remembers, a contact, or what the
	 * library knew. It cannot say who has a number that was of two people.
	 */
	public link(
		hiddenJid: Maybe<string>,
		phoneJid: Maybe<string>,
		isWriting = false,
	): void {
		const hidden = normalizeJid(hiddenJid);
		const phone = normalizeJid(phoneJid);
		if (!isHiddenJid(hidden) || !isPhoneJid(phone)) return;

		const known = this.byJid.get(hidden);
		if (known?.phone === phone) return;
		if (!isWriting && this.passed.has(phone)) return;

		const holder = this.byJid.get(phone);
		// Nothing says that they are two people
		if (holder && !holder.hidden && !known?.phone) {
			if (known) {
				this.merge(known, holder);
			} else {
				holder.hidden = hidden;
				this.byJid.set(hidden, holder);
				this.events.onChange?.(holder.id);
			}

			return;
		}

		const isContested = holder !== undefined || known?.phone !== undefined;
		// The number is of someone else now, and the chat is not
		if (holder) this.losePhone(holder);
		if (isContested && !isWriting) return;
		const person = known ?? this.add(hidden);
		if (person.phone) this.losePhone(person);
		person.phone = phone;
		this.byJid.set(phone, person);
		this.events.onChange?.(person.id);
	}

	/** @returns the id, if the name shown for them changed */
	public learn(
		{id: anyJid, lid, phoneNumber, ...names}: ContactInfo,
		source: ContactSource = 'history',
	): string | undefined {
		const jid = normalizeJid(anyJid);
		if (!isHiddenJid(jid) && !isPhoneJid(jid)) return undefined;

		const hidden = isHiddenJid(jid) ? jid : normalizeJid(lid);
		this.link(hidden, isPhoneJid(jid) ? jid : phoneNumber);
		const isSure = isHiddenJid(hidden);
		// A name for a number that was of two people: it can be the one of the other
		if (!isSure && this.passed.has(jid)) return undefined;
		const person = this.byId.get(this.getId(isSure ? hidden : jid))!;
		const before = this.getName(person.id);
		// History can contain an old label, no name, or just the profile handle.
		// Only an explicit contacts.update can remove a saved name.
		const name = names.name?.trim();
		if (name && name !== names.username) {
			if (source === 'history') person.historyName = name;
			else person.contactName = name;
		} else if (!name && source === 'update' && 'name' in names) {
			person.contactName = '';
			person.historyName = undefined;
		}

		person.ownName ??= names.username ?? undefined;
		if (names.verifiedName) person.businessName = names.verifiedName;
		if (names.notify) person.ownName = names.notify;
		if (this.getName(person.id) === before) return undefined;
		this.events.onName?.(person.id);
		return person.id;
	}

	/** How someone calls themselves, as it comes with what they write. */
	public setOwnName(id: string, name: string): void {
		const person = this.byId.get(id);
		if (!person || person.ownName === name) return;
		const before = this.getName(id);
		person.ownName = name;
		if (this.getName(id) !== before) this.events.onName?.(person.id);
	}

	/** The name in the contacts, or the one they gave themselves, or a number. */
	public getName(id: string): string {
		if (this.isMe(id)) return 'You';
		const person = this.byId.get(id);
		const saved = person?.contactName ?? person?.historyName;
		if (saved) return saved;
		if (person?.businessName) return person.businessName;
		// As WhatsApp does: anyone can call themselves as they like
		if (person?.ownName) return `~${person.ownName}`;
		if (person?.phone) return toPhoneNumber(person.phone);

		const former =
			person?.formerPhone ?? (isPhoneJid(id) ? normalizeJid(id) : undefined);
		return former ? `${toPhoneNumber(former)} (old number)` : 'Unknown number';
	}

	/** The name of who WhatsApp calls this way: in a text, which can be old. */
	public getNameOf(jid: Maybe<string>): string {
		const known = normalizeJid(jid);
		const person = this.passed.has(known) ? undefined : this.byJid.get(known);
		if (person) return this.getName(person.id);
		return isPhoneJid(known) ? toPhoneNumber(known) : 'Unknown number';
	}

	/** The contacts with some words in their name, or in their number. */
	public search(query: string): string[] {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		const digits = query.replaceAll(/\D/g, '');
		const found = new Set<string>();
		if (words.length === 0) return [];

		for (const person of this.byJid.values()) {
			const {id, contactName, businessName, ownName, phone} = person;
			const names = [contactName ?? person.historyName, businessName, ownName]
				.join(' ')
				.toLowerCase();
			const isNamed = words.every(word => names.includes(word));
			const isNumbered = digits.length >= 4 && phone?.includes(digits) === true;
			if ((isNamed || isNumbered) && !this.isMe(id)) found.add(id);
		}

		return [...found];
	}

	private add(jid: string): Person {
		let id = jid;
		// The number was someone else's, who keeps the id
		for (let count = 2; this.byId.has(id); count++)
			id = makeOtherId(jid, count);
		const person: Person = {
			id,
			formerIds: [],
			...(isHiddenJid(jid) ? {hidden: jid} : {phone: jid}),
		};
		this.byJid.set(jid, person);
		this.byId.set(id, person);
		return person;
	}

	/** Their number is of someone else, who may not be known yet. */
	private losePhone(person: Person): void {
		const phone = person.phone!;
		this.passed.add(phone);
		this.byJid.delete(phone);
		person.formerPhone = phone;
		person.phone = undefined;
		this.events.onChange?.(person.id);
	}

	private merge(kept: Person, dropped: Person): void {
		kept.phone = dropped.phone ?? kept.phone;
		kept.contactName ??= dropped.contactName;
		kept.historyName ??= dropped.historyName;
		kept.businessName ??= dropped.businessName;
		kept.ownName ??= dropped.ownName;
		kept.formerIds.push(dropped.id, ...dropped.formerIds);
		if (kept.phone) this.byJid.set(kept.phone, kept);
		for (const id of kept.formerIds) this.byId.set(id, kept);
		this.events.onMerge?.({kept: kept.id, dropped: dropped.id});
		this.events.onChange?.(kept.id);
	}
}
