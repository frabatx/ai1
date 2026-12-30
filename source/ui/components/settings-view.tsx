import React, {useReducer, useState} from 'react';
import {Box, Text, useInput} from 'ink';
import {
	appSettings,
	changeSetting,
	getSettingLabel,
	type AppSetting,
} from '../../utils/app-settings.js';
import {getErrorText} from '../../utils/error-text.js';
import {useHub} from '../context/hub-context.js';
import FreeSpace from './free-space.js';
import FullScreen from './full-screen.js';

type SettingsViewProperties = {
	readonly onClose: () => void;
};

/** Changes the settings without leaving the app; each change is saved at once. */
export default function SettingsView({onClose}: SettingsViewProperties) {
	const hub = useHub();
	const settings = [...appSettings, ...hub.getSettings()];
	const labelWidth = Math.max(...settings.map(({label}) => label.length)) + 3;
	const [selectedIndex, setSelectedIndex] = useState(0);
	const [, refresh] = useReducer((count: number) => count + 1, 0);
	const [problem, setProblem] = useState('');
	const selected = settings[selectedIndex]!;

	const change = (direction: 1 | -1) => {
		// The value changes right away, only writing the file takes time
		changeSetting(selected, direction).catch((error: unknown) => {
			setProblem(`Not saved: ${getErrorText(error)}`);
		});
		refresh();
	};

	useInput((input, key) => {
		if (key.escape || input === 'q') {
			onClose();
		} else if (key.downArrow || input === 'j') {
			setSelectedIndex(previous => Math.min(previous + 1, settings.length - 1));
		} else if (key.upArrow || input === 'k') {
			setSelectedIndex(previous => Math.max(previous - 1, 0));
		} else if (key.rightArrow || key.return || input === ' ') {
			change(1);
		} else if (key.leftArrow) {
			change(-1);
		}
	});

	/** Those that fit, with the selected one in the middle */
	const getRange = (rows: number): [start: number, end: number] => {
		const last = Math.max(0, settings.length - rows);
		const start = Math.min(
			last,
			Math.max(0, selectedIndex - Math.floor(rows / 2)),
		);
		return [start, start + rows];
	};

	const renderSetting = (setting: AppSetting) => {
		const isSelected = setting === selected;
		return (
			<Box key={setting.key} flexShrink={0}>
				<Box width={labelWidth} flexShrink={0}>
					<Text bold={isSelected} color={isSelected ? 'cyan' : undefined}>
						{isSelected ? '❯ ' : '  '}
						{setting.label}
					</Text>
				</Box>
				<Text dimColor={!isSelected}>
					{isSelected
						? `‹ ${getSettingLabel(setting)} ›`
						: `  ${getSettingLabel(setting)}`}
				</Text>
			</Box>
		);
	};

	return (
		<FullScreen>
			<Box flexDirection="column" paddingX={1} width="100%">
				<Box flexShrink={0}>
					<Text bold color="magenta">
						Settings
					</Text>
				</Box>
				<Box flexShrink={0} height={1} />
				<FreeSpace maxRows={settings.length}>
					{rows =>
						settings
							.slice(...getRange(rows))
							.map(setting => renderSetting(setting))
					}
				</FreeSpace>
				<Box flexDirection="column" flexShrink={0} marginTop={1}>
					<Text>{selected.help}</Text>
					{problem && <Text color="red">{problem}</Text>}
				</Box>
				<Box flexDirection="column" flexShrink={0} marginTop={1}>
					{hub.getReport().map(({text, isWarning}) => (
						<Text
							key={text}
							color={isWarning ? 'yellow' : undefined}
							dimColor={!isWarning}
						>
							{text}
						</Text>
					))}
				</Box>
				<Box flexShrink={0} marginTop={1}>
					<Text dimColor>
						↑/↓: choose ({selectedIndex + 1} of {settings.length}), ←/→: change,
						Esc: close
					</Text>
				</Box>
			</Box>
		</FullScreen>
	);
}
