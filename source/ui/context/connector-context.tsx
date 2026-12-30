import {createContext, useContext} from 'react';
import type {Connector} from '../../chat/connector.js';

export const ConnectorContext = createContext<Connector | undefined>(undefined);

/** The service on screen */
export const useConnector = (): Connector => {
	const connector = useContext(ConnectorContext);
	if (!connector) {
		throw new Error('useConnector must be used within a ConnectorContext');
	}

	return connector;
};
