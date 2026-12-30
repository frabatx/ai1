import type {ServiceInfo} from '../../chat/connector.js';
import {getSettingValue, type AppSetting} from '../../utils/app-settings.js';

export const telegram: ServiceInfo = {
	id: 'telegram',
	name: 'Telegram',
	shortName: 'TG',
	colors: ['#37bbfe', '#2aabee', '#229ed9', '#007dbb'],
};

const backgroundLimit: AppSetting = {
	key: 'telegram.backgroundLimit',
	label: 'Automatic requests',
	help: 'Most checks per hour the app makes on its own. What you do yourself always goes through.',
	defaultValue: 60,
	options: [
		{value: 30, label: '30 per hour'},
		{value: 60, label: '60 per hour'},
		{value: 120, label: '120 per hour'},
		{value: 0, label: 'no limit'},
	],
	range: [1, 1000],
};

/** What can be changed only for Telegram */
export const telegramSettings = [backgroundLimit];

/** The most in an hour; 0 means no limit */
export const getBackgroundLimit = () =>
	getSettingValue(backgroundLimit) as number;
