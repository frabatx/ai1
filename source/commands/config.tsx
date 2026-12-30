import React from 'react';
import {Text} from 'ink';
import {Alert} from '@inkjs/ui';
import {argument} from 'pastel';
import zod from 'zod';
import {ConfigManager} from '../config.js';
import {services} from '../connectors/services.js';
import {useTask} from '../ui/hooks/use-task.js';
import {imageProtocolSetting} from '../ui/image-protocol.js';
import {
	appSettings,
	getSettingValue,
	isSettingValue,
} from '../utils/app-settings.js';

export const description = 'Show or change the settings';

export const args = zod.tuple([
	zod
		.string()
		.optional()
		.describe(
			argument({
				name: 'key',
				description: 'Such as chat.previews; all of them if missing',
			}),
		),
	zod
		.string()
		.optional()
		.describe(
			argument({
				name: 'value',
				description: '"default" goes back to the usual one',
			}),
		),
]);

type Properties = {
	readonly args: zod.infer<typeof args>;
};

const settings = [
	...appSettings,
	...services.flatMap(service => service.settings),
	imageProtocolSetting,
];
// Not worth a place inside the app
const otherKeys = [
	'advanced.dataDir',
	'advanced.downloadDir',
	'advanced.logsDir',
];

function describe(key: string): string {
	const setting = settings.find(setting => setting.key === key);
	const written = ConfigManager.getInstance().get(key);
	if (!setting) {
		return `${key}: ${typeof written === 'string' ? written : 'automatic'}`;
	}

	const value = `${key}: ${getSettingValue(setting)}`;
	return written === undefined || isSettingValue(setting, written)
		? value
		: `${value} (the file says ${JSON.stringify(written)}, which means nothing)`;
}

function parse(key: string, text: string): unknown {
	if (text === 'default') return undefined;
	const setting = settings.find(setting => setting.key === key);
	if (!setting) return text;

	const option = setting.options.find(
		({value, label}) => String(value) === text || label === text,
	);
	if (option) return option.value;
	const number = Number(text);
	if (isSettingValue(setting, number)) return number;
	const values = setting.options.map(({value}) => String(value));
	const {range} = setting;
	throw new Error(
		`${key} can be ${values.join(', ')}${range ? `, or a number from ${range.join(' to ')}` : ''}`,
	);
}

async function runConfig(key?: string, text?: string): Promise<string> {
	const keys = [...settings.map(setting => setting.key), ...otherKeys];
	if (key === undefined) return keys.map(name => describe(name)).join('\n');
	if (!keys.includes(key)) {
		throw new Error(`"${key}" is not a setting. They are:\n${keys.join('\n')}`);
	}

	if (text !== undefined) {
		await ConfigManager.getInstance().set(key, parse(key, text));
	}

	return describe(key);
}

export default function Config({args: [key, value]}: Properties) {
	const {result, error} = useTask(async () => runConfig(key, value));
	return error ? <Alert variant="error">{error}</Alert> : <Text>{result}</Text>;
}
