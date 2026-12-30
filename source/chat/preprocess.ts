import {fileTypeFromFile} from 'file-type';
import {normalizeDroppedPath, resolveUserPath} from '../utils/path-utils.js';
import {readPhoto, type Photo} from '../media/photo.js';

export const onePhotoMessage =
	'One photo at a time: take the path of the other one out of the text';

// #path, #"path with spaces" or #'path with spaces', but not the part of a web
// address after its #
const FILE_TAG =
	/(?<=^|[\s(])#(?:"([^"#]*[./~][^"#]*)"|'([^'#]*[./~][^'#]*)'|([^\s#"']*[./~][^\s#"']*))/g;

type NamedFile = {
	/** Where its name is in the text, with the # */
	readonly start: number;
	readonly end: number;
	readonly filePath: string;
	readonly isPhoto: boolean;
};

/** The files named in a text that are really there. */
async function findFiles(text: string): Promise<NamedFile[]> {
	const files = await Promise.all(
		[...text.matchAll(FILE_TAG)].map(
			async ({index, 0: tag, 1: inDouble, 2: inSingle, 3: plain = ''}) => {
				// What comes after a path in a sentence is not part of it
				const name = inDouble ?? inSingle ?? plain.replace(/[)>.,!?]+$/, '');
				const filePath = resolveUserPath(name);
				try {
					const type = await fileTypeFromFile(filePath);
					const isPhoto = type?.mime.startsWith('image/') ?? false;
					return {start: index, end: index + tag.length, filePath, isPhoto};
				} catch {
					// Only a # in a text
					return undefined;
				}
			},
		),
	);
	return files.filter(file => file !== undefined);
}

/** Whether sending this text would send a photo from a file. */
export async function hasPhotoPath(text: string): Promise<boolean> {
	const files = await findFiles(await normalizeDroppedPath(text));
	return files.some(({isPhoto}) => isPhoto);
}

/**
 * Finds the photo named in a text, still without sending it, and the text that
 * goes after it. No other file is read: a text can come from anywhere.
 */
export async function prepareText(
	text: string,
): Promise<{photo?: Photo; rest: string}> {
	// A text that is only the path of a file is that file, dropped here
	const written = await normalizeDroppedPath(text);
	const [file, ...others] = await findFiles(written);
	if (!file) return {rest: written.trim()};
	if ([file, ...others].some(({isPhoto}) => !isPhoto)) {
		throw new Error('With # only photos can be sent, and videos with :upload');
	}

	if (others.length > 0) throw new Error(onePhotoMessage);

	const photo = await readPhoto(file.filePath);
	// Not with two spaces where it was
	const end = written.slice(file.end).replace(/^ /, '');
	return {photo, rest: `${written.slice(0, file.start)}${end}`.trim()};
}
