import {fileTypeFromFile} from 'file-type';
import {findDroppedFiles, resolveUserPath} from '../utils/path-utils.js';
import {getMediaKind, notMediaMessage} from '../media/to-send.js';
import {editMentions, sliceMentions, type Mention} from './mentions.js';

// #path, #"path with spaces" or #'path with spaces', but not the part of a web
// address after its #
const FILE_TAG =
	/(?<=^|[\s(])#(?:"([^"#]*[./~][^"#]*)"|'([^'#]*[./~][^'#]*)'|([^\s#"']*[./~][^\s#"']*))/g;

type NamedFile = {
	/** Where its name is in the text, with the # */
	readonly start: number;
	readonly end: number;
	readonly filePath: string;
};

/** Whether a file is there. One that cannot be sent is refused. */
async function isMedia(filePath: string): Promise<boolean> {
	let type;
	try {
		type = await fileTypeFromFile(filePath);
	} catch {
		return false;
	}

	if (!getMediaKind(type?.mime)) throw new Error(notMediaMessage);
	return true;
}

/** The files named in a text that are really there. */
async function findFiles(
	text: string,
	mentions: readonly Mention[],
): Promise<NamedFile[]> {
	const files = await Promise.all(
		[...text.matchAll(FILE_TAG)].map(
			async ({index, 0: tag, 1: inDouble, 2: inSingle, 3: plain = ''}) => {
				// A contact's display name is never a request to attach a local file.
				if (
					mentions.some(
						({offset, length}) =>
							index < offset + length && index + tag.length > offset,
					)
				)
					return undefined;
				// What comes after a path in a sentence is not part of it
				const name = inDouble ?? inSingle ?? plain.replace(/[)>.,!?]+$/, '');
				const filePath = resolveUserPath(name);
				// If not, it is only a # in a text
				return (await isMedia(filePath))
					? {start: index, end: index + tag.length, filePath}
					: undefined;
			},
		),
	);
	return files.filter(file => file !== undefined);
}

/**
 * Finds the photos and videos named in a text, still without reading them, and
 * the text that goes after them. No other file can be sent: a text can come
 * from anywhere.
 */
export async function findMedia(
	text: string,
	mentions: readonly Mention[] | undefined = [],
): Promise<{paths: string[]; rest: string; mentions?: readonly Mention[]}> {
	const dropped =
		mentions.length > 0 ? undefined : await findDroppedFiles(text);
	if (dropped) {
		await Promise.all(dropped.map(async filePath => isMedia(filePath)));
		return {paths: dropped, rest: ''};
	}

	const files = await findFiles(text, mentions);
	let rest = text;
	let tags: readonly Mention[] | undefined = mentions;
	for (const {start, end} of files.toReversed()) {
		// Not with two spaces where it was
		const next = `${rest.slice(0, start)}${rest.slice(end).replace(/^ /, '')}`;
		tags = editMentions({text: rest, mentions: tags}, next, start);
		rest = next;
	}

	const trimmed = rest.trim();
	return {
		paths: files.map(({filePath}) => filePath),
		rest: trimmed,
		...(tags?.length && {
			mentions: sliceMentions({text: rest, mentions: tags}, trimmed),
		}),
	};
}
