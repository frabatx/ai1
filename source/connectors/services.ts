import type {Connector, ServiceInfo} from '../chat/connector.js';
import type {AppSetting} from '../utils/app-settings.js';
import {instagramService} from './instagram/service.js';
import {telegramService} from './telegram/service.js';
import {whatsappService} from './whatsapp/service.js';

/** What the commands of the shell need of a messaging service */
export type Service = {
	readonly info: ServiceInfo;
	readonly settings: readonly AppSetting[];
	/** Whether someone has logged in on this computer: nothing is asked for */
	readonly isLoggedIn: () => boolean | Promise<boolean>;
	/**
	 * Opens the chats of who has logged in, or throws why it cannot. The others
	 * wait for it: what depends on the network goes on later, on its own
	 */
	readonly open: () => Promise<Connector>;
};

/** Every service, in the order they are shown */
export const services: readonly Service[] = [
	instagramService,
	telegramService,
	whatsappService,
];
