import {ConfigManager} from '../config.js';

type SettingValue = string | number | boolean;

export type AppSetting = {
	/** Key in the config file */
	readonly key: string;
	readonly label: string;
	readonly help: string;
	readonly defaultValue: SettingValue;
	/**
	 * What a value that makes no sense means, if not the default: never more
	 * shown, played or told than what the user may have wanted
	 */
	readonly safeValue?: SettingValue;
	readonly options: ReadonlyArray<{value: SettingValue; label: string}>;
	/** The numbers that can be written by hand, also in between the options */
	readonly range?: readonly [min: number, max: number];
};

export const onOff = [
	{value: true, label: 'on'},
	{value: false, label: 'off'},
];

/** How many to ask for at a time: more is a longer wait, and fewer requests */
const pageSizes = [20, 30, 50, 100].map(value => ({
	value,
	label: String(value),
}));

/** What can be changed from inside the app, whichever the service */
export const appSettings: readonly AppSetting[] = [
	{
		key: 'chat.previews',
		label: 'Thumbnails',
		help: 'Size of photos and videos inside a conversation.',
		defaultValue: 'medium',
		safeValue: 'off',
		options: [
			{value: 'off', label: 'off'},
			{value: 'small', label: 'small'},
			{value: 'medium', label: 'medium'},
			{value: 'large', label: 'large'},
		],
	},
	{
		key: 'chat.chatsAtOnce',
		label: 'Chats at a time',
		help: 'How many chats load together, at the beginning and each time you get to the last one.',
		defaultValue: 30,
		options: pageSizes,
		range: [10, 200],
	},
	{
		key: 'chat.messagesAtOnce',
		label: 'Messages at a time',
		help: 'How many messages load together, when you open a chat and each time you go back to the oldest one.',
		defaultValue: 30,
		options: pageSizes,
		range: [10, 200],
	},
	{
		key: 'chat.reels',
		label: 'Reels',
		help: 'Turn off to hide the reels people send you, if they distract you.',
		defaultValue: true,
		options: onOff,
	},
	{
		key: 'chat.viewOnce',
		label: 'View-once media',
		help: 'Turn off to never open them by mistake. The sender is always told when you open one.',
		defaultValue: true,
		safeValue: false,
		options: onOff,
	},
	{
		key: 'chat.sound',
		label: 'Video sound',
		help: 'Videos start with sound. Press m while watching to change it just once.',
		defaultValue: true,
		safeValue: false,
		options: onOff,
	},
	{
		key: 'chat.voiceSpeed',
		label: 'Voice speed',
		help: 'How fast voice messages play. Ctrl+S changes it while you listen to one.',
		defaultValue: 1,
		options: [
			{value: 1, label: '1x'},
			{value: 1.5, label: '1.5x'},
			{value: 2, label: '2x'},
		],
		range: [0.5, 4],
	},
	{
		key: 'chat.voiceAutoplay',
		label: 'Voice autoplay',
		help: 'When a voice message ends, the one the same person sent right after it starts on its own.',
		defaultValue: true,
		safeValue: false,
		options: onOff,
	},
	{
		key: 'chat.vimKeys',
		label: 'Vim keys',
		help: 'In a chat, Esc goes from writing to the messages: j and k move, i goes back to writing, Esc again goes to the list.',
		defaultValue: false,
		options: onOff,
	},
	{
		key: 'chat.emoji',
		label: 'Emoji',
		help: 'Show symbols or names like :smile: in chats. Both send the same emoji.',
		defaultValue: 'symbols',
		options: [
			{value: 'symbols', label: 'symbols'},
			{value: 'names', label: 'names'},
		],
	},
	{
		key: 'notifications.desktop',
		label: 'Desktop notifications',
		help: 'Shows who writes to you, and what, when you are not looking at that chat.',
		defaultValue: false,
		options: onOff,
	},
	{
		key: 'notifications.sound',
		label: 'Notification sound',
		help: 'Plays a sound with each desktop notification.',
		defaultValue: false,
		options: onOff,
	},
];

/** Whether a setting can have a value: `"false"` with the quotes is not false */
export const isSettingValue = (
	{options, range}: AppSetting,
	value: unknown,
): value is SettingValue =>
	options.some(option => option.value === value) ||
	(range !== undefined &&
		typeof value === 'number' &&
		value >= range[0] &&
		value <= range[1]);

/** The value in use, whatever was written by hand in the config */
export function getSettingValue(setting: AppSetting): SettingValue {
	const {key, defaultValue, safeValue = defaultValue} = setting;
	const value = ConfigManager.getInstance().get(key);
	if (value === undefined) return defaultValue;
	return isSettingValue(setting, value) ? value : safeValue;
}

/** The value in use of one of the settings above */
export const getAppSetting = <T extends SettingValue>(key: string) =>
	getSettingValue(appSettings.find(setting => setting.key === key)!) as T;

export function getSettingLabel(setting: AppSetting): string {
	const value = getSettingValue(setting);
	return (
		setting.options.find(option => option.value === value)?.label ??
		String(value)
	);
}

/** Moves a setting to its next (1) or previous (-1) option and saves it. */
export async function changeSetting(
	setting: AppSetting,
	direction: 1 | -1,
): Promise<void> {
	const {options, key} = setting;
	const current = options.findIndex(
		option => option.value === getSettingValue(setting),
	);
	const next =
		current === -1
			? 0
			: (current + direction + options.length) % options.length;
	await ConfigManager.getInstance().set(key, options[next]!.value);
}
