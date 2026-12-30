import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {cwd} from 'node:process';

/**
 * Expands a path starting with '~' to an absolute path pointing to the user's home directory.
 */
export function expandTilde(filePath: string): string {
	if (filePath === '~') {
		return os.homedir();
	}

	if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
		return path.join(os.homedir(), filePath.slice(2));
	}

	return filePath;
}

/**
 * Resolves a user-provided path to an absolute path, expanding '~' and
 * normalizing relative segments along the way.
 */
export function resolveUserPath(
	filePath: string,
	cwdPath: string = cwd(),
): string {
	const expandedPath = expandTilde(filePath);

	if (path.isAbsolute(expandedPath)) {
		return path.normalize(expandedPath);
	}

	return path.resolve(cwdPath, expandedPath);
}

// One path as a terminal writes it when a file is dropped on it: with a
// backslash before the special characters (Ghostty, Terminal.app) or in quotes
// (VS Code). Names can have other kinds of spaces, such as those of screenshots
const DROPPED_PATH = String.raw`'(/[^']*)'|"(/[^"]*)"|(/(?:\\.|[^ \t\r\n\\'"])*)`;
const ONLY_PATHS = new RegExp(
	String.raw`^[ \t\r\n]*(?:(?:${DROPPED_PATH})(?:[ \t\r\n]+|$))+$`,
	's',
);

/** Whether a text is only made of what look like paths of files. */
export const isOnlyPaths = (text: string): boolean => ONLY_PATHS.test(text);

/**
 * The files dropped on the terminal, which writes their paths as if they were
 * typed.
 *
 * @returns `undefined` when the text is anything else, such as a path inside
 * other words or one where there is no file
 */
export async function findDroppedFiles(
	text: string,
): Promise<string[] | undefined> {
	if (!isOnlyPaths(text)) return undefined;

	const paths = [...text.matchAll(new RegExp(DROPPED_PATH, 'gs'))].map(
		([, single, double, plain = '']) =>
			single ?? double ?? plain.replaceAll(/\\(.)/gs, '$1'),
	);
	const areFiles = await Promise.all(
		paths.map(async filePath => {
			try {
				const stats = await fs.stat(filePath);
				return stats.isFile();
			} catch {
				return false;
			}
		}),
	);
	return areFiles.every(Boolean) ? paths : undefined;
}
