import {Buffer} from 'node:buffer';
import type {IgApiClient} from 'instagram-private-api';
import {getErrorText} from './error-text.js';
import {makeSendingId, type Photo, type PhotoView} from './photo.js';
import {RequestLimitError} from './request-guard.js';
import {
	isUntrustedServerError,
	secureRequestOptions,
} from './secure-connections.js';

// How the upload server calls the photos that disappear
const DISAPPEARING_MODES = {once: '0', replayable: '1'} as const;

type Answer = {
	media_id?: string | number;
	payload?: {item_id?: string};
};

type Response = {
	statusCode: number;
	body: unknown;
};

/** A server can also say nothing, or answer with a page. */
const getAnswer = (body: unknown): Answer =>
	body && typeof body === 'object' ? body : {};

/**
 * Gives a photo to Instagram, still without sending it to anyone. The official
 * app does it now on a server of its own.
 *
 * @returns the number to send it with
 */
export async function uploadPhoto(
	ig: IgApiClient,
	{data, sendingId}: Photo,
	view: PhotoView,
): Promise<string> {
	const {state, request} = ig;
	// The number of the message, for a photo that disappears; the end is always new
	const start = view === 'keep' ? Date.now() : sendingId;
	const name = `${start}_0_${makeSendingId()}`;
	// Not `send`: this server refuses what the library adds to every request
	const {faultTolerantRequest} = request as unknown as {
		faultTolerantRequest: (options: unknown) => Promise<Response>;
	};
	const response = await faultTolerantRequest.call(request, {
		...secureRequestOptions,
		url: `https://rupload.facebook.com/messenger_image/${name}`,
		method: 'POST',
		body: Buffer.from(data),
		gzip: true,
		simple: false,
		resolveWithFullResponse: true,
		// Numbers this long don't fit in a JavaScript one
		transform: (request.constructor as unknown as {requestTransform: unknown})
			.requestTransform,
		headers: {
			Authorization: state.authorization,
			'User-Agent': state.appUserAgent,
			'Accept-Language': state.language.replace('_', '-'),
			'Accept-Encoding': 'gzip',
			'IG-Intended-User-ID': state.cookieUserId,
			'IG-U-DS-User-ID': state.cookieUserId,
			'X-FB-Friendly-Name': 'undefined:media-upload',
			'Content-Type': 'application/octet-stream',
			'Content-Length': data.byteLength,
			Offset: '0',
			'X-Entity-Name': name,
			'X-Entity-Length': data.byteLength,
			'X-Entity-Type': 'image/jpeg',
			image_type: 'FILE_ATTACHMENT',
			...(view === 'keep'
				? {'X-Instagram-Rupload-Params': '{"is_optimistic_upload":"true"}'}
				: {
						ephemeral_media_view_mode: DISAPPEARING_MODES[view],
						ig_raven_metadata: '{}',
					}),
		},
	});
	const {media_id: mediaId} = getAnswer(response.body);
	if (response.statusCode !== 200 || !mediaId) {
		// With the answer, which says if Instagram asked to slow down
		throw Object.assign(
			new Error(`Instagram did not take the photo (${response.statusCode})`),
			{response},
		);
	}

	return String(mediaId);
}

/**
 * Sends a photo already uploaded with the same `view`.
 *
 * @returns the id of the message
 */
export async function sendUploadedPhoto(
	ig: IgApiClient,
	threadId: string,
	attachmentId: string,
	{width, height, sendingId}: Photo,
	view: PhotoView,
): Promise<string> {
	const {state, request} = ig;
	const common = {
		attachment_fbid: attachmentId,
		client_context: sendingId,
		mutation_token: sendingId,
		device_id: state.deviceId,
		_uuid: state.uuid,
	};
	const {devicePayload} = state;
	const {body} = await (view === 'keep'
		? request.send<Answer>({
				url: '/api/v1/direct_v2/threads/broadcast/photo_attachment/',
				method: 'POST',
				form: {
					...common,
					action: 'send_item',
					thread_ids: `[${threadId}]`,
					send_attribution: 'inbox',
					is_duplicate_attachment: 'false',
					meta_gallery_media_info: '[]',
					allow_full_aspect_ratio: 'true',
					offline_threading_id: sendingId,
				},
			})
		: request.send<Answer>({
				url: '/api/v1/direct_v2/threads/broadcast/raven_attachment/',
				method: 'POST',
				form: {
					// The official app writes this word where a signature used to be
					signed_body: `SIGNATURE.${JSON.stringify({
						...common,
						_uid: state.cookieUserId,
						thread_ids: JSON.stringify([threadId]),
						view_mode: view,
						configure_mode: '2',
						source_type: '4',
						upload_id: sendingId,
						extra: {source_width: width, source_height: height},
						device: {
							...devicePayload,
							android_version: Number(devicePayload.android_version),
						},
					})}`,
				},
			}));

	const itemId = getAnswer(body).payload?.item_id;
	if (!itemId) throw new Error(uncertainMessage);
	return itemId;
}

/** The photo may have arrived: only who looks at the chat can tell */
export const uncertainMessage =
	'The photo may have been sent: check the chat before trying again';

export const isUncertain = (error: unknown): boolean =>
	getErrorText(error) === uncertainMessage;

const TIMED_OUT = 408;

/**
 * Tells a refusal from an answer that never came or makes no sense: after one
 * of these the photo may be there, or arrive later.
 */
export function explainLostAnswer(error: unknown): unknown {
	const isNeverSent =
		isUntrustedServerError(error) || error instanceof RequestLimitError;
	if (isNeverSent || isUncertain(error)) return error;

	const {statusCode = 0} =
		(error as {response?: {statusCode?: number}} | undefined)?.response ?? {};
	const isRefused =
		statusCode >= 400 && statusCode < 500 && statusCode !== TIMED_OUT;
	return isRefused ? error : new Error(uncertainMessage, {cause: error});
}

/** What to tell about something that did not arrive, or perhaps did. */
export const describeSendProblem = (what: string, error: unknown): string =>
	isUncertain(error) ? uncertainMessage : `${what}: ${getErrorText(error)}`;
