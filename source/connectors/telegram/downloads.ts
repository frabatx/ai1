import {FileLocation, tl} from '@mtcute/core';
import {downloadAsIterable} from '@mtcute/core/methods.js';
import {startDownload, type MediaDownload} from '../../media/media-download.js';
import {explain} from './errors.js';
import type {FileToGet} from './media-parser.js';
import {toThreadId} from './message-parser.js';
import {askMessages, type Access} from './requests.js';

/** The permission to get a file lasts some hours, and comes with its message */
const isExpired = (error: unknown): boolean =>
	tl.RpcError.is(error) && error.text.startsWith('FILE_REFERENCE_');

/** Asks again for the message that has a file, to be allowed to get it. */
async function askAgain(
	access: Access,
	ref: string,
): Promise<FileToGet | undefined> {
	const messageId = ref.slice(0, ref.indexOf('#'));
	const messages = await askMessages(access, toThreadId(messageId), [
		messageId,
	]);
	return messages.length > 0 ? access.memory.getFile(ref) : undefined;
}

/** Only through the connection to Telegram: never from an address on the web. */
async function* getPieces(
	access: Access,
	ref: string,
	signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
	const {library, connection, memory} = access;
	let hasStarted = false;
	const known = memory.getFile(ref);
	try {
		connection.assertUp();
		for (const isLastTry of [false, true]) {
			const file =
				// eslint-disable-next-line no-await-in-loop -- the second only if the first is not enough
				known && !isLastTry ? known : await askAgain(access, ref);
			if (!file) throw new Error('It is no longer there');
			const {location, size, dcId} = file;
			const pieces = downloadAsIterable(
				library,
				new FileLocation(location, size, dcId),
				{abortSignal: signal, fileSize: size},
			);
			try {
				// eslint-disable-next-line no-await-in-loop -- as above
				for await (const piece of pieces) {
					hasStarted = true;
					yield piece;
				}

				return;
			} catch (error) {
				if (hasStarted || isLastTry || !isExpired(error)) throw error;
			}
		}
	} catch (error) {
		throw explain(error);
	}
}

export const downloadFile = (access: Access, ref: string): MediaDownload =>
	startDownload(signal => getPieces(access, ref, signal));
