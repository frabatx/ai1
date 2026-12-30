import {fileTypeFromFile} from 'file-type';
import {normalizeDroppedPath, resolveUserPath} from '../utils/path-utils.js';
import {getEmojiByName} from '../utils/emoji.js';
import {readPhoto} from '../media/photo.js';
import type {Connector} from './connector.js';

type PreprocessContext = {
	readonly connector: Pick<Connector, 'sendPhoto'>;
	readonly threadId: string;
	/** Whether the text goes with a photo of its own, the only one allowed */
	readonly hasPhoto?: boolean;
	/** Called after each photo, with the text still to be sent */
	readonly onPhotoSent?: (rest: string) => void;
};

export const onePhotoMessage =
	'One photo at a time: take the path of the other one out of the text';

/** Replaces :emoji_name: with actual emojis. */
const expandEmojis = (text: string) =>
	text.replaceAll(
		/:(\w+):/g,
		(tag, emojiName: string) => getEmojiByName(emojiName) ?? tag,
	);

// #path, #"path with spaces" or #'path with spaces', but not the part of a web
// address after its #
const FILE_TAG =
	/(?<=^|[\s(])#(?:"([^"#]*[./~][^"#]*)"|'([^'#]*[./~][^'#]*)'|([^\s#"']*[./~][^\s#"']*))/g;

type NamedFile = {
	readonly tag: string;
	readonly filePath: string;
	readonly isPhoto: boolean;
};

/** The files named in a text that are really there. */
async function findFiles(text: string): Promise<NamedFile[]> {
	const files = await Promise.all(
		[...text.matchAll(FILE_TAG)].map(
			async ([tag, inDouble, inSingle, plain = '']) => {
				// What comes after a path in a sentence is not part of it
				const name = inDouble ?? inSingle ?? plain.replace(/[)>.,!?]+$/, '');
				const filePath = resolveUserPath(name);
				try {
					const type = await fileTypeFromFile(filePath);
					const isPhoto = type?.mime.startsWith('image/') ?? false;
					return {tag, filePath, isPhoto};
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
 * Sends the photos named in a text, and returns the rest of it, with the emojis
 * in place of their names. No other file is read: a text can come from anywhere.
 */
export async function preprocessMessage(
	text: string,
	{connector, threadId, hasPhoto, onPhotoSent}: PreprocessContext,
): Promise<string> {
	// A text that is only the path of a file is that file, dropped here
	let rest = await normalizeDroppedPath(text);
	const files = await findFiles(rest);
	if (files.some(({isPhoto}) => !isPhoto)) {
		throw new Error('With # only photos can be sent, and videos with :upload');
	}

	// It would stay in the chat, whatever was chosen for the other one
	if (hasPhoto && files.length > 0) throw new Error(onePhotoMessage);

	for (const {tag, filePath} of files) {
		// eslint-disable-next-line no-await-in-loop -- in the order they are written
		const photo = await readPhoto(filePath);
		// eslint-disable-next-line no-await-in-loop -- in the order they are written
		await connector.sendPhoto(threadId, photo, 'keep');
		// Not with two spaces where it was
		const isSpaced = rest.includes(`${tag} `);
		rest = rest.replace(isSpaced ? `${tag} ` : tag, () => '');
		onPhotoSent?.(rest.trim());
	}

	return expandEmojis(rest).trim();
}
