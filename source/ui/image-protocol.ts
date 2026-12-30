import type {ImageProtocolName} from 'ink-picture';
import {getSettingValue, type AppSetting} from '../utils/app-settings.js';

const automatic = 'automatic';
const names: ImageProtocolName[] = [
	'kitty',
	'iterm2',
	'sixel',
	'halfBlock',
	'braille',
	'ascii',
];

/** Only in the config: almost always the terminal tells it on its own */
export const imageProtocolSetting: AppSetting = {
	key: 'image.protocol',
	label: 'Pictures',
	help: 'How pictures are drawn, for a terminal that does not say what it can do.',
	defaultValue: automatic,
	options: [automatic, ...names].map(value => ({value, label: value})),
};

/** The way of drawing pictures that was chosen, if there is one. */
export function getImageProtocol(): ImageProtocolName | undefined {
	const value = getSettingValue(imageProtocolSetting);
	return value === automatic ? undefined : (value as ImageProtocolName);
}
