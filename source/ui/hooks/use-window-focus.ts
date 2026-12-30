import process from 'node:process';
import {useEffect, useState} from 'react';
import {useStdin, useStdout} from 'ink';

const enableFocusReports = '\u001B[?1004h';
const disableFocusReports = '\u001B[?1004l';
const focusReport = /\u001B\[([IO])/g; // eslint-disable-line no-control-regex

/**
 * Whether the terminal window is the one in use. Terminals that don't tell
 * are taken as always in use.
 */
export function useWindowFocus(): boolean {
	const {stdin} = useStdin();
	const {stdout} = useStdout();
	const [isFocused, setIsFocused] = useState(true);

	useEffect(() => {
		// A report can come in two pieces
		let start = '';
		const handleData = (data: Uint8Array | string) => {
			const text =
				start +
				(typeof data === 'string' ? data : new TextDecoder().decode(data));
			start = /\u001B\[?$/.exec(text)?.[0] ?? ''; // eslint-disable-line no-control-regex
			const last = [...text.matchAll(focusReport)].at(-1);
			if (last) setIsFocused(last[1] === 'I');
		};

		// Left on, the shell would show these reports as text
		const disable = () => {
			stdout.write(disableFocusReports);
		};

		stdin.on('data', handleData);
		process.once('exit', disable);
		stdout.write(enableFocusReports);

		return () => {
			stdin.off('data', handleData);
			process.off('exit', disable);
			disable();
		};
	}, [stdin, stdout]);

	return isFocused;
}
