import {ConfigManager} from '../../config.js';
import {
	getSettingValue,
	onOff,
	type AppSetting,
} from '../../utils/app-settings.js';

const gifs: AppSetting = {
	key: 'instagram.gifs',
	label: 'GIFs',
	help: 'They are kept by Giphy, not by Instagram: when on, Giphy sees your address and which GIF you look at. Shows when you open the chat again.',
	defaultValue: false,
	options: onOff,
};

const backgroundLimit: AppSetting = {
	key: 'instagram.backgroundLimit',
	label: 'Automatic requests',
	help: 'Most checks per hour the app makes on its own. What you do yourself always goes through.',
	defaultValue: 20,
	options: [
		{value: 10, label: '10 per hour'},
		{value: 20, label: '20 per hour'},
		{value: 40, label: '40 per hour'},
		{value: 0, label: 'no limit'},
	],
	range: [1, 1000],
};

const strictConnection: AppSetting = {
	key: 'instagram.strictConnection',
	label: 'Strict connection',
	help: 'Talks only to the servers of Instagram, checking that they belong to Meta. Turn off only for a company proxy you trust. Changes when you open the app again.',
	defaultValue: true,
	options: onOff,
};

/** What can be changed only for Instagram */
export const instagramSettings = [gifs, backgroundLimit, strictConnection];

export const areGifsShown = () => getSettingValue(gifs) === true;
/** The most in an hour; 0 means no limit */
export const getBackgroundLimit = () =>
	getSettingValue(backgroundLimit) as number;
export const isStrictConnectionWanted = () =>
	getSettingValue(strictConnection) !== false;

const usernameKey = 'instagram.username';

/** Who has logged in on this computer */
export function getSavedUsername(): string | undefined {
	const username = ConfigManager.getInstance().get(usernameKey);
	return typeof username === 'string' && username ? username : undefined;
}

export const saveUsername = async (username: string | undefined) =>
	ConfigManager.getInstance().set(usernameKey, username);
