import {once} from 'node:events';
import {finished} from 'node:stream/promises';
import {execFile, spawn} from 'node:child_process';
import {Buffer} from 'node:buffer';
import process from 'node:process';
import {promisify} from 'node:util';
import {powerShellCommand, runPowerShell} from '../utils/windows.js';

const run = promisify(execFile);
const LIMITS = {timeout: 10_000, maxBuffer: 200 * 1024 * 1024};

export type ClipboardContent = {
	/** The file with the picture */
	readonly picture?: Uint8Array;
	/** The paths of the files copied in the file manager */
	readonly files?: readonly string[];
	readonly text?: string;
};

// The picture goes through memory only: nothing is left on the disk.
// A file copied in the Finder comes with its icon too, so files go first
const MAC_SCRIPT = `
ObjC.import('AppKit');
function run() {
	const board = $.NSPasteboard.generalPasteboard;
	const files = [];
	const items = board.pasteboardItems;
	for (let index = 0; index < items.count; index++) {
		const address = items.objectAtIndex(index).stringForType('public.file-url');
		if (!address.isNil()) {
			files.push($.NSURL.URLWithString(address).filePathURL.path.js);
		}
	}
	if (files.length > 0) return JSON.stringify({files});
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
	return parseClipboard(stdout);
}

export function parseClipboard(stdout: string): ClipboardContent {
	const {files, picture, text} = JSON.parse(stdout) as {
		files?: string[];
		picture?: string;
		text?: string;
	};
	if (files) return {files};
	return picture ? {picture: Buffer.from(picture, 'base64')} : {text};
}

const WINDOWS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$board = [System.Windows.Forms.Clipboard]
if ($board::ContainsFileDropList()) {
    $result = @{files = @($board::GetFileDropList())}
} elseif ($board::ContainsImage()) {
    $image = $board::GetImage()
    $stream = [System.IO.MemoryStream]::new()
    try {
        $image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
        $result = @{picture = [Convert]::ToBase64String($stream.ToArray())}
    } finally {
        $stream.Dispose()
        $image.Dispose()
    }
} else {
    $result = @{text = $board::GetText()}
}
ConvertTo-Json -Compress -InputObject $result`;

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

		case 'win32': {
			return parseClipboard(
				await runPowerShell(WINDOWS_SCRIPT, LIMITS.maxBuffer),
			);
		}

		default: {
			throw new Error('Pasting photos does not work on this system yet');
		}
	}
}

function getCopyCommand() {
	switch (process.platform) {
		case 'darwin': {
			return {command: '/usr/bin/pbcopy', args: []};
		}

		case 'linux': {
			return process.env['WAYLAND_DISPLAY']
				? {command: 'wl-copy', args: ['--type', 'text/plain;charset=utf-8']}
				: {command: 'xclip', args: ['-selection', 'clipboard', '-in']};
		}

		case 'win32': {
			return powerShellCommand(`
Add-Type -AssemblyName System.Windows.Forms
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[System.Windows.Forms.Clipboard]::SetText([Console]::In.ReadToEnd())`);
		}

		default: {
			throw new Error('No clipboard available');
		}
	}
}

/** Text goes only through stdin. X11 and Wayland helpers can fork to keep
 * serving the clipboard, so wait for the parent with no output pipes open. */
export async function writeClipboard(text: string): Promise<void> {
	const {command, args} = getCopyCommand();
	const child = spawn(command, args, {
		stdio: ['pipe', 'ignore', 'ignore'],
		windowsHide: true,
		timeout: 10_000,
		env:
			process.platform === 'darwin'
				? {...process.env, LC_ALL: 'en_US.UTF-8'}
				: process.env,
	});
	const exit = once(child, 'exit');
	const written = finished(child.stdin);
	child.stdin.end(
		process.platform === 'win32' ? text.replaceAll(/\r?\n/g, '\r\n') : text,
	);
	const [[code]] = await Promise.all([exit, written]);
	if (code !== 0) throw new Error('Copy failed');
}
