import {parentPort, workerData} from 'node:worker_threads';
import {preparePhoto} from './photo.js';

// Runs on a thread of its own: `prepareApart` starts it
parentPort!.postMessage(await preparePhoto(workerData as Uint8Array));
