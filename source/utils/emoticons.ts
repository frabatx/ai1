const symbols = new Map([
	['<3', '❤️'],
	['</3', '💔'],
	[':)', '🙂'],
	[':(', '🙁'],
	[';)', '😉'],
	[':D', '😄'],
	[':P', '😛'],
	[':p', '😛'],
	[':O', '😮'],
	[':*', '😘'],
	[":'(", '😢'],
	['xD', '😆'],
]);

// Match whole runs such as <3<3, keeping URLs, times, decimals and code intact.
const face = /<\/?3|:-?[)(DPpO*]|;-?\)|:'\(|xD/gu;
const runs = new RegExp(
	'`[^`]*`|' +
		String.raw`(?<=^|[\s([{])(?:${face.source})+(?=$|[\s!?…;)\]}'"»]|[.,](?!\d))`,
	'gu',
);

export function* emoticons(text: string) {
	if (!/[<:;x]/.test(text)) return;
	for (const {0: run, index} of text.matchAll(runs)) {
		if (run.startsWith('`')) continue;
		for (const {0: token, index: within} of run.matchAll(face)) {
			const emoji = symbols.get(token.replace('-', ''));
			if (emoji) yield {offset: index + within, length: token.length, emoji};
		}
	}
}

export const startsWithEmoticon = (text: string): boolean =>
	emoticons(text).next().value?.offset === 0;

export function expandEmoticons(text: string): string {
	let result = '';
	let from = 0;
	for (const {offset, length, emoji} of emoticons(text)) {
		result += text.slice(from, offset) + emoji;
		from = offset + length;
	}

	return from === 0 ? text : result + text.slice(from);
}
