import process from 'node:process';
import util from 'node:util';
import debug from 'debug';
import {createContextualLogger} from '../../utils/logger.js';

const logger = createContextualLogger('instagram-private-api');

/**
 * Takes out of the messages of the libraries what Instagram answers: only its
 * reason is kept.
 */
export const hideAnswers = (text: string): string =>
	text.replace(/( failed: )(.+)$/s, (_, start: string, answer: string) => {
		const reason = /"message":"([^"]*)"/.exec(answer)?.[1];
		return `${start}${reason ?? '(answer not kept)'}`;
	});

/**
 * Puts in the logs of the app, and not on the screen, what the libraries say of
 * their requests. `DEBUG` chooses which ones, but never those with everything
 * people write to each other, and who is asking for it.
 */
export function captureLibraryLogs(names = process.env['DEBUG'] ?? 'ig:*') {
	debug.log = (...values: unknown[]) => {
		logger.debug(hideAnswers(util.format(...values)));
	};

	debug.enable(`${names},-ig:mqtt:*`);
}
