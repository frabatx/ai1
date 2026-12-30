import React from 'react';
import {Text} from 'ink';
import {Alert} from '@inkjs/ui';
import {logOut} from '../../connectors/telegram/login.js';
import {useTask} from '../../ui/hooks/use-task.js';

export const description = 'End your Telegram session';

export default function LogoutTelegram() {
	const {result, error} = useTask(logOut);
	if (error) return <Alert variant="error">{error}</Alert>;
	if (!result) return <Text>Logging out...</Text>;
	return (
		<>
			<Alert variant="success">
				The session of Telegram is no longer on this computer
			</Alert>
			{!result.isEnded && (
				<Text>
					Telegram could not be told: end it from your phone, in Settings,
					Devices.
				</Text>
			)}
		</>
	);
}
