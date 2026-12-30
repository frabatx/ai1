import {ConfigManager} from '../config.js';

type SettingValue = string | number | boolean;

export type AppSetting = {
	/** Key in the config file */
	readonly key: string;
	readonly label: string;
	readonly help: string;
	readonly defaultValue: SettingValue;
	readonly options: ReadonlyArray<{value: SettingValue; label: string}>;
};

export const onOff = [
	{value: true, label: 'on'},
	{value: false, label: 'off'},
];

/** What can be changed from inside the app, whichever the service */
export const appSettings: readonly AppSetting[] = [
	{
		key: 'chat.previews',
		label: 'Thumbnails',
		help: 'Size of photos and videos inside a conversation.',
		defaultValue: 'small',
		options: [
			{value: 'off', label: 'off'},
			{value: 'small', label: 'small'},
			{value: 'large', label: 'large'},
		],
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
		options: onOff,
	},
	{
		key: 'chat.sound',
		label: 'Video sound',
		help: 'Videos start with sound. Press m while watching to change it just once.',
		defaultValue: true,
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
	},
	{
		key: 'chat.voiceAutoplay',
		label: 'Voice autoplay',
		help: 'When a voice message ends, the one the same person sent right after it starts on its own.',
		defaultValue: true,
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
		key: 'notifications.desktop',
		label: 'Desktop notifications',
		help: 'Shows a notification when someone writes to you and you are not looking at that chat.',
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

export const getSettingValue = ({
	key,
	defaultValue,
}: AppSetting): SettingValue =>
	ConfigManager.getInstance().get(key, defaultValue);

/** Label of the current value, also when it was typed by hand in the config */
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
