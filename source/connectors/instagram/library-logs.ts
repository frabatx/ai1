import util from 'node:util';
import debug from 'debug';
import {createContextualLogger} from '../../utils/logger.js';
import {describeEndpoint} from './shape.js';

const logger = createContextualLogger('instagram-private-api');

/** Why Instagram refuses something. Any other word can be about someone */
const KNOWN_REASONS = [
	'bad_password',
	'challenge_required',
	'checkpoint_required',
	'consent_required',
	'feedback_required',
	'login_required',
	'needs_upgrade',
	'rate_limit_error',
	'two_factor_required',
	'unsupported_version',
	'user_has_logged_out',
];

/**
 * Of what the library says, only what it asks for and why it was refused:
 * `GET /api/v1/direct_v2/threads/#/ failed: login_required`.
 */
export function describeRequest(text: string): string | undefined {
	const request = /Request(?:ing)? ([A-Z]+) (\S+)(?: failed: (.*))?/s.exec(
		text,
	);
	if (!request) return undefined;

	const [, method, address, answer] = request;
	const what = `${method} ${describeEndpoint(address!)}`;
	if (answer === undefined) return what;

	const reason = KNOWN_REASONS.find(word =>
		answer.includes(`"message":"${word}"`),
	);
	return `${what} failed: ${reason ?? '(answer not kept)'}`;
}

/** Puts in the logs of the app, and not on the screen, what the library asks. */
export function captureLibraryLogs() {
	debug.log = (...values: unknown[]) => {
		const request = describeRequest(util.format(...values));
		if (request) logger.debug(request);
	};

	// The others say everything people write to each other
	debug.enable('ig:request');
}
