import {isHiddenJid, isPhoneJid, normalizeJid, toPhoneNumber} from './jid.js';
import type {Maybe} from './maybe.js';

type Person = {
	/** The first way they were called here: it stays the same */
	readonly id: string;
	phone?: string;
	hidden?: string;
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

/**
 * Who is who: WhatsApp calls the same person by the phone number in some places
 * and by a number of its own in others, and each has a part of what is known.
 */
export class People {
	private readonly people = new Map<string, Person>();
	private readonly own = new Set<string>();
	private readonly onMerge: (merge: Merge) => void;

	constructor(onMerge: (merge: Merge) => void = () => {}) {
		this.onMerge = onMerge;
	}

	public setOwn(...jids: ReadonlyArray<Maybe<string>>): void {
		const own = jids.map(jid => normalizeJid(jid)).filter(Boolean);
		for (const jid of own) this.own.add(jid);
		this.link(
			own.find(jid => isHiddenJid(jid)),
			own.find(jid => isPhoneJid(jid)),
		);
	}

	public isMe(jid: Maybe<string>): boolean {
		return this.own.has(normalizeJid(jid));
	}

	public getOwnId(): string {
		return this.getId([...this.own][0]);
	}

	/** One id for each person, whichever way they are called. */
	public getId(jid: Maybe<string>): string {
		const known = normalizeJid(jid);
		return this.people.get(known)?.id ?? known;
	}

	public isSame(first: Maybe<string>, second: Maybe<string>): boolean {
		const id = this.getId(first);
		return id !== '' && id === this.getId(second);
	}

	/** Every way someone can be reached now. */
	public getJids(jid: string): string[] {
		const {phone, hidden} = this.find(jid) ?? {};
		const jids = [phone, hidden].filter(value => value !== undefined);
		return jids.length > 0 ? jids : [normalizeJid(jid)];
	}

	/** Says that two ways of calling someone are the same person. */
	public link(hiddenJid: Maybe<string>, phoneJid: Maybe<string>): void {
		const hidden = normalizeJid(hiddenJid);
		const phone = normalizeJid(phoneJid);
		if (!isHiddenJid(hidden) || !isPhoneJid(phone)) return;

		const known = this.people.get(hidden);
		const byPhone = this.people.get(phone);
		if (known && known === byPhone) return;

		// The number is now of someone else: they are not the same person
		if (byPhone?.hidden && byPhone.hidden !== hidden) {
			byPhone.phone = undefined;
			this.people.delete(phone);
			// Its chat keeps the id, which must not lead to the new one
			if (byPhone.id === phone) this.people.set(phone, byPhone);
			else this.addPhone(this.add(hidden), phone);
			return;
		}

		if (known && byPhone) {
			this.merge(known, byPhone);
		} else if (byPhone) {
			byPhone.hidden = hidden;
			this.people.set(hidden, byPhone);
		} else {
			this.addPhone(known ?? this.add(hidden), phone);
		}
	}

	/** @returns the id, if the name shown for them changed */
	public learn({
		id,
		lid,
		phoneNumber,
		...names
	}: ContactInfo): string | undefined {
		const jid = normalizeJid(id);
		if (!isHiddenJid(jid) && !isPhoneJid(jid)) return undefined;

		this.link(
			isHiddenJid(jid) ? jid : lid,
			isPhoneJid(jid) ? jid : phoneNumber,
		);
		const person = this.find(jid) ?? this.add(jid);
		const before = this.getName(jid);
		// A name that was removed comes as nothing
		if ('name' in names) person.contactName = names.name ?? undefined;
		if (names.verifiedName) person.businessName = names.verifiedName;
		if (names.notify) person.ownName = names.notify;
		return this.getName(jid) === before ? undefined : person.id;
	}

	/** The name in the contacts, or the one they gave themselves, or a number. */
	public getName(jid: Maybe<string>): string {
		if (this.isMe(jid)) return 'You';
		const known = normalizeJid(jid);
		const person = this.people.get(known);
		if (person?.contactName) return person.contactName;
		if (person?.businessName) return person.businessName;

		const phone = person?.phone ?? (isPhoneJid(known) ? known : undefined);
		const number = phone && toPhoneNumber(phone);
		// As WhatsApp does: anyone can call themselves as they like
		if (person?.ownName) return `~${person.ownName}`;
		return number ?? 'Unknown number';
	}

	/** The contacts with some words in their name, or in their number. */
	public search(query: string): string[] {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		const digits = query.replaceAll(/\D/g, '');
		const found = new Set<string>();
		if (words.length === 0) return [];

		for (const person of this.people.values()) {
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

	private find(jid: string): Person | undefined {
		return this.people.get(normalizeJid(jid));
	}

	private add(jid: string): Person {
		const person: Person = {
			id: jid,
			...(isHiddenJid(jid) ? {hidden: jid} : {phone: jid}),
		};
		this.people.set(jid, person);
		return person;
	}

	private addPhone(person: Person, phone: string): void {
		person.phone = phone;
		this.people.set(phone, person);
	}

	private merge(kept: Person, dropped: Person): void {
		kept.phone = dropped.phone ?? kept.phone;
		kept.contactName ??= dropped.contactName;
		kept.businessName ??= dropped.businessName;
		kept.ownName ??= dropped.ownName;
		for (const [jid, person] of this.people) {
			if (person === dropped) this.people.set(jid, kept);
		}

		this.onMerge({kept: kept.id, dropped: dropped.id});
	}
}
