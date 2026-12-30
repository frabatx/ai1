import fs from 'node:fs/promises';
import path from 'node:path';
import {fileTypeFromFile} from 'file-type';
import type {InstagramClient} from '../client.js';
import {normalizeDroppedPath, resolveUserPath} from './path-utils.js';
import {getEmojiByName} from './emoji.js';
import {createContextualLogger} from './logger.js';

const logger = createContextualLogger('preprocessMessage');

type PreprocessContext = {
	readonly client: InstagramClient;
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

/**
 * The files named in a message, as #<path>.
 * Supports: #"path with spaces", #'path with spaces', #/unquoted/path
 */
function findFiles(text: string): Array<{tag: string; filePath: string}> {
	const filePathRegex =
		/(#"([^#"]*[./~][^#"]*)")|(#'([^#']*[./~][^#']*)')|(#([^\s#]*[./~][^\s#]*))/g;
	return [...text.matchAll(filePathRegex)]
		.map(([tag]) => ({
			tag,
			name: tag
				.slice(1)
				.replaceAll(/^["'(<]+/g, '')
				.replaceAll(/[)"'>.,!?]*$/g, ''),
		}))
		.filter(({name}) => name.length > 0)
		.map(({tag, name}) => ({tag, filePath: resolveUserPath(name)}));
}

/** Whether sending this text would send a photo from a file. */
export async function hasPhotoPath(text: string): Promise<boolean> {
	const files = findFiles(expandEmojis(await normalizeDroppedPath(text)));
	const types = await Promise.all(
		files.map(async ({filePath}) =>
			fileTypeFromFile(filePath).catch(() => undefined),
		),
	);
	return types.some(type => type?.mime.startsWith('image/'));
}

/**
 * Preprocesses a message to handle special syntax for file embedding and emojis.
 * @param text The raw message text.
 * @param context The context containing the client and thread ID.
 * @returns The processed message text to be sent.
 */
export async function preprocessMessage(
	text: string,
	context: PreprocessContext,
): Promise<string> {
	// A message that is only a drag-and-dropped file path becomes #"path".
	// 1. Emoji Handling
	let processedText = expandEmojis(await normalizeDroppedPath(text));
	const textContents: string[] = [];

	// 2. File Path Handling: Find #<path> patterns with file indicators.
	for (const {tag, filePath: absolutePath} of findFiles(processedText)) {
		let imagePath: string | undefined;

		try {
			// eslint-disable-next-line no-await-in-loop
			const fileType = await fileTypeFromFile(absolutePath);
			logger.debug(
				`Processing file: ${absolutePath}, type: ${fileType?.mime ?? 'text'}`,
			);

			if (fileType?.mime.startsWith('image/')) {
				// It's an image: upload it below and remove the tag from the text
				imagePath = absolutePath;
			} else {
				// Assume it could be a text file if not identified as a known binary type that isn't an image.
				// We'll read it and check for binary content.
				// eslint-disable-next-line no-await-in-loop
				const content = await fs.readFile(absolutePath, 'utf8');

				// Simple check for binary content by looking for the null character.
				if (content.includes('\u0000')) {
					// This is likely a binary file we don't handle, so do nothing.
					continue;
				}

				// It's a text file. Queue its content for appending.
				// The @<path> tag will be preserved in the main message body.
				const formattedContent = `\n--- ${path.basename(
					absolutePath,
				)} ---\n${content}`;
				textContents.push(formattedContent);
				logger.info(`Embedded text file: ${path.basename(absolutePath)}`);
			}
		} catch (error) {
			// If any file operation fails (e.g., file not found, permission denied),
			// leave the @<path> in the message as-is for the user to see the error.
			const errorMessage =
				error instanceof Error ? error.message : 'Unknown error';
			logger.warn(`Failed to process file ${absolutePath}: ${errorMessage}`);
		}

		if (imagePath) {
			// It would stay in the chat, whatever was chosen for the other one
			if (context.hasPhoto) throw new Error(onePhotoMessage);
			// Not caught: a failed upload must not send the path as a message
			// eslint-disable-next-line no-await-in-loop
			await context.client.sendPhoto(context.threadId, imagePath);
			logger.info(`Uploaded image: ${path.basename(imagePath)}`);
			processedText = processedText.replace(tag, ''); // Remove the #<path> part
			context.onPhotoSent?.(processedText.trim());
		}
	}

	// 3. Append all collected text file contents at the very end
	if (textContents.length > 0) {
		processedText += textContents.join('');
	}

	return processedText.trim();
}
