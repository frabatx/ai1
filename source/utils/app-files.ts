import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

/** The build can put this code in any folder of the app, never deeper */
const MAX_DEPTH = 4;

/**
 * Finds a file of the app that runs apart from the rest.
 *
 * @param name - from the folder of the code and without its end, such as
 * `media/photo-worker`; the build needs it among its entry points
 */
export function findAppFile(name: string): string {
	const here = fs.realpathSync(fileURLToPath(import.meta.url));
	const file = name + path.extname(here);
	let folder = path.dirname(here);
	for (let depth = 0; depth < MAX_DEPTH; depth++) {
		const found = path.join(folder, file);
		if (fs.existsSync(found)) return found;
		folder = path.dirname(folder);
	}

	throw new Error('A part of the app is missing: install it again');
}
