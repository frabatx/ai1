import React, {useReducer, useState} from 'react';
import {Box, Text, useInput} from 'ink';
import {
	appSettings,
	changeSetting,
	getSettingLabel,
} from '../../utils/app-settings.js';
import type {RequestUsage} from '../../utils/request-guard.js';
import {
	describeServers,
	isConnectionStrict,
} from '../../utils/secure-connections.js';
import FullScreen from './full-screen.js';

type SettingsViewProperties = {
	readonly usage: RequestUsage;
	readonly onClose: () => void;
};

const labelWidth = Math.max(...appSettings.map(({label}) => label.length)) + 3;

/** Changes the settings without leaving the app; each change is saved at once. */
export default function SettingsView({usage, onClose}: SettingsViewProperties) {
	const [selectedIndex, setSelectedIndex] = useState(0);
	const [, refresh] = useReducer((count: number) => count + 1, 0);
	const selected = appSettings[selectedIndex]!;

	const change = (direction: 1 | -1) => {
		// The value changes right away, only writing the file takes time
		void changeSetting(selected, direction);
		refresh();
	};

	useInput((input, key) => {
		if (key.escape || input === 'q') {
			onClose();
		} else if (key.downArrow || input === 'j') {
			setSelectedIndex(previous =>
				Math.min(previous + 1, appSettings.length - 1),
			);
		} else if (key.upArrow || input === 'k') {
			setSelectedIndex(previous => Math.max(previous - 1, 0));
		} else if (key.rightArrow || key.return || input === ' ') {
			change(1);
		} else if (key.leftArrow) {
			change(-1);
		}
	});

	return (
		<FullScreen>
			<Box flexDirection="column" paddingX={1} width="100%">
				<Box flexShrink={0}>
					<Text bold color="magenta">
						Settings
					</Text>
				</Box>
				<Box flexDirection="column" flexShrink={0} marginY={1}>
					{appSettings.map((setting, index) => {
						const isSelected = index === selectedIndex;
						return (
							<Box key={setting.key}>
								<Box width={labelWidth} flexShrink={0}>
									<Text
										bold={isSelected}
										color={isSelected ? 'cyan' : undefined}
									>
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
					})}
				</Box>
				<Text>{selected.help}</Text>
				<Box marginTop={1}>
					<Text dimColor>
						Requests to Instagram: {usage.lastHour} in the last hour (
						{usage.background} automatic), {usage.total} since you opened the
						app
					</Text>
				</Box>
				{isConnectionStrict() ? (
					<Text dimColor>Checked servers: {describeServers()}</Text>
				) : (
					<Text color="yellow">
						Strict connection is off: who controls the network could read your
						messages
					</Text>
				)}
				{usage.pausedUntil && (
					<Text color="yellow">
						Instagram asked to slow down: requests are paused until{' '}
						{usage.pausedUntil.toLocaleTimeString([], {
							hour: '2-digit',
							minute: '2-digit',
						})}
					</Text>
				)}
				<Box marginTop={1}>
					<Text dimColor>↑/↓: choose, ←/→: change, Esc: close</Text>
				</Box>
			</Box>
		</FullScreen>
	);
}
