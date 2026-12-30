import util from 'node:util';
import debug from 'debug';
import {createContextualLogger} from '../../utils/logger.js';
import {describeEndpoint} from './shape.js';

const logger = createContextualLogger('instagram-private-api');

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

	// A reason is a code. Anything else can be about someone
	const reason = /"message":"([a-z]+(?:_[a-z]+)+)"/.exec(answer)?.[1];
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
