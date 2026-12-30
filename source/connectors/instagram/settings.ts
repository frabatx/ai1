import type {ServiceInfo} from '../../chat/connector.js';
import {ConfigManager} from '../../config.js';
import {
	getSettingValue,
	onOff,
	type AppSetting,
} from '../../utils/app-settings.js';

export const instagram: ServiceInfo = {
	id: 'instagram',
	name: 'Instagram',
	shortName: 'IG',
	colors: ['#feda75', '#fa7e1e', '#d62976', '#962fbf', '#4f5bd5'],
};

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

const toUsername = (value: unknown): string | undefined =>
	typeof value === 'string' && value ? value : undefined;

/** Who has logged in on this computer */
export const getSavedUsername = (): string | undefined =>
	toUsername(ConfigManager.getInstance().get(usernameKey));

/** @returns who was there before, also if it was from another window */
export const saveUsername = async (username: string | undefined) =>
	toUsername(await ConfigManager.getInstance().set(usernameKey, username));
