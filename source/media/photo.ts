import {Buffer} from 'node:buffer';
import {once} from 'node:events';
import {Worker} from 'node:worker_threads';
import {Jimp} from 'jimp';
import {findAppFile} from '../utils/app-files.js';

export type PhotoQuality = 'standard' | 'full';

/** A photo ready to be sent, always a JPEG */
export type Photo = {
	readonly kind: 'photo';
	readonly quality?: PhotoQuality;
	readonly data: Uint8Array;
	/** The same, small, to show it here: the whole one takes long to draw */
	readonly preview: Uint8Array;
	readonly width: number;
	readonly height: number;
	/** The same if it is sent again, for the service to see that it is not another */
	readonly sendingId: string;
};

// Enough to read the text of a screenshot
const MAX_SIDE = 2048;
/** As wide as the thumbnails of the services */
export const PREVIEW_WIDTH = 480;
const WHITE = 0xff_ff_ff_ff;

/** A number nothing else has, which grows with the time */
export const makeSendingId = () =>
	(
		(BigInt(Date.now()) << 22n) |
		BigInt(Math.floor(Math.random() * 4_194_304))
	).toString();

/**
 * Turns a picture into what every service accepts. Drawing it again also leaves out
 * what cameras write inside the file, such as the place it was taken.
 */
export async function preparePhoto(
	file: Uint8Array,
	quality: PhotoQuality = 'standard',
): Promise<Photo> {
	let image;
	try {
		image = await Jimp.read(Buffer.from(file));
	} catch (error) {
		throw new Error(
			'This picture cannot be read. Open it in another program, copy it from there and paste again',
			{
				cause: error,
			},
		);
	}

	if (
		quality === 'standard' &&
		Math.max(image.width, image.height) > MAX_SIDE
	) {
		image.scaleToFit({w: MAX_SIDE, h: MAX_SIDE});
	}

	// JPEG has no transparency: without this it turns black
	const {width, height} = image;
	const page = new Jimp({width, height, color: WHITE});
	page.composite(image, 0, 0);
	const data = await page.getBuffer('image/jpeg', {
		quality: quality === 'full' ? 96 : 90,
	});
	if (width > PREVIEW_WIDTH) page.resize({w: PREVIEW_WIDTH});
	return {
		kind: 'photo',
		quality,
		data,
		preview: await page.getBuffer('image/jpeg', {quality: 80}),
		width,
		height,
		sendingId: makeSendingId(),
	};
}

// The preview follows a draft even when a failed send gets a new sending id.
// Never pass the original (including camera metadata) to a connector.
const originals = new WeakMap<Uint8Array, Uint8Array>();

export async function changePhotoQuality(
	photo: Photo,
	quality: PhotoQuality,
): Promise<Photo> {
	const file = originals.get(photo.preview);
	if (!file) throw new Error('Attach the photo again to change its quality');
	return preparePhotoApart(file, quality);
}

/**
 * Prepares a photo without stopping the app: a big one takes a second or two,
 * and meanwhile no key would be read.
 */
export async function preparePhotoApart(
	file: Uint8Array,
	quality: PhotoQuality = 'standard',
): Promise<Photo> {
	const worker = new Worker(findAppFile('media/photo-worker'), {
		workerData: {file, quality},
	});
	try {
		// What goes wrong there is thrown here
		const [photo] = (await once(worker, 'message')) as [Photo];
		originals.set(photo.preview, file);
		return photo;
	} finally {
		void worker.terminate();
	}
}
