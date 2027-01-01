import {Buffer} from 'node:buffer';
import {useEffect, useState} from 'react';
import type {Hub} from '../../chat/hub.js';
import type {MediaFile} from '../../chat/types.js';
import {isOwnRef} from '../../chat/chat-updates.js';
import {readAll} from '../../media/media-download.js';
import {preparePreview} from '../../media/photo-preview.js';
import {getErrorText} from '../../utils/error-text.js';
import {remember} from '../../utils/remember.js';
import {useHub} from '../context/hub-context.js';

// The thumbnails of a few chats, or a dozen photos seen whole
const MAX_PHOTOS = 150;
const MAX_BYTES = 200 * 1024 * 1024;

// eslint-disable-next-line @typescript-eslint/no-restricted-types -- what the picture component takes
type PhotoData = Buffer;

/** Only in memory, for as long as the app is open */
const photosByHub = new WeakMap<Hub, Map<string, PhotoData>>();

function getPhotos(hub: Hub): Map<string, PhotoData> {
	const known = photosByHub.get(hub);
	if (known) return known;
	const photos = new Map<string, PhotoData>();
	photosByHub.set(hub, photos);
	return photos;
}

/** Keeps a photo, forgetting the oldest ones when they take too much memory. */
export function keepPhoto(hub: Hub, ref: string, data: PhotoData): void {
	const photos = getPhotos(hub);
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
	const hub = useHub();
	const photos = getPhotos(hub);
	const ref = file?.ref;
	const [loaded, setLoaded] = useState<PhotoFile & {ref?: string}>({});

	useEffect(() => {
		// What was sent from here is nowhere else
		if (ref === undefined || photos.has(ref) || isOwnRef(ref)) return;

		const controller = new AbortController();
		const {signal} = controller;
		const download = hub.download({ref});
		const load = async () => {
			try {
				const bytes = await readAll(download);
				if (signal.aborted) return;
				const data = Buffer.from(await preparePreview(bytes, signal));
				if (signal.aborted) return;
				keepPhoto(hub, ref, data);
				setLoaded({ref, data});
			} catch (error) {
				if (!signal.aborted) setLoaded({ref, problem: getErrorText(error)});
			}
		};

		void load();
		return () => {
			controller.abort();
			download.stop();
		};
	}, [hub, photos, ref]);

	if (ref === undefined) return {};
	// Someone else may have loaded it after a failure here
	const data = photos.get(ref);
	if (data) return {data};
	return loaded.ref === ref ? loaded : {};
}
