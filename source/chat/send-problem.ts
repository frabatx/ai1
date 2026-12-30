import {getErrorText} from '../utils/error-text.js';

/**
 * Something may have been sent without anyone saying so: only who looks at the
 * chat can tell.
 */
export class UncertainSendError extends Error {
	override name = 'UncertainSendError';

	/** @param what - Such as "The photo" */
	constructor(what: string, options?: ErrorOptions) {
		super(
			`${what} may have been sent: check the chat before trying again`,
			options,
		);
	}
}

export const isUncertain = (error: unknown): boolean =>
	error instanceof UncertainSendError;

/** What to tell about something that did not arrive, or perhaps did. */
export const describeSendProblem = (what: string, error: unknown): string =>
	isUncertain(error) ? getErrorText(error) : `${what}: ${getErrorText(error)}`;
