import {Buffer} from 'node:buffer';
import {Jimp} from 'jimp';

/** How long the other person can see a photo, as in the Instagram app */
export type PhotoView = 'keep' | 'once' | 'replayable';

export const PHOTO_VIEWS: ReadonlyArray<{view: PhotoView; label: string}> = [
	{view: 'keep', label: 'Keep in chat'},
	{view: 'once', label: 'View once'},
	{view: 'replayable', label: 'Allow replay'},
];

/** A photo ready to be sent, always a JPEG */
export type Photo = {
	readonly data: Uint8Array;
	readonly width: number;
	readonly height: number;
	/** The same if it is sent again, for Instagram to see that it is not another */
	readonly sendingId: string;
};

// Enough to read the text of a screenshot
const MAX_SIDE = 2048;
const WHITE = 0xff_ff_ff_ff;

/** The number the official app gives to what it sends, based on the time */
export const makeSendingId = () =>
	(
		(BigInt(Date.now()) << 22n) |
		BigInt(Math.floor(Math.random() * 4_194_304))
	).toString();

/**
 * Turns a picture into what Instagram accepts. Drawing it again also leaves out
 * what cameras write inside the file, such as the place it was taken.
 */
export async function preparePhoto(file: Uint8Array): Promise<Photo> {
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

	if (Math.max(image.width, image.height) > MAX_SIDE) {
		image.scaleToFit({w: MAX_SIDE, h: MAX_SIDE});
	}

	// JPEG has no transparency: without this it turns black
	const {width, height} = image;
	const page = new Jimp({width, height, color: WHITE});
	page.composite(image, 0, 0);
	return {
		data: await page.getBuffer('image/jpeg', {quality: 90}),
		width,
		height,
		sendingId: makeSendingId(),
	};
}
