import {useEffect, useRef, useState} from 'react';
import type {ConnectionStatus, Connector} from '../../chat/connector.js';
import {getErrorText} from '../../utils/error-text.js';
import {useRetry} from './use-retry.js';

type ConnectionOptions = {
	readonly connector: Connector;
	/** Called at once, also if the connection is back before the next render */
	readonly onDropped: () => void;
	readonly onBack: () => void;
	readonly onMessage: (text: string) => void;
	readonly onError: (text: string) => void;
};

export type Connection = {
	readonly status: ConnectionStatus;
	/** What stays wrong until the connection is back */
	readonly problem: string | undefined;
	/** Opens it again by hand */
	readonly reconnect: () => Promise<void>;
};

/** How the live connection is doing, and what to tell the user about it. */
export function useConnection(options: ConnectionOptions): Connection {
	const {connector} = options;
	const optionsRef = useRef(options);
	optionsRef.current = options;
	const [status, setStatus] = useState(() => connector.getStatus());
	const [problem, setProblem] = useState(() => connector.getProblem());

	useEffect(() => {
		// Said once for each interruption, and not at every attempt
		const reasons = new Set<string>();
		let isInterrupted = false;

		const note = (latest: ConnectionStatus) => {
			setStatus(latest);
			if (latest === 'disconnected' || latest === 'error') {
				isInterrupted = true;
				optionsRef.current.onDropped();
			} else if (latest === 'connected' && isInterrupted) {
				isInterrupted = false;
				optionsRef.current.onBack();
			}
		};

		const handleStatus = (latest: ConnectionStatus, reason?: string) => {
			const {onMessage, onError} = optionsRef.current;
			note(latest);
			if (latest === 'connected') {
				setProblem(undefined);
				if (reasons.size > 0) onMessage('Connected again');
				reasons.clear();
			} else if (reason && !reasons.has(reason)) {
				onError(reason);
				reasons.add(reason);
			}
		};

		connector.on('status', handleStatus);
		connector.on('problem', setProblem);
		note(connector.getStatus());

		return () => {
			connector.off('status', handleStatus);
			connector.off('problem', setProblem);
		};
	}, [connector]);

	// Opening it can also take a while: the attempts go on until it is there
	useRetry(
		status !== 'connected' && connector.isLost(),
		async () => connector.runInBackground(async () => connector.reconnect()),
		{
			onGiveUp(error) {
				setProblem(`Not connected: ${getErrorText(error)}`);
			},
		},
	);

	return {
		status,
		problem,
		async reconnect() {
			setProblem(undefined);
			await connector.reconnect();
		},
	};
}
