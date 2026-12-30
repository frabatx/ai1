import {parentPort, workerData} from 'node:worker_threads';
import {preparePhoto, type PhotoQuality} from './photo.js';

// Runs on a thread of its own: `prepareApart` starts it
const {file, quality} = workerData as {file: Uint8Array; quality: PhotoQuality};
parentPort!.postMessage(await preparePhoto(file, quality));
