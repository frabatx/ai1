import type {ServiceInfo} from '../../chat/connector.js';
import {
	getSettingValue,
	onOff,
	type AppSetting,
} from '../../utils/app-settings.js';

export const whatsapp: ServiceInfo = {
	id: 'whatsapp',
	name: 'WhatsApp',
	shortName: 'WA',
	colors: ['#25d366', '#20c997', '#1ebea5'],
	historyCheckMs: 5 * 60_000,
	readOnReply: true,
};

const sendTyping: AppSetting = {
	key: 'whatsapp.sendTyping',
	label: 'Share typing',
	help: 'Let people in the open WhatsApp chat see when you are typing. Your draft stays on this computer.',
	defaultValue: true,
	safeValue: false,
	options: onOff,
};

export const whatsappSettings = [sendTyping];
export const sharesTyping = () => getSettingValue(sendTyping) === true;
