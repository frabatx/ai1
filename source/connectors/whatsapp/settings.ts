import type {ServiceInfo} from '../../chat/connector.js';
import type {AppSetting} from '../../utils/app-settings.js';

export const whatsapp: ServiceInfo = {
	id: 'whatsapp',
	name: 'WhatsApp',
	shortName: 'WA',
	colors: ['#25d366', '#20c997', '#1ebea5'],
	historyCheckMs: 5 * 60_000,
	readOnReply: true,
};

/** Nothing to choose: how it connects and what it keeps is always the safest */
export const whatsappSettings: readonly AppSetting[] = [];
