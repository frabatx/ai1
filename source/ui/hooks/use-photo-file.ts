import {Buffer} from 'node:buffer';
import {useEffect, useState} from 'react';
import type {Connector} from '../../chat/connector.js';
import type {MediaFile} from '../../chat/types.js';
import {isOwnRef} from '../../chat/chat-updates.js';
import {readAll} from '../../media/media-download.js';
import {getErrorText} from '../../utils/error-text.js';
import {remember} from '../../utils/remember.js';
import {useConnector} from '../context/connector-context.js';

// The thumbnails of a few chats, or a dozen photos seen whole
const MAX_PHOTOS = 150;
const MAX_BYTES = 200 * 1024 * 1024;

// eslint-disable-next-line @typescript-eslint/no-restricted-types -- what the picture component takes
type PhotoData = Buffer;

/** Only in memory, for as long as the app is open */
const photosByConnector = new WeakMap<Connector, Map<string, PhotoData>>();

function getPhotos(connector: Connector): Map<string, PhotoData> {
	const known = photosByConnector.get(connector);
	if (known) return known;
	const photos = new Map<string, PhotoData>();
	photosByConnector.set(connector, photos);
	return photos;
}

/** Keeps a photo, forgetting the oldest ones when they take too much memory. */
export function keepPhoto(
	connector: Connector,
	ref: string,
	data: PhotoData,
): void {
	const photos = getPhotos(connector);
	remember(photos, ref, data, MAX_PHOTOS);
	let size = 0;
	for (const {length} of photos.values()) size += length;
	for (const [oldest, {length}] of photos) {
		if (size <= MAX_BYTES) return;
		photos.delete(oldest);
		size -= length;
	}
}

type PhotoFile = {
	/** Missing until the whole photo is here */
	readonly data?: PhotoData;
	readonly problem?: string;
};

/** The content of a photo: who shows it again finds it already here. */
export function usePhotoFile(file: MediaFile | undefined): PhotoFile {
	const connector = useConnector();
	const photos = getPhotos(connector);
	const ref = file?.ref;
	const [loaded, setLoaded] = useState<PhotoFile & {ref?: string}>({});

	useEffect(() => {
		// What was sent from here is nowhere else
		if (ref === undefined || photos.has(ref) || isOwnRef(ref)) return;

		let isCurrent = true;
		const download = connector.download({ref});
		const load = async () => {
			try {
				const data = Buffer.from(await readAll(download));
				keepPhoto(connector, ref, data);
				if (isCurrent) setLoaded({ref, data});
			} catch (error) {
				if (isCurrent) setLoaded({ref, problem: getErrorText(error)});
			}
		};

		void load();
		return () => {
			isCurrent = false;
			download.stop();
		};
	}, [connector, photos, ref]);

	if (ref === undefined) return {};
	// Someone else may have loaded it after a failure here
	const data = photos.get(ref);
	if (data) return {data};
	return loaded.ref === ref ? loaded : {};
}
