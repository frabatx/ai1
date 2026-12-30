import {ConfigManager} from '../../config.js';
import {onOff, type AppSetting} from '../../utils/app-settings.js';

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

const read = <T>({key, defaultValue}: AppSetting) =>
	ConfigManager.getInstance().get<T>(key, defaultValue as T);

export const areGifsShown = () => read<boolean>(gifs);
/** The most in an hour; 0 means no limit */
export const getBackgroundLimit = () => read<number>(backgroundLimit);
export const isStrictConnectionWanted = () => read<boolean>(strictConnection);

const usernameKey = 'instagram.username';

/** Who has logged in on this computer */
export const getSavedUsername = () =>
	ConfigManager.getInstance().get<string | undefined>(usernameKey, undefined);
export const saveUsername = async (username: string | undefined) =>
	ConfigManager.getInstance().set(usernameKey, username);
