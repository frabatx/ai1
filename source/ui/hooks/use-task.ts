import process from 'node:process';
import {useEffect, useState} from 'react';
import {getErrorText} from '../../utils/error-text.js';

export type TaskState<T> = {
	readonly result?: T;
	readonly error?: string;
};

/** Runs what a command does, once, and says how it went. */
export function useTask<T>(task: () => Promise<T>): TaskState<T> {
	const [state, setState] = useState<TaskState<T>>({});

	useEffect(() => {
		const run = async () => {
			try {
				setState({result: await task()});
			} catch (error) {
				setState({error: getErrorText(error)});
				process.exitCode = 1;
			}
		};

		void run();
		// A command is asked for only once
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	return state;
}
