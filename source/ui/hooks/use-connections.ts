import {useEffect, useMemo, useRef, useState} from 'react';
import type {ConnectionStatus, ServiceInfo} from '../../chat/connector.js';
import type {Hub} from '../../chat/hub.js';
import {getErrorText, isConnectionProblem} from '../../utils/error-text.js';
import {useRetry} from './use-retry.js';

type ConnectionsOptions = {
	readonly hub: Hub;
	/** Called at once, also if the connection is back before the next render */
	readonly onDropped: (serviceId: string) => void;
	readonly onBack: (serviceId: string) => void;
	readonly onMessage: (text: string) => void;
	readonly onError: (text: string) => void;
};

/** How the live connection of a service is doing */
export type Connection = {
	readonly service: ServiceInfo;
	readonly status: ConnectionStatus;
	/** What stays wrong until the connection is back */
	readonly problem?: string;
	/** Goes up every time the connection is back */
	readonly reconnections: number;
	/** Whether trying again is no use, unless the user asks for it */
	readonly isGivenUp?: boolean;
};

export type Connections = {
	readonly connections: readonly Connection[];
	/** Opens them again by hand, and says what went wrong */
	readonly reconnect: (
		services: readonly ServiceInfo[],
	) => Promise<string | undefined>;
};

const getFirstConnections = (hub: Hub): readonly Connection[] => [
	...hub.services.map(service => ({
		service,
		status: hub.getStatus(service.id),
		problem: hub.getProblem(service.id),
		reconnections: 0,
	})),
	...hub.closed.map(({service}) => ({
		service,
		status: 'error' as const,
		reconnections: 0,
	})),
];

/** The live connections, and what to tell the user about them. */
export function useConnections(options: ConnectionsOptions): Connections {
	const {hub} = options;
	const optionsRef = useRef(options);
	optionsRef.current = options;
	const [connections, setConnections] = useState(() =>
		getFirstConnections(hub),
	);

	const change = useMemo(
		() =>
			(
				serviceId: string,
				getChanges: (connection: Connection) => Partial<Connection>,
			) => {
				setConnections(previous =>
					previous.map(connection =>
						connection.service.id === serviceId
							? {...connection, ...getChanges(connection)}
							: connection,
					),
				);
			},
		[],
	);

	useEffect(() => {
		// Said once for each interruption, and not at every attempt
		const reasons = new Map<string, Set<string>>();
		const interrupted = new Set<string>();
		const connected = new Set<string>();

		const note = (serviceId: string, status: ConnectionStatus) => {
			// Some go straight to the next attempt, without saying that it dropped
			const isDropped = connected.delete(serviceId) && status === 'connecting';
			if (status === 'connected') connected.add(serviceId);
			if (isDropped || status === 'disconnected' || status === 'error') {
				interrupted.add(serviceId);
				optionsRef.current.onDropped(serviceId);
			}

			const isBack = status === 'connected' && interrupted.delete(serviceId);
			if (isBack) optionsRef.current.onBack(serviceId);
			change(serviceId, ({reconnections}) => ({
				status,
				reconnections: isBack ? reconnections + 1 : reconnections,
			}));
		};

		const handleStatus = (
			serviceId: string,
			status: ConnectionStatus,
			reason?: string,
		) => {
			const {onMessage, onError} = optionsRef.current;
			const service = hub.services.find(({id}) => id === serviceId)!;
			const said = reasons.get(serviceId) ?? new Set();
			reasons.set(serviceId, said);
			note(serviceId, status);
			if (status === 'connected') {
				change(serviceId, () => ({problem: undefined, isGivenUp: false}));
				if (said.size > 0) onMessage(hub.sign(service, 'Connected again'));
				said.clear();
			} else if (reason && !said.has(reason)) {
				onError(hub.sign(service, reason));
				said.add(reason);
			}
		};

		const handleProblem = (serviceId: string, problem: string) => {
			change(serviceId, () => ({problem}));
		};

		hub.on('status', handleStatus);
		hub.on('problem', handleProblem);
		for (const {id} of hub.services) note(id, hub.getStatus(id));

		return () => {
			hub.off('status', handleStatus);
			hub.off('problem', handleProblem);
		};
	}, [hub, change]);

	// Opening one can also take a while: the attempts go on until it is there
	const lost = hub.services.filter(({id}) => {
		const {status, isGivenUp} = connections.find(
			({service}) => service.id === id,
		)!;
		return status !== 'connected' && !isGivenUp && hub.isLost(id);
	});
	const openAgain = async ({id}: ServiceInfo) => {
		try {
			await hub.reconnect(id);
		} catch (error) {
			if (isConnectionProblem(error)) throw error;
			change(id, () => ({
				problem: `Not connected: ${getErrorText(error)}`,
				isGivenUp: true,
			}));
		}
	};

	useRetry(lost.length > 0, async () =>
		hub.runInBackground(async () => {
			await Promise.all(lost.map(async service => openAgain(service)));
		}),
	);

	return {
		connections,
		async reconnect(services) {
			const problems = await Promise.all(
				services.map(async service => {
					change(service.id, () => ({problem: undefined, isGivenUp: false}));
					try {
						await hub.reconnect(service.id);
						return undefined;
					} catch (error) {
						return hub.sign(service, getErrorText(error));
					}
				}),
			);
			return problems.find(problem => problem !== undefined);
		},
	};
}
