import {expandEmojis} from '../utils/emoji.js';
import type {User} from './types.js';

/** Only a choice in the menu names a person. Positions are UTF-16 offsets,
 * as in JavaScript strings and Telegram entities. */
export type Mention = {
	readonly userId: string;
	readonly offset: number;
	readonly length: number;
};

type TextWithMentions = {
	readonly text: string;
	readonly mentions?: readonly Mention[];
};

const word = /[\p{L}\p{M}\p{N}_]/u;

/** Keep selections on either side of one edit. Editing the name itself
 * turns it back into plain text, even when two people have the same name. */
export function editMentions(
	{mentions, text}: TextWithMentions,
	value: string,
	cursor: number,
	added?: Mention,
): readonly Mention[] | undefined {
	if (!mentions?.length) return added && [added];
	const shift = value.length - text.length;
	const start = cursor - Math.max(shift, 0);
	const end = cursor - shift;
	const kept: Mention[] = [];
	for (const mention of mentions) {
		const {offset, length} = mention;
		if (offset < end && offset + length > start) continue;
		const next = offset >= end ? offset + shift : offset;
		if (
			added &&
			next < added.offset + added.length &&
			next + length > added.offset
		)
			continue;
		if (
			value.slice(next, next + length) !== text.slice(offset, offset + length)
		)
			continue;
		if (
			word.test(value[next - 1] ?? '') ||
			word.test(value[next + length] ?? '')
		)
			continue;
		kept.push({...mention, offset: next});
	}

	if (added) kept.push(added);
	return kept.length > 0 ? kept.sort((a, b) => a.offset - b.offset) : undefined;
}

/** Trimmed text, possibly without the leading command or escaped colon. */
export function sliceMentions(
	draft: TextWithMentions,
	text: string,
): readonly Mention[] | undefined {
	const start = draft.text.lastIndexOf(text);
	if (start === -1 || !text) return undefined;
	return draft.mentions
		?.filter(
			({offset, length}) =>
				offset >= start && offset + length <= start + text.length,
		)
		.map(mention => ({...mention, offset: mention.offset - start}));
}

/** Expand only words outside a tag and keep the offsets in the resulting text. */
export function expandText(
	text: string,
	mentions?: readonly Mention[],
): TextWithMentions {
	if (!mentions?.length) return {text: expandEmojis(text)};
	let result = '';
	let from = 0;
	const moved = mentions.map(mention => {
		const {offset, length} = mention;
		result += expandEmojis(text.slice(from, offset));
		const next = result.length;
		from = offset + length;
		result += text.slice(offset, from);
		return {...mention, offset: next};
	});
	return {text: result + expandEmojis(text.slice(from)), mentions: moved};
}

export function suggestMentions(users: readonly User[], query: string) {
	const seen = new Set<string>();
	const counts = new Map<string, number>();
	const choices = [];
	for (const {id, username, fullName} of users) {
		const name = username.replaceAll(/\s+/g, ' ').trim();
		if (!id || !name || seen.has(id)) continue;
		seen.add(id);
		const tag = '@' + name;
		const label =
			fullName && fullName !== username ? `${tag} · ${fullName}` : tag;
		if (!label.toLowerCase().includes(query.toLowerCase())) continue;
		const count = (counts.get(label) ?? 0) + 1;
		counts.set(label, count);
		choices.push({
			userId: id,
			tag,
			label: count > 1 ? `${label} (${count})` : label,
		});
	}

	return choices;
}
