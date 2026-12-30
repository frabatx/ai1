import {isHiddenJid, isPhoneJid, normalizeJid, toPhoneNumber} from './jid.js';
import type {Maybe} from './maybe.js';

type Person = {
	/** The first way they were called here: it stays the same */
	readonly id: string;
	/** Their number, for as long as nobody else has it */
	phone?: string;
	/** What WhatsApp calls them without the number: it never passes to others */
	hidden?: string;
	/** A number that was theirs, to tell them from who has it now */
	formerPhone?: string;
	/** As the user wrote it among the contacts */
	contactName?: string;
	/** Checked by WhatsApp, for a company */
	businessName?: string;
	/** As they call themselves */
	ownName?: string;
};

export type ContactInfo = {
	readonly id?: Maybe<string>;
	readonly lid?: Maybe<string>;
	readonly phoneNumber?: Maybe<string>;
	readonly name?: Maybe<string>;
	readonly notify?: Maybe<string>;
	readonly verifiedName?: Maybe<string>;
};

/** Two ways of calling someone turned out to be the same person */
export type Merge = {readonly kept: string; readonly dropped: string};

type PeopleEvents = {
	readonly onMerge?: (merge: Merge) => void;
	/** How someone can be reached is no longer as before */
	readonly onChange?: (id: string) => void;
};

/**
 * Who is who: WhatsApp calls the same person by the phone number in some places
 * and by a number of its own in others, and each has a part of what is known.
 *
 * A phone number can pass to someone else, so what WhatsApp calls someone
 * (`jid`) is not enough to say who they are: that is their `id`, which is only of
 * this app. It looks the same, but is of one person forever.
 */
export class People {
	/** Who is called in each way now */
	private readonly byJid = new Map<string, Person>();
	/** Who has each id that was given, also before two became one */
	private readonly byId = new Map<string, Person>();
	private readonly own = new Set<string>();
	private readonly events: PeopleEvents;

	constructor(events: PeopleEvents = {}) {
		this.events = events;
	}

	/** Someone known since before the app was opened. */
	public restore(id: string, jids: readonly string[]): void {
		const person: Person = {
			id,
			phone: jids.find(jid => isPhoneJid(jid)),
			hidden: jids.find(jid => isHiddenJid(jid)),
		};
		this.byId.set(id, person);
		// Also if it is not theirs anymore, until it is known who has it
		if (!this.byJid.has(id)) this.byJid.set(id, person);
		for (const jid of jids) this.byJid.set(jid, person);
	}

	public setOwn(...jids: ReadonlyArray<Maybe<string>>): void {
		const own = jids.map(jid => normalizeJid(jid)).filter(Boolean);
		for (const jid of own) this.own.add(jid);
		this.link(
			own.find(jid => isHiddenJid(jid)),
			own.find(jid => isPhoneJid(jid)),
		);
	}

	public isMe(idOrJid: Maybe<string>): boolean {
		return this.own.has(normalizeJid(idOrJid));
	}

	public getOwnId(): string {
		return this.getId([...this.own][0]);
	}

	/** The id of who WhatsApp calls this way now. */
	public getId(jid: Maybe<string>): string {
		const known = normalizeJid(jid);
		const isPerson = isPhoneJid(known) || isHiddenJid(known);
		// From now on it is theirs, also once the other way is known
		return isPerson ? (this.byJid.get(known) ?? this.add(known)).id : known;
	}

	/** The id they have now, from any that was given for them. */
	public findId(id: string): string | undefined {
		return this.byId.get(id)?.id;
	}

	/**
	 * Every way someone can be reached now, the surest first. None if their number
	 * is of someone else and nothing more was known of them.
	 */
	public getJids(id: string): string[] {
		const {hidden, phone} = this.byId.get(id) ?? {};
		return [hidden, phone].filter(value => value !== undefined);
	}

	/** Says that two ways of calling someone are the same person. */
	public link(hiddenJid: Maybe<string>, phoneJid: Maybe<string>): void {
		const hidden = normalizeJid(hiddenJid);
		const phone = normalizeJid(phoneJid);
		if (!isHiddenJid(hidden) || !isPhoneJid(phone)) return;

		const known = this.byJid.get(hidden);
		if (known?.phone === phone) return;

		const last = this.byJid.get(phone);
		const holder = last?.phone === phone ? last : undefined;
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

		// The number is of someone else now, and the chat is not
		if (holder) {
			holder.phone = undefined;
			holder.formerPhone = phone;
			this.events.onChange?.(holder.id);
		}

		const person = known ?? this.add(hidden);
		person.phone = phone;
		this.byJid.set(phone, person);
		this.events.onChange?.(person.id);
	}

	/** @returns the id, if the name shown for them changed */
	public learn({
		id: anyJid,
		lid,
		phoneNumber,
		...names
	}: ContactInfo): string | undefined {
		const jid = normalizeJid(anyJid);
		if (!isHiddenJid(jid) && !isPhoneJid(jid)) return undefined;

		this.link(
			isHiddenJid(jid) ? jid : lid,
			isPhoneJid(jid) ? jid : phoneNumber,
		);
		const person = this.byJid.get(jid) ?? this.add(jid);
		const before = this.getName(person.id);
		// A name that was removed comes as nothing
		if ('name' in names) person.contactName = names.name ?? undefined;
		if (names.verifiedName) person.businessName = names.verifiedName;
		if (names.notify) person.ownName = names.notify;
		return this.getName(person.id) === before ? undefined : person.id;
	}

	/** How someone calls themselves, as it comes with what they write. */
	public setOwnName(id: string, name: string): void {
		const person = this.byId.get(id);
		if (person) person.ownName = name;
	}

	/** The name in the contacts, or the one they gave themselves, or a number. */
	public getName(id: string): string {
		if (this.isMe(id)) return 'You';
		const person = this.byId.get(id);
		if (person?.contactName) return person.contactName;
		if (person?.businessName) return person.businessName;
		// As WhatsApp does: anyone can call themselves as they like
		if (person?.ownName) return `~${person.ownName}`;
		if (person?.phone) return toPhoneNumber(person.phone);

		const former = person?.formerPhone ?? (isPhoneJid(id) ? id : undefined);
		return former ? `${toPhoneNumber(former)} (old number)` : 'Unknown number';
	}

	/** The name of who WhatsApp calls this way now. */
	public getNameOf(jid: Maybe<string>): string {
		const known = normalizeJid(jid);
		const person = this.byJid.get(known);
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
			const names = [contactName, businessName, ownName]
				.join(' ')
				.toLowerCase();
			const isNamed = words.every(word => names.includes(word));
			const isNumbered = digits.length >= 4 && phone?.includes(digits) === true;
			if ((isNamed || isNumbered) && !this.isMe(id)) found.add(id);
		}

		return [...found];
	}

	private add(jid: string): Person {
		const person: Person = {
			id: jid,
			...(isHiddenJid(jid) ? {hidden: jid} : {phone: jid}),
		};
		this.byJid.set(jid, person);
		this.byId.set(jid, person);
		return person;
	}

	private merge(kept: Person, dropped: Person): void {
		kept.phone = dropped.phone ?? kept.phone;
		kept.contactName ??= dropped.contactName;
		kept.businessName ??= dropped.businessName;
		kept.ownName ??= dropped.ownName;
		for (const people of [this.byJid, this.byId]) {
			for (const [key, person] of people) {
				if (person === dropped) people.set(key, kept);
			}
		}

		this.events.onMerge?.({kept: kept.id, dropped: dropped.id});
		this.events.onChange?.(kept.id);
	}
}
