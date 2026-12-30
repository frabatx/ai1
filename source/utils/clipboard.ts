import {execFile} from 'node:child_process';
import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import process from 'node:process';
import {promisify} from 'node:util';

const run = promisify(execFile);
const LIMITS = {timeout: 10_000, maxBuffer: 200 * 1024 * 1024};

export type ClipboardContent = {
	/** The file with the picture */
	readonly picture?: Uint8Array;
	readonly text?: string;
};

// The picture goes through memory only: nothing is left on the disk.
// A file copied in the Finder comes with its icon too, so files go first
const MAC_SCRIPT = `
ObjC.import('AppKit');
function run() {
	const board = $.NSPasteboard.generalPasteboard;
	const address = board.stringForType('public.file-url');
	if (!address.isNil()) {
		return JSON.stringify({file: $.NSURL.URLWithString(address).filePathURL.path.js});
	}
	for (const type of ['public.png', 'public.jpeg', 'public.tiff']) {
		const data = board.dataForType(type);
		if (!data.isNil()) {
			return JSON.stringify({picture: data.base64EncodedStringWithOptions(0).js});
		}
	}
	const text = board.stringForType('public.utf8-plain-text');
	return JSON.stringify({text: text.isNil() ? '' : text.js});
}`;

async function readMacClipboard(): Promise<ClipboardContent> {
	const {stdout} = await run(
		'osascript',
		['-l', 'JavaScript', '-e', MAC_SCRIPT],
		LIMITS,
	);
	const {file, picture, text} = JSON.parse(stdout) as {
		file?: string;
		picture?: string;
		text?: string;
	};
	if (file) {
		// Its path alone, once sent, would become what is written in the file
		if (!/\.(png|jpe?g|gif|bmp|tiff?|heic|heif|webp|avif)$/i.test(file)) {
			throw new Error('only photos can be pasted, not other files');
		}

		return {picture: await fs.readFile(file)};
	}

	return picture ? {picture: Buffer.from(picture, 'base64')} : {text};
}

async function readLinuxClipboard(): Promise<ClipboardContent> {
	const [command, ...options] = process.env['WAYLAND_DISPLAY']
		? ['wl-paste', '--no-newline', '--type']
		: ['xclip', '-selection', 'clipboard', '-out', '-target'];
	const read = async (type: string) => {
		const {stdout} = await run(command, [...options, type], {
			...LIMITS,
			encoding: 'buffer',
		});
		return stdout;
	};

	try {
		return {picture: await read('image/png')};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new Error(`Pasting a photo needs ${command}`, {cause: error});
		}

		// It holds no picture
		const text = await read('UTF8_STRING').catch(() => undefined);
		return {text: text?.toString('utf8')};
	}
}

/** What was copied last on this computer: a picture, if there is one, or a text. */
export async function readClipboard(): Promise<ClipboardContent> {
	switch (process.platform) {
		case 'darwin': {
			return readMacClipboard();
		}

		case 'linux': {
			return readLinuxClipboard();
		}

		default: {
			throw new Error('Pasting photos does not work on this system yet');
		}
	}
}
