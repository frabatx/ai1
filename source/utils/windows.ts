import {execFile} from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import {promisify} from 'node:util';

const run = promisify(execFile);

/** Only fixed scripts. Never build a command out of a file name or clipboard text. */
export async function runPowerShell(
	script: string,
	maxBuffer = 1024,
): Promise<string> {
	const root = process.env['SystemRoot'];
	if (!root) throw new Error('Cannot locate Windows PowerShell');
	const shell = path.join(
		root,
		'System32',
		'WindowsPowerShell',
		'v1.0',
		'powershell.exe',
	);
	const {stdout} = await run(
		shell,
		[
			'-NoLogo',
			'-NoProfile',
			'-NonInteractive',
			'-STA',
			'-Command',
			"$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n" +
				script,
		],
		{windowsHide: true, timeout: 10_000, maxBuffer},
	);
	return stdout.trim();
}
