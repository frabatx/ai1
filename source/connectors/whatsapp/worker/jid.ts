import type {WAMessageKey} from 'baileys';
import type {Maybe} from './maybe.js';

// How WhatsApp calls people and groups: `<user>@<server>`, with the number of
// the device in between for those who have more than one

const PHONE = 's.whatsapp.net';
const HIDDEN = 'lid';
const GROUP = 'g.us';
/** The same servers under other names */
const ALIASES: Readonly<Record<string, string>> = {
	'c.us': PHONE,
	hosted: PHONE,
	'hosted.lid': HIDDEN,
};

/** The person or the group, whichever device they use. */
export function normalizeJid(jid: Maybe<string>): string {
	const [user = '', server = ''] = (jid ?? '').split('@');
	const [name = ''] = user.split(/[:_]/);
	return name && server ? `${name}@${ALIASES[server] ?? server}` : '';
}

const isOf = (server: string) => (jid: string) => jid.endsWith(`@${server}`);
/** With their phone number */
export const isPhoneJid = isOf(PHONE);
/** Without it: WhatsApp calls people this way where the number is private */
export const isHiddenJid = isOf(HIDDEN);
export const isGroupJid = isOf(GROUP);

/** A number can have belonged to two people. The hidden id settles it. */
export function historyAddress(key: WAMessageKey): Maybe<string> {
	const other = normalizeJid(key.remoteJidAlt);
	return isHiddenJid(other) ? other : key.remoteJid;
}

/** Statuses, channels, lists and calls are not chats. */
export const isChatJid = (jid: string): boolean =>
	isPhoneJid(jid) || isHiddenJid(jid) || isGroupJid(jid);

/** `+39...` for who is not among the contacts. */
export const toPhoneNumber = (jid: string): string =>
	`+${jid.slice(0, jid.indexOf('@'))}`;
