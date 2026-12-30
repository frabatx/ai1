import {createContext, useContext} from 'react';
import type {Hub} from '../../chat/hub.js';

export const HubContext = createContext<Hub | undefined>(undefined);

/** The services on screen */
export const useHub = (): Hub => {
	const hub = useContext(HubContext);
	if (!hub) throw new Error('useHub must be used within a HubContext');
	return hub;
};
