import React from 'react';
import {Text} from 'ink';
import {Alert} from '@inkjs/ui';
import {logOut} from '../../connectors/whatsapp/login.js';
import {useTask} from '../../ui/hooks/use-task.js';

export const description = 'Unlink this computer from WhatsApp';

export default function LogoutWhatsApp() {
	const {result, error} = useTask(logOut);
	if (error) return <Alert variant="error">{error}</Alert>;
	if (!result) return <Text>Logging out...</Text>;
	return (
		<>
			<Alert variant="success">
				The keys of WhatsApp are no longer on this computer
			</Alert>
			{!result.isUnlinked && (
				<Text>
					Your phone could not be told: remove AI1 there, in Settings, Linked
					devices.
				</Text>
			)}
		</>
	);
}
