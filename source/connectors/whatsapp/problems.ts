import {UncertainSendError} from '../../chat/send-problem.js';
import type {DropCode, EndCode, ProblemCode} from './protocol.js';

const loginHint = 'quit and run "ai1 login whatsapp"';

const problemTexts: Readonly<Record<ProblemCode, string>> = {
	'not-connected': 'Not connected to WhatsApp: try again in a moment',
	'not-told': 'WhatsApp did not answer',
	uncertain: 'It may have been sent',
	refused: 'WhatsApp refused it',
	restricted:
		'WhatsApp does not let this number write to new people for now: the phone says until when',
	unclear:
		'Not sent: this number may be of someone else now, and it is not clear who would get it. Write to them from your phone',
	'phone-silent':
		'These messages are only on your phone, and it did not answer: check that it is on and connected, then open the chat again',
	gone: 'This message is no longer here: open the chat again',
	'media-gone':
		'WhatsApp no longer has it: open it on your phone, if it is still there',
	blocked:
		'Blocked: who answered did not prove to be WhatsApp. Something may be in the middle, such as a company proxy, an antivirus or a public Wi-Fi',
	failed: 'Something went wrong with WhatsApp',
};

/** Something the process that talks to WhatsApp could not do. */
export class WhatsAppError extends Error {
	override name = 'WhatsAppError';
	readonly reason: ProblemCode;
	/** For the screen to try again, and to say it as for every other service */
	readonly code?: string;

	constructor(reason: ProblemCode) {
		super(problemTexts[reason]);
		this.reason = reason;
		if (reason === 'not-connected' || reason === 'not-told') {
			this.code = 'ECONNABORTED';
		}
	}
}

/** @param what - What was being sent, such as "The photo" */
export const toSendError = (what: string, error: unknown): unknown =>
	error instanceof WhatsAppError && error.reason === 'uncertain'
		? new UncertainSendError(what, {cause: error})
		: error;

/** Why the live connection dropped: it opens again on its own. */
export const dropTexts: Readonly<Record<DropCode, string>> = {
	interrupted: 'The connection with WhatsApp was interrupted',
	offline: 'No connection with WhatsApp: is the network or the VPN down?',
	blocked: problemTexts.blocked,
};

/** Why it does not open again until the user does something. */
export const endTexts: Readonly<Record<EndCode, string>> = {
	'logged-out': `WhatsApp is no longer linked to this computer: ${loginHint}`,
	banned:
		'WhatsApp blocked this number, or no longer accepts this computer: open WhatsApp on your phone to know more',
	replaced:
		'WhatsApp was opened somewhere else with the keys of this computer: close it there, then reconnect',
	outdated:
		'WhatsApp no longer accepts this version of the app: look for a newer one',
	'not-saved':
		'The keys of WhatsApp could not be saved, and going on would lose messages: check the space on the disk, then open the app again',
	broken:
		'The part of the app that talks to WhatsApp keeps stopping: reconnect to try again, and look for a newer version if it goes on',
};

export const stoppedText =
	'The part of the app that talks to WhatsApp stopped: it is starting again';
