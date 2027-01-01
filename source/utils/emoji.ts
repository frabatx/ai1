import emojiData from 'unicode-emoji-json/data-by-emoji.json' with {type: 'json'};
import EmojiNameMap from 'emoji-name-map';
import Fuse from 'fuse.js';
import {expandEmoticons} from './emoticons.js';
import {splitCharacters} from './text-utils.js';

const byName = new Map<string, string>();
const bySymbol = new Map<string, string>();
const normalize = (name: string) =>
	name === '-1' ? name : name.toLowerCase().replaceAll('-', '_');
const symbolKey = (emoji: string) => emoji.replaceAll('\uFE0F', '');

function add(alias: string, emoji: string) {
	const name = normalize(alias);
	if (!/^[\w+-]+$/.test(name) || byName.has(name)) return;
	byName.set(name, emoji);
	const key = symbolKey(emoji);
	if (!bySymbol.has(key)) bySymbol.set(key, name);
}

// Keep the familiar short names first, e.g. :heart: and :smile:.
for (const [name, emoji] of Object.entries(EmojiNameMap.emoji))
	add(name, emoji);
for (const [emoji, {slug}] of Object.entries(emojiData)) add(slug, emoji);
add('thumbsup', '👍');
add('thumbsdown', '👎');

const names = new Fuse([...byName.keys()], {
	threshold: 0.3,
	includeScore: true,
});

export const getEmojiByName = (name: string) => byName.get(normalize(name));

/** Approximate matches belong in the picker. Never guess what to send. */
export function suggestEmoji(query: string) {
	const matches = names.search(normalize(query), {limit: 40});
	matches.sort((a, b) => a.score! - b.score! || a.item.length - b.item.length);
	const choices = new Map<string, string>();
	for (const {item} of matches) {
		const emoji = byName.get(item)!;
		if (!choices.has(emoji)) choices.set(emoji, item);
		if (choices.size === 8) break;
	}

	return [...choices].map(([emoji, name]) => ({emoji, name}));
}

export function startsWithEmojiName(text: string): boolean {
	const name = /^:([\w+-]+):/.exec(text)?.[1];
	return Boolean(name && getEmojiByName(name));
}

export const expandEmojis = (text: string): string =>
	expandEmoticons(text).replaceAll(
		/:([\w+-]+):/g,
		(tag, name: string) => getEmojiByName(name) ?? tag,
	);

/** For terminals missing emoji fonts. Keep joined symbols together, and
 * don't turn text characters like ordinary digits into emoji. */
export function emojiNames(text: string): string {
	if (
		!/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3\p{Emoji_Modifier}]/u.test(
			text,
		)
	)
		return text;
	return splitCharacters(text)
		.map(({segment}) => {
			const key = symbolKey(segment);
			const name = bySymbol.get(key);
			if (name) return `:${name}:`;
			const toned = bySymbol.get(key.replaceAll(/\p{Emoji_Modifier}/gu, ''));
			if (toned) return `:${toned}:`;
			return /\p{Emoji_Presentation}/u.test(segment) ? ':emoji:' : segment;
		})
		.join('');
}
